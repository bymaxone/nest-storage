/**
 * @fileoverview The methods that start an upload, against a fake client: what they ask of the audit
 * sink and the quota rule, what they refuse and what they leave behind.
 * @layer uploads
 */
jest.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: jest.fn() }))

import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { S3Client } from '@aws-sdk/client-s3'
import { Logger } from '@nestjs/common'
import {
  STORAGE_ERROR_CODES,
  type StorageErrorCode
} from '../shared/constants/error-codes.constants'
import type { ResolvedBymaxStorageOptions } from '../server/config/resolved-options'
import type { StorageException } from '../server/errors/storage-exception'
import { S3ClientProvider } from '../server/providers/s3-client.provider'
import { KeyResolverService } from '../server/services/key-resolver.service'
import type {
  BeginUploadRequest,
  IUploadAuditSink,
  SignPartsRequest,
  UploadAuditEvent
} from './interfaces/upload-write.interface'
import type { ResolvedUploadsOptions } from './interfaces/uploads-options.interface'
import { UploadSessionService } from './upload-session.service'

const presign = jest.mocked(getSignedUrl)
const SIGNED = 'https://s3.example.com/b/k?X-Amz-Signature=abc'
const scope = { prefix: 'tenants/t1' }
const actor = { id: 'user-1' }

type Send = jest.Mock<Promise<unknown>, unknown[]>

interface Setup {
  core?: Partial<ResolvedBymaxStorageOptions>
  uploads?: Partial<ResolvedUploadsOptions>
  configured?: boolean
  sink?: IUploadAuditSink | null | undefined
}

/** The service, the requests its client was given and the records its sink was given. */
function setup(given: Setup = {}): {
  service: UploadSessionService
  send: Send
  records: UploadAuditEvent[]
  provider: S3ClientProvider
} {
  const core = {
    bucket: 'bucket',
    keyPrefix: 'app',
    multipart: { thresholdBytes: 6, partSizeBytes: 5, queueSize: 3 },
    requestTimeoutMs: 30_000,
    defaultPublicRead: false,
    ...given.core
  } as ResolvedBymaxStorageOptions
  const uploads: ResolvedUploadsOptions = {
    maxDownloadTtlSeconds: 300,
    defaultDownloadTtlSeconds: 60,
    maxUsagePages: 3,
    timeoutMs: 1000,
    uploadTtlSeconds: 120,
    maxPartsPerRequest: 2,
    quota: undefined,
    ...given.uploads
  }
  const records: UploadAuditEvent[] = []
  const recording = { record: (event: UploadAuditEvent) => void records.push(event) }
  const send: Send = jest.fn<Promise<unknown>, unknown[]>().mockResolvedValue({ UploadId: 'u-1' })
  const provider = new S3ClientProvider(core)
  jest.spyOn(provider, 'isConfigured').mockReturnValue(given.configured ?? true)
  jest
    .spyOn(provider, 'getClient')
    .mockReturnValue(Object.assign(new S3Client({ region: 'us-east-1' }), { send }))
  const service = new UploadSessionService(
    core,
    uploads,
    provider,
    new KeyResolverService(core),
    undefined,
    'sink' in given ? given.sink : recording
  )
  return { service, send, records, provider }
}

const single = (more: object = {}): BeginUploadRequest => ({
  scope,
  actor,
  contentType: 'text/plain',
  sizeBytes: 5,
  ...more
})

const many = (more: object = {}): BeginUploadRequest => single({ sizeBytes: 12, ...more })

const parts = (more: object = {}): SignPartsRequest => ({
  scope,
  key: 'tenants/t1/file',
  uploadId: 'u-1',
  sizeBytes: 12,
  partNumbers: [3],
  ...more
})

/** The exception a call rejects with. */
async function refusal(work: Promise<unknown>): Promise<StorageException> {
  try {
    await work
  } catch (error) {
    return error as StorageException
  }
  throw new Error('expected a refusal')
}

function details(error: StorageException): Record<string, unknown> {
  return (error.getResponse() as { error: { details: Record<string, unknown> } }).error.details
}

const told = (records: UploadAuditEvent[]): string[] =>
  records.map(({ outcome, details: more }) => [outcome, more?.code].join(' ').trim())

/** The command classes the client was given. */
const sent = (send: Send): string[] =>
  send.mock.calls.map(([command]) => (command as object).constructor.name)

const never = (): Promise<never> => new Promise<never>(() => undefined)

beforeEach(() => {
  presign.mockReset()
  presign.mockResolvedValue(SIGNED)
})

describe('begin', () => {
  it('plans one signed PUT for a small file', async () => {
    jest.useFakeTimers({ now: 0 })
    const { service, send, records } = setup()
    const plan = await service.begin(single())
    jest.useRealTimers()

    expect(plan).toMatchObject({
      kind: 'single',
      url: SIGNED,
      method: 'PUT',
      expiresAt: '1970-01-01T00:02:00.000Z',
      requiredHeaders: {
        'Content-Type': 'text/plain',
        'Content-Length': '5',
        'If-None-Match': '*'
      }
    })
    expect(plan.key).toMatch(/^tenants\/t1\/[0-9a-f-]{36}$/)
    expect(send).not.toHaveBeenCalled()
    expect(told(records)).toEqual(['requested', 'succeeded'])
    expect(records[0]).toEqual({
      action: 'storage.upload.begin',
      actor,
      target: plan.key,
      outcome: 'requested',
      at: '1970-01-01T00:00:00.000Z',
      details: { sizeBytes: 5 }
    })
  })

  it('tags the object as unconfirmed, and signs the tag, only when the cleanup is on', async () => {
    const cleanup = {
      provider: 'aws-s3',
      expireAfterDays: 3,
      confirmWindowSeconds: 86_400
    } as const
    const off = await setup().service.begin(single())
    expect(off).not.toHaveProperty('requiredHeaders.x-amz-tagging')
    expect(presign.mock.lastCall?.[1]).not.toHaveProperty('input.Tagging')

    const on = await setup({ uploads: { abandonedCleanup: cleanup } }).service.begin(single())
    expect(on).toMatchObject({ requiredHeaders: { 'x-amz-tagging': 'bymax-upload=pending' } })
    expect(presign.mock.lastCall?.[1]).toMatchObject({ input: { Tagging: 'bymax-upload=pending' } })
    const options = presign.mock.lastCall?.[2] as {
      signableHeaders: Set<string>
      unhoistableHeaders: Set<string>
    }
    expect(options.signableHeaders.has('x-amz-tagging')).toBe(true)
    expect(options.unhoistableHeaders.has('x-amz-tagging')).toBe(true)
  })

  it('opens a multipart upload and signs its first parts', async () => {
    const { service, send } = setup()
    const plan = await service.begin(many())

    expect(plan).toMatchObject({
      kind: 'multipart',
      uploadId: 'u-1',
      partSizeBytes: 5,
      partCount: 3,
      parallelism: 3,
      parts: [
        { partNumber: 1, url: SIGNED, sizeBytes: 5 },
        { partNumber: 2, url: SIGNED, sizeBytes: 5 }
      ]
    })
    expect(sent(send)).toEqual(['CreateMultipartUploadCommand'])
  })

  it('records the plane and the tenant of the actor', async () => {
    const { service, records } = setup()
    const whole = { id: 'u', plane: 'admin', tenantId: 't-9', extra: 'dropped' }
    await service.begin(single({ actor: whole }))
    expect(records[0]?.actor).toEqual({ id: 'u', plane: 'admin', tenantId: 't-9' })
    expect(Object.isFrozen(records[0]?.actor)).toBe(true)
  })

  it('accepts an actor whose id holds the replacement character', async () => {
    const { service, records } = setup()
    await service.begin(single({ actor: { id: 'a\ufffd' } }))
    expect(records[0]?.actor).toEqual({ id: 'a\ufffd' })
  })

  const unreadable = Object.defineProperty({}, 'id', {
    get: () => {
      throw new Error('secret')
    }
  })

  it.each<[string, unknown]>([
    ['nothing', undefined],
    ['null', null],
    ['unreadable', unreadable],
    ['without an id', {}],
    ['with an empty id', { id: '' }],
    ['with a long id', { id: 'a'.repeat(201) }],
    ['with a control character', { id: 'a\n' }],
    ['with a lone surrogate', { id: 'a\ud800' }],
    ['with a number as id', { id: 7 }],
    ['with a bad plane', { id: 'u', plane: '' }],
    ['with a bad tenant', { id: 'u', tenantId: 3 }]
  ])('refuses an actor that is %s, and records nothing', async (_, given) => {
    const { service, send, records } = setup()
    const error = await refusal(service.begin(single({ actor: given })))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_ACTOR_INVALID)
    expect(details(error)).toEqual({ field: 'actor' })
    expect(records).toHaveLength(0)
    expect(send).not.toHaveBeenCalled()
  })

  it('refuses every action when the module has no storage, and records nothing', async () => {
    const { service, records } = setup({ configured: false })
    const error = await refusal(service.begin(single()))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_NOT_CONFIGURED)
    expect(records).toHaveLength(0)
  })

  it.each([
    ['content type', { contentType: 7 }, 'contentType'],
    ['empty content type', { contentType: '' }, 'contentType'],
    ['long content type', { contentType: `text/${'a'.repeat(251)}` }, 'contentType'],
    ['content type with a line break', { contentType: 'text/plain\r\nx: y' }, 'contentType'],
    ['size of nothing', { sizeBytes: 0 }, 'sizeBytes'],
    ['negative size', { sizeBytes: -1 }, 'sizeBytes'],
    ['fraction of a byte', { sizeBytes: 1.5 }, 'sizeBytes'],
    ['size in words', { sizeBytes: '5' }, 'sizeBytes']
  ])('refuses a %s by its field, as one failed record', async (_, change, field) => {
    const { service, records } = setup()
    const error = await refusal(service.begin(single(change)))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_VALIDATION_FAILED)
    expect(details(error).field).toBe(field)
    expect(told(records)).toEqual(['failed STORAGE_VALIDATION_FAILED'])
    expect(records[0]?.target).toBe('tenants/t1')
  })

  it('names an empty target when the scope is refused', async () => {
    const { service, records } = setup()
    await refusal(service.begin(single({ scope: { prefix: '..' } })))
    expect(records.map(({ target }) => target)).toEqual([''])
  })

  it.each<[string, Partial<ResolvedBymaxStorageOptions>, number, StorageErrorCode, object]>([
    [
      'a type outside the whitelist',
      { validation: { mimeWhitelist: ['image/*'] } },
      5,
      STORAGE_ERROR_CODES.STORAGE_MIME_NOT_ALLOWED,
      {}
    ],
    [
      'more than maxSizeBytes',
      { validation: { maxSizeBytes: 4 } },
      5,
      STORAGE_ERROR_CODES.STORAGE_SIZE_EXCEEDED,
      { maxSize: 4 }
    ],
    [
      'more parts than S3 takes',
      {},
      50_001,
      STORAGE_ERROR_CODES.STORAGE_SIZE_EXCEEDED,
      { reason: 'too-many-parts' }
    ]
  ])('refuses %s', async (_, core, sizeBytes, code, expected) => {
    const { service } = setup({ core })
    const error = await refusal(service.begin(single({ sizeBytes })))
    expect(error.code).toBe(code)
    expect(details(error)).toMatchObject(expected)
  })

  it('asks the quota rule before anything is signed', async () => {
    const check = jest.fn().mockReturnValue({ ok: true })
    const { service } = setup({ uploads: { quota: { check } } })
    const plan = await service.begin(single())
    expect(check).toHaveBeenCalledWith({ scope, key: plan.key, sizeBytes: 5, phase: 'begin' })
  })

  it('refuses an upload over the quota, with the numbers the rule gave', async () => {
    const check = (): Promise<{ ok: false; usedBytes: number; limitBytes: number }> =>
      Promise.resolve({ ok: false, usedBytes: 9, limitBytes: 10 })
    const { service } = setup({ uploads: { quota: { check } } })
    const error = await refusal(service.begin(single()))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_QUOTA_EXCEEDED)
    expect(details(error)).toEqual({ usedBytes: 9, limitBytes: 10 })
    expect(presign).not.toHaveBeenCalled()
  })

  const broken: [string, () => unknown][] = [
    ['answers nothing', () => undefined],
    ['answers null', () => null],
    ['answers neither yes nor no', () => ({ ok: 'yes', usedBytes: 1, limitBytes: 2 })],
    ['says no without the use', () => ({ ok: false, limitBytes: 2 })],
    ['says no without the limit', () => ({ ok: false, usedBytes: 1, limitBytes: NaN })],
    [
      'throws',
      () => {
        throw new Error('down')
      }
    ],
    ['rejects', () => Promise.reject(new Error('down'))]
  ]

  it.each(broken)('refuses the upload when the quota rule %s', async (_, check) => {
    const { service } = setup({ uploads: { quota: { check: check as () => { ok: true } } } })
    const error = await refusal(service.begin(single()))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_QUOTA_UNAVAILABLE)
    expect(presign).not.toHaveBeenCalled()
  })

  it('bounds a quota rule that never answers', async () => {
    const { service } = setup({ uploads: { timeoutMs: 20, quota: { check: never } } })
    const error = await refusal(service.begin(single()))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_TIMEOUT)
  })

  it.each([
    ['refuses', new Error('no')],
    ['cannot be asked', undefined]
  ])('fails as the provider did when CreateMultipartUpload %s', async (_, thrown) => {
    const { service, send, records } = setup()
    if (thrown) send.mockRejectedValue(thrown)
    else send.mockResolvedValue({ UploadId: '' })
    const error = await refusal(service.begin(many()))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_PROVIDER_ERROR)
    expect(told(records)).toEqual(['requested', 'failed STORAGE_PROVIDER_ERROR'])
    expect(presign).not.toHaveBeenCalled()
  })

  it('records a failure that is not the module’s own as unknown', async () => {
    const { service, records, provider } = setup()
    jest.spyOn(provider, 'getClient').mockImplementation(() => {
      throw new Error('no client')
    })
    await expect(service.begin(single())).rejects.toThrow('no client')
    expect(told(records)).toEqual(['requested', 'failed UNKNOWN'])
  })

  it('drops a multipart upload whose parts cannot be signed', async () => {
    const { service, send } = setup()
    presign.mockRejectedValue(new Error('cannot sign'))
    const error = await refusal(service.begin(many()))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_PROVIDER_ERROR)
    expect(sent(send)).toEqual(['CreateMultipartUploadCommand', 'AbortMultipartUploadCommand'])
  })

  it('reports and logs an upload it could not drop', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const { service, send } = setup()
    presign.mockRejectedValue(new Error('cannot sign'))
    send.mockResolvedValueOnce({ UploadId: 'u-1' }).mockRejectedValue(new Error('still there'))
    const error = await refusal(service.begin(many()))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_PROVIDER_ERROR)
    expect(details(error).cleanup).toBe('failed')
    expect(JSON.stringify(warn.mock.calls)).toContain('STORAGE_UPLOAD_CLEANUP_FAILED')
    expect(JSON.stringify(warn.mock.calls)).not.toContain('X-Amz')
    expect(JSON.stringify(warn.mock.calls)).toContain('A refused upload is still stored')
    expect(JSON.stringify(warn.mock.calls)).toContain('"operation":"cleanup"')
  })
})

describe('the audit of an action', () => {
  it.each<[string, IUploadAuditSink | null | undefined]>([
    ['there is no sink', undefined],
    ['the sink is null', null]
  ])('refuses the action when %s', async (_, sink) => {
    const { service } = setup({ sink })
    const error = await refusal(service.begin(single()))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_AUDIT_UNAVAILABLE)
    expect(presign).not.toHaveBeenCalled()
  })

  it.each<[string, IUploadAuditSink['record']]>([
    [
      'throws',
      () => {
        throw new Error('down')
      }
    ],
    ['rejects', () => Promise.reject(new Error('down'))],
    ['never answers', never]
  ])('does nothing when the sink %s on `requested`', async (_, record) => {
    const { service, send } = setup({ sink: { record }, uploads: { timeoutMs: 20 } })
    const error = await refusal(service.begin(many()))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_AUDIT_FAILED)
    expect(send).not.toHaveBeenCalled()
  })

  it('reports the caller’s abort, not the sink, while `requested` is being written', async () => {
    const records: UploadAuditEvent[] = []
    const controller = new AbortController()
    const record = (event: UploadAuditEvent): Promise<void> => {
      records.push(event)
      if (event.outcome !== 'requested') return Promise.resolve()
      controller.abort()
      return never()
    }
    const { service, send } = setup({ sink: { record } })
    const error = await refusal(service.begin(many({ abortSignal: controller.signal })))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_REQUEST_ABORTED)
    expect(told(records)).toEqual(['requested', 'failed STORAGE_REQUEST_ABORTED'])
    expect(send).not.toHaveBeenCalled()
  })

  it.each(['succeeded', 'failed'])('logs a `%s` record it could not write', async (lost) => {
    const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    const record = (event: UploadAuditEvent): void => {
      if (event.outcome === lost) throw new Error('sink down')
    }
    const { service } = setup({ sink: { record } })
    const work = service.begin(single({ sizeBytes: lost === 'failed' ? 0 : 5 }))
    if (lost === 'failed') {
      expect((await refusal(work)).code).toBe(STORAGE_ERROR_CODES.STORAGE_VALIDATION_FAILED)
    } else {
      await expect(work).resolves.toMatchObject({ kind: 'single' })
    }
    expect(JSON.stringify(logged.mock.calls)).toContain('STORAGE_AUDIT_OUTCOME_FAILED')
    expect(JSON.stringify(logged.mock.calls)).not.toContain('X-Amz')
  })

  it('refuses an abortSignal that is not one before anything is done', async () => {
    const { service, records } = setup()
    const error = await refusal(service.begin(single({ abortSignal: {} })))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_VALIDATION_FAILED)
    expect(told(records)).toEqual(['failed STORAGE_VALIDATION_FAILED'])
  })
})

describe('signParts', () => {
  it('signs the parts asked for, each with its size, and records nothing', async () => {
    jest.useFakeTimers({ now: 0 })
    const { service, send, records } = setup()
    const result = await service.signParts(parts({ partNumbers: [3, 1] }))
    jest.useRealTimers()

    expect(result).toEqual({
      parts: [
        { partNumber: 3, url: SIGNED, sizeBytes: 2 },
        { partNumber: 1, url: SIGNED, sizeBytes: 5 }
      ],
      expiresAt: '1970-01-01T00:02:00.000Z'
    })
    expect(send).not.toHaveBeenCalled()
    expect(records).toHaveLength(0)
  })

  it.each<[string, unknown]>([
    ['not a list', 1],
    ['empty', []],
    ['too long', [1, 2, 3]],
    ['repeated', [1, 1]],
    ['zero', [0]],
    ['negative', [-1]],
    ['past the last part', [4]],
    ['a fraction', [1.5]],
    ['a word', ['1']]
  ])('refuses part numbers that are %s', async (_, partNumbers) => {
    const { service } = setup()
    const error = await refusal(service.signParts(parts({ partNumbers })))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_INVALID_PART_COUNT)
    expect(details(error).field).toBe('partNumbers')
    expect(presign).not.toHaveBeenCalled()
  })

  it.each([
    ['a key outside the scope', { key: 'tenants/other/file' }],
    ['a bad upload id', { uploadId: '' }],
    ['a bad size', { sizeBytes: 0 }],
    ['a signal that is not one', { abortSignal: 'soon' }]
  ])('refuses %s', async (_, change) => {
    const { service } = setup()
    await refusal(service.signParts(parts(change)))
    expect(presign).not.toHaveBeenCalled()
  })

  it('maps a failure to sign', async () => {
    const { service } = setup()
    presign.mockRejectedValue(new Error('cannot sign'))
    const error = await refusal(service.signParts(parts()))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_PROVIDER_ERROR)
  })

  it('bounds a signing that never answers', async () => {
    const { service } = setup({ uploads: { timeoutMs: 20 } })
    presign.mockImplementation(never)
    const error = await refusal(service.signParts(parts()))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_TIMEOUT)
  })
})
