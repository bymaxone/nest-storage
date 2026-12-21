/**
 * @fileoverview The methods that end an upload or an object, against a fake client: completing,
 * confirming, aborting and removing.
 * @layer uploads
 */
import { S3Client } from '@aws-sdk/client-s3'
import { Logger } from '@nestjs/common'
import {
  STORAGE_ERROR_CODES,
  type StorageErrorCode
} from '../shared/constants/error-codes.constants'
import type { ResolvedBymaxStorageOptions } from '../server/config/resolved-options'
import { StorageException } from '../server/errors/storage-exception'
import { S3ClientProvider } from '../server/providers/s3-client.provider'
import { KeyResolverService } from '../server/services/key-resolver.service'
import type {
  CompleteUploadRequest,
  ConfirmUploadRequest,
  IUploadQuotaPolicy,
  UploadAuditEvent,
  UploadQuotaAnswer
} from './interfaces/upload-write.interface'
import type {
  ResolvedAbandonedCleanup,
  ResolvedUploadsOptions
} from './interfaces/uploads-options.interface'
import { UploadSessionService } from './upload-session.service'

const scope = { prefix: 'tenants/t1' }
const actor = { id: 'user-1' }
const KEY = 'tenants/t1/file'
const expected = { contentType: 'text/plain', sizeBytes: 12 }
const STORED = {
  ContentLength: 12,
  ContentType: 'text/plain',
  ETag: '"e"',
  LastModified: new Date(0)
}
const NOT_FOUND = Object.assign(new Error('gone'), {
  name: 'NotFound',
  $metadata: { httpStatusCode: 404 }
})

type Send = jest.Mock<Promise<unknown>, unknown[]>

/** What the client answers to each command, by class name; an `Error` is thrown. */
type Answers = Record<string, unknown>

interface Subject {
  readonly service: UploadSessionService
  readonly records: UploadAuditEvent[]
  readonly sent: () => string[]
  readonly inputs: () => unknown[]
}

function setup(
  answers: Answers = {},
  quota?: IUploadQuotaPolicy,
  configured = true,
  abandonedCleanup?: ResolvedAbandonedCleanup
): Subject {
  const core = {
    bucket: 'bucket',
    keyPrefix: 'app',
    multipart: { thresholdBytes: 6, partSizeBytes: 5, queueSize: 3 },
    requestTimeoutMs: 30_000,
    defaultPublicRead: false
  } as ResolvedBymaxStorageOptions
  const uploads: ResolvedUploadsOptions = {
    maxDownloadTtlSeconds: 300,
    defaultDownloadTtlSeconds: 60,
    maxUsagePages: 3,
    timeoutMs: 1000,
    uploadTtlSeconds: 120,
    maxPartsPerRequest: 2,
    quota,
    abandonedCleanup
  }
  const records: UploadAuditEvent[] = []
  const send: Send = jest.fn<Promise<unknown>, unknown[]>().mockImplementation((command) => {
    const name = (command as object).constructor.name
    const answer = name in answers ? answers[name] : name === 'HeadObjectCommand' ? STORED : {}
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer)
  })
  const provider = new S3ClientProvider(core)
  jest.spyOn(provider, 'isConfigured').mockReturnValue(configured)
  jest
    .spyOn(provider, 'getClient')
    .mockReturnValue(Object.assign(new S3Client({ region: 'us-east-1' }), { send }))
  const service = new UploadSessionService(
    core,
    uploads,
    provider,
    new KeyResolverService(core),
    undefined,
    { record: (event) => void records.push(event) }
  )
  const sent = (): string[] =>
    send.mock.calls.map(([command]) => (command as object).constructor.name.replace('Command', ''))
  const inputs = (): unknown[] =>
    send.mock.calls.map(([command]) => (command as { input: unknown }).input)
  return { service, records, sent, inputs }
}

const complete = (more: object = {}): CompleteUploadRequest => ({
  scope,
  actor,
  key: KEY,
  uploadId: 'u-1',
  parts: [1, 2, 3].map((partNumber) => ({ partNumber, etag: `"${String(partNumber)}"` })),
  expected,
  ...more
})

const confirm = (more: object = {}): ConfirmUploadRequest => ({
  scope,
  actor,
  key: KEY,
  expected,
  ...more
})

const target = { scope, actor, key: KEY }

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

const named = (name: string, more: object = {}): Error =>
  Object.assign(new Error(name), { name, ...more })

describe('complete', () => {
  it('assembles the parts and answers what the provider holds', async () => {
    const { service, records, sent, inputs } = setup()
    expect(await service.complete(complete())).toEqual({
      key: KEY,
      sizeBytes: 12,
      contentType: 'text/plain',
      etag: '"e"',
      storedAt: '1970-01-01T00:00:00.000Z'
    })
    expect(sent()).toEqual(['CompleteMultipartUpload', 'HeadObject'])
    expect(inputs()[0]).toEqual({
      Bucket: 'bucket',
      Key: 'app/tenants/t1/file',
      UploadId: 'u-1',
      MultipartUpload: {
        Parts: [1, 2, 3].map((n) => ({ PartNumber: n, ETag: `"${String(n)}"` }))
      }
    })
    expect(told(records)).toEqual(['requested', 'succeeded'])
    expect(records[0]).toMatchObject({
      action: 'storage.upload.complete',
      target: KEY,
      details: { sizeBytes: 12 }
    })
  })

  const unreadable = Object.defineProperty({ etag: 'e' }, 'partNumber', {
    get: () => {
      throw new Error('secret')
    }
  })

  it.each<[string, unknown]>([
    ['not a list', 'parts'],
    ['empty', []],
    ['a list of nothing', [null]],
    ['a list of numbers', [1]],
    ['unreadable', [unreadable]],
    ['numbered zero', [{ partNumber: 0, etag: 'e' }]],
    ['numbered in words', [{ partNumber: '1', etag: 'e' }]],
    ['without an ETag', [{ partNumber: 1 }]],
    ['with an empty ETag', [{ partNumber: 1, etag: '' }]],
    ['with a long ETag', [{ partNumber: 1, etag: 'e'.repeat(1025) }]]
  ])('refuses parts that are %s', async (_, parts) => {
    const { service, sent } = setup()
    const error = await refusal(service.complete(complete({ parts })))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_VALIDATION_FAILED)
    expect(details(error).field).toBe('parts')
    expect(JSON.stringify(details(error))).not.toContain('secret')
    expect(sent()).toEqual([])
  })

  it.each([
    ['one short', [1, 2]],
    ['out of order', [2, 1, 3]]
  ])('refuses a list that is %s of the file’s parts, and asks nothing', async (_, numbers) => {
    const { service, sent } = setup()
    const parts = numbers.map((partNumber) => ({ partNumber, etag: 'e' }))
    const error = await refusal(service.complete(complete({ parts })))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_UPLOAD_MISMATCH)
    expect(details(error)).toEqual({ key: KEY, reason: 'parts' })
    expect(sent()).toEqual([])
  })

  it.each<[string, Error, StorageErrorCode]>([
    ['an invalid part', named('InvalidPart'), STORAGE_ERROR_CODES.STORAGE_UPLOAD_MISMATCH],
    ['the order', named('InvalidPartOrder'), STORAGE_ERROR_CODES.STORAGE_UPLOAD_MISMATCH],
    ['a small part', named('EntityTooSmall'), STORAGE_ERROR_CODES.STORAGE_UPLOAD_MISMATCH],
    ['no such upload', named('NoSuchUpload'), STORAGE_ERROR_CODES.STORAGE_UPLOAD_NOT_FOUND],
    [
      'the code of no such upload',
      named('Error', { Code: 'NoSuchUpload' }),
      STORAGE_ERROR_CODES.STORAGE_UPLOAD_NOT_FOUND
    ],
    ['a 404', NOT_FOUND, STORAGE_ERROR_CODES.STORAGE_UPLOAD_NOT_FOUND],
    ['anything else', named('Boom'), STORAGE_ERROR_CODES.STORAGE_PROVIDER_ERROR]
  ])('reports a provider that answers %s', async (_, answer, code) => {
    const { service, sent } = setup({ CompleteMultipartUploadCommand: answer })
    expect((await refusal(service.complete(complete()))).code).toBe(code)
    expect(sent()).toEqual(['CompleteMultipartUpload'])
  })
})

describe('confirm with the cleanup of unconfirmed uploads on', () => {
  const cleanup = { provider: 'minio', expireAfterDays: 3, confirmWindowSeconds: 86_400 } as const

  const PENDING = { Key: 'bymax-upload', Value: 'pending' }
  const tagged = (...TagSet: unknown[]): Answers => ({ GetObjectTaggingCommand: { TagSet } })

  it('removes the pending tag once the object is accepted', async () => {
    const { service, sent, inputs } = setup(tagged(PENDING), undefined, true, cleanup)
    await service.confirm(confirm())
    expect(sent()).toEqual(['HeadObject', 'GetObjectTagging', 'DeleteObjectTagging'])
    expect(inputs()[2]).toEqual({ Bucket: 'bucket', Key: `app/${KEY}` })
  })

  it('writes back the tags of the host, in their order and with their values', async () => {
    const host = [
      { Key: 'team', Value: 'a b' },
      { Key: 'bymax-upload', Value: 'Pending' },
      { Key: 'zone', Value: '' }
    ]
    const answers = tagged(host[0], PENDING, host[1], host[2])
    const { service, sent, inputs } = setup(answers, undefined, true, cleanup)
    await service.confirm(confirm())
    expect(sent()).toEqual(['HeadObject', 'GetObjectTagging', 'PutObjectTagging'])
    expect(inputs()[2]).toEqual({
      Bucket: 'bucket',
      Key: `app/${KEY}`,
      Tagging: { TagSet: host }
    })
  })

  it('leaves an object alone that no longer carries the pending tag', async () => {
    const host = { Key: 'bymax-upload', Value: 'done' }
    const { service, sent } = setup(tagged(host), undefined, true, cleanup)
    await service.confirm(confirm())
    expect(sent()).toEqual(['HeadObject', 'GetObjectTagging'])
  })

  it('keeps a host tag that has the pending value under another key', async () => {
    const host = { Key: 'state', Value: 'pending' }
    const { service, sent, inputs } = setup(tagged(host, PENDING), undefined, true, cleanup)
    await service.confirm(confirm())
    expect(sent()).toEqual(['HeadObject', 'GetObjectTagging', 'PutObjectTagging'])
    expect(inputs()[2]).toEqual({
      Bucket: 'bucket',
      Key: `app/${KEY}`,
      Tagging: { TagSet: [host] }
    })
  })

  it('leaves an object with no tags alone, however often it is confirmed', async () => {
    const { service, sent } = setup({}, undefined, true, cleanup)
    await service.confirm(confirm())
    await service.confirm(confirm())
    expect(sent()).toEqual(['HeadObject', 'GetObjectTagging', 'HeadObject', 'GetObjectTagging'])
  })

  it.each([
    ['a tag set that is not a list', { GetObjectTaggingCommand: { TagSet: 'x' } }],
    ['a tag with no value', tagged({ Key: 'k' })],
    ['a tag that is not an object', tagged(7)]
  ])('keeps the tag and reports the failure for %s', async (_, answers) => {
    const { service, sent } = setup(answers, undefined, true, cleanup)
    const error = await refusal(service.confirm(confirm()))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_PROVIDER_ERROR)
    expect(sent()).toEqual(['HeadObject', 'GetObjectTagging'])
  })

  it('keeps the tag and reports the failure when the tags cannot be read', async () => {
    const down = Object.assign(new Error('down'), { name: 'InternalError' })
    const { service, sent } = setup({ GetObjectTaggingCommand: down }, undefined, true, cleanup)
    const error = await refusal(service.confirm(confirm()))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_PROVIDER_ERROR)
    expect(sent()).toEqual(['HeadObject', 'GetObjectTagging'])
  })

  it('keeps the tag and reports the failure when the others cannot be written back', async () => {
    const down = Object.assign(new Error('down'), { name: 'InternalError' })
    const answers = { ...tagged(PENDING, { Key: 'k', Value: 'v' }), PutObjectTaggingCommand: down }
    const { service, sent } = setup(answers, undefined, true, cleanup)
    const error = await refusal(service.confirm(confirm()))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_PROVIDER_ERROR)
    expect(sent()).toEqual(['HeadObject', 'GetObjectTagging', 'PutObjectTagging'])
  })

  it('keeps the object and its tag, so it can still expire, when the quota cannot be asked', async () => {
    const check = (): UploadQuotaAnswer => {
      throw new Error('down')
    }
    const { service, sent } = setup({}, { check }, true, cleanup)
    const error = await refusal(service.confirm(confirm()))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_QUOTA_UNAVAILABLE)
    expect(sent()).toEqual(['HeadObject'])
  })

  it('keeps the tag of an object that is not there, and removes nothing', async () => {
    const { service, sent } = setup({ HeadObjectCommand: NOT_FOUND }, undefined, true, cleanup)
    await refusal(service.confirm(confirm()))
    expect(sent()).toEqual(['HeadObject'])
  })

  it('keeps the tag and reports the failure when it cannot be removed', async () => {
    const down = Object.assign(new Error('down'), { name: 'InternalError' })
    const answers = { ...tagged(PENDING), DeleteObjectTaggingCommand: down }
    const { service, sent } = setup(answers, undefined, true, cleanup)
    const error = await refusal(service.confirm(confirm()))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_PROVIDER_ERROR)
    expect(sent()).toEqual(['HeadObject', 'GetObjectTagging', 'DeleteObjectTagging'])
  })

  it('leaves the tag alone when the cleanup is off', async () => {
    const { service, sent } = setup()
    await service.confirm(confirm())
    expect(sent()).toEqual(['HeadObject'])
  })
})

describe('confirm', () => {
  it('answers the same for the same object, however often it is asked', async () => {
    const { service, sent } = setup()
    const first = await service.confirm(confirm())
    expect(await service.confirm(confirm())).toEqual(first)
    expect(sent()).toEqual(['HeadObject', 'HeadObject'])
  })

  const unreadable = Object.defineProperty({ sizeBytes: 12 }, 'contentType', {
    get: () => {
      throw new Error('secret')
    }
  })

  it.each<[string, unknown]>([
    ['nothing', undefined],
    ['null', null],
    ['unreadable', unreadable]
  ])('refuses an `expected` that is %s', async (_, given) => {
    const { service, sent } = setup()
    const error = await refusal(service.confirm(confirm({ expected: given })))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_VALIDATION_FAILED)
    expect(details(error).field).toBe('expected')
    expect(sent()).toEqual([])
  })

  it('reports an object that is not there', async () => {
    const { service } = setup({ HeadObjectCommand: NOT_FOUND })
    const error = await refusal(service.confirm(confirm()))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_OBJECT_NOT_FOUND)
  })

  it.each<[string, unknown]>([
    ['fails', named('Boom')],
    ['gives no size', { ...STORED, ContentLength: undefined }],
    ['gives no ETag', { ...STORED, ETag: undefined }],
    ['gives no date', { ...STORED, LastModified: 'today' }]
  ])('reports a HeadObject that %s, and deletes nothing', async (_, answer) => {
    const { service, sent } = setup({ HeadObjectCommand: answer })
    const error = await refusal(service.confirm(confirm()))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_PROVIDER_ERROR)
    expect(sent()).toEqual(['HeadObject'])
  })

  it.each([
    ['size', { ...STORED, ContentLength: 11 }],
    ['content-type', { ...STORED, ContentType: 'text/html' }],
    ['content-type', { ...STORED, ContentType: undefined }]
  ])('deletes an object of another %s', async (reason, answer) => {
    const { service, records, sent } = setup({ HeadObjectCommand: answer })
    const error = await refusal(service.confirm(confirm()))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_UPLOAD_MISMATCH)
    expect(details(error)).toEqual({ key: KEY, reason })
    expect(sent()).toEqual(['HeadObject', 'DeleteObject'])
    expect(told(records)).toEqual(['requested', 'failed STORAGE_UPLOAD_MISMATCH'])
  })

  it('says so when the refused object could not be deleted', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const { service } = setup({
      HeadObjectCommand: { ...STORED, ContentLength: 1 },
      DeleteObjectCommand: named('Boom')
    })
    const error = await refusal(service.confirm(confirm()))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_UPLOAD_MISMATCH)
    expect(details(error)).toMatchObject({ cleanup: 'failed' })
    expect(JSON.stringify(warn.mock.calls)).toContain('STORAGE_UPLOAD_CLEANUP_FAILED')
  })

  it('asks the quota again once the object exists, with the size stored', async () => {
    const check = jest.fn().mockReturnValue({ ok: true })
    const { service } = setup({}, { check })
    await service.confirm(confirm())
    expect(check).toHaveBeenCalledWith({ scope, key: KEY, sizeBytes: 12, phase: 'confirm' })
  })

  it('does not pass on what the quota rule puts in an unavailable error of its own', async () => {
    const check = (): UploadQuotaAnswer => {
      throw new StorageException(STORAGE_ERROR_CODES.STORAGE_QUOTA_UNAVAILABLE, undefined, {
        internal: 'host detail'
      })
    }
    const { service, sent } = setup({}, { check })
    const error = await refusal(service.confirm(confirm()))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_QUOTA_UNAVAILABLE)
    expect(JSON.stringify(details(error))).not.toContain('host detail')
    expect(sent()).toEqual(['HeadObject'])
  })

  it('keeps the object when the quota answer cannot be read', async () => {
    const check = (): UploadQuotaAnswer => {
      const answer = {}
      Object.defineProperty(answer, 'ok', {
        get() {
          throw new Error('getter')
        }
      })
      return answer as UploadQuotaAnswer
    }
    const { service, sent } = setup({}, { check })
    const error = await refusal(service.confirm(confirm()))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_QUOTA_UNAVAILABLE)
    expect(sent()).toEqual(['HeadObject'])
  })

  it('deletes an object the quota now refuses', async () => {
    const check = (): UploadQuotaAnswer => ({ ok: false, usedBytes: 20, limitBytes: 21 })
    const { service, sent } = setup({}, { check })
    const error = await refusal(service.confirm(confirm()))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_QUOTA_EXCEEDED)
    expect(sent()).toEqual(['HeadObject', 'DeleteObject'])
  })

  it('keeps the object when the quota cannot be asked', async () => {
    const check = (): UploadQuotaAnswer => {
      throw new Error('down')
    }
    const { service, sent } = setup({}, { check })
    const error = await refusal(service.confirm(confirm()))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_QUOTA_UNAVAILABLE)
    expect(sent()).toEqual(['HeadObject'])
  })

  const exceeded = (): StorageException =>
    new StorageException(STORAGE_ERROR_CODES.STORAGE_QUOTA_EXCEEDED)

  it.each([
    [
      'throws',
      (): UploadQuotaAnswer => {
        throw exceeded()
      }
    ],
    ['rejects with', (): Promise<UploadQuotaAnswer> => Promise.reject(exceeded())]
  ])('keeps the object when the quota rule %s a refusal instead of answering', async (_, check) => {
    const { service, sent } = setup({}, { check })
    const error = await refusal(service.confirm(confirm()))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_QUOTA_UNAVAILABLE)
    expect(sent()).toEqual(['HeadObject'])
  })
})

describe('abort', () => {
  const ended = { ...target, uploadId: 'u-1' }

  it('drops the upload, and succeeds when there is none', async () => {
    const gone = setup({ AbortMultipartUploadCommand: named('NoSuchUpload') })
    await expect(gone.service.abort(ended)).resolves.toBeUndefined()
    const { service, records, sent } = setup()
    await service.abort(ended)
    expect(sent()).toEqual(['AbortMultipartUpload'])
    expect(told(records)).toEqual(['requested', 'succeeded'])
    expect(records[0]?.action).toBe('storage.upload.abort')
  })

  it('reports any other failure', async () => {
    const { service, records } = setup({ AbortMultipartUploadCommand: named('Boom') })
    const error = await refusal(service.abort(ended))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_PROVIDER_ERROR)
    expect(told(records)).toEqual(['requested', 'failed STORAGE_PROVIDER_ERROR'])
  })

  it('refuses a key outside the scope', async () => {
    const { service, sent } = setup()
    const error = await refusal(service.abort({ ...ended, key: 'tenants/other/file' }))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_KEY_OUTSIDE_SCOPE)
    expect(sent()).toEqual([])
  })
})

describe('remove', () => {
  it('deletes the object that is there', async () => {
    const { service, records, sent } = setup()
    expect(await service.remove(target)).toEqual({ status: 'removed' })
    expect(sent()).toEqual(['HeadObject', 'DeleteObject'])
    expect(told(records)).toEqual(['requested', 'succeeded'])
    expect(records[0]?.action).toBe('storage.object.remove')
  })

  it('answers `missing`, audited, when there is none', async () => {
    const { service, records, sent } = setup({ HeadObjectCommand: NOT_FOUND })
    expect(await service.remove(target)).toEqual({ status: 'missing' })
    expect(sent()).toEqual(['HeadObject'])
    expect(told(records)).toEqual(['requested', 'succeeded'])
  })

  it('reports a delete that fails', async () => {
    const { service } = setup({ DeleteObjectCommand: named('Boom') })
    const error = await refusal(service.remove(target))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_PROVIDER_ERROR)
  })

  it('refuses every ending when the module has no storage', async () => {
    const { service, records } = setup({}, undefined, false)
    const calls = [
      service.complete(complete()),
      service.confirm(confirm()),
      service.abort({ ...target, uploadId: 'u' }),
      service.remove(target),
      service.signParts({ ...target, uploadId: 'u', sizeBytes: 1, partNumbers: [1] })
    ]
    for (const call of calls) {
      expect((await refusal(call)).code).toBe(STORAGE_ERROR_CODES.STORAGE_NOT_CONFIGURED)
    }
    expect(records).toHaveLength(0)
  })
})
