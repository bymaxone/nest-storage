/**
 * @fileoverview The read methods of the upload session service, against a fake client.
 * @layer uploads
 */
jest.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: recording() }))

import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import {
  GetObjectCommand,
  type GetObjectCommandInput,
  ListObjectsV2Command,
  ListPartsCommand,
  S3Client
} from '@aws-sdk/client-s3'
import {
  STORAGE_ERROR_CODES,
  type StorageErrorCode
} from '../shared/constants/error-codes.constants'
import type { ResolvedBymaxStorageOptions } from '../server/config/resolved-options'
import { StorageException } from '../server/errors/storage-exception'
import { S3ClientProvider } from '../server/providers/s3-client.provider'
import { KeyResolverService } from '../server/services/key-resolver.service'
import type { ResolvedUploadsOptions } from './interfaces/uploads-options.interface'
import { UploadSessionService } from './upload-session.service'

/** A mock whose recorded arguments are read back with a type of the test's choosing. */
type Recording = jest.Mock<Promise<unknown>, unknown[]>

function recording(answer?: (...args: unknown[]) => Promise<unknown>): Recording {
  const mock: Recording = jest.fn<Promise<unknown>, unknown[]>()
  if (answer) mock.mockImplementation(answer)
  return mock
}

const presign = jest.mocked(getSignedUrl)
const SIGNED = 'https://s3.example.com/b/k?X-Amz-Signature=abc'
const scope = { prefix: 'tenants/t1' }
const KEY = 'tenants/t1/file'
const UPLOAD = 'upload-1'

interface Setup {
  core?: Partial<ResolvedBymaxStorageOptions>
  uploads?: Partial<ResolvedUploadsOptions>
  configured?: boolean
  send?: Recording
}

function setup(given: Setup = {}): { service: UploadSessionService; send: Recording } {
  const core = {
    bucket: 'bucket',
    keyPrefix: 'app',
    multipart: { thresholdBytes: 6, partSizeBytes: 5, queueSize: 3 },
    requestTimeoutMs: 30_000,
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
  const send = given.send ?? recording().mockResolvedValue({})
  const provider = new S3ClientProvider(core)
  jest.spyOn(provider, 'isConfigured').mockReturnValue(given.configured ?? true)
  jest
    .spyOn(provider, 'getClient')
    .mockReturnValue(Object.assign(new S3Client({ region: 'us-east-1' }), { send }))
  const service = new UploadSessionService(core, uploads, provider, new KeyResolverService(core))
  return { service, send }
}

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

/** The input of the command the presigner was given. */
function signedInput(): GetObjectCommandInput {
  const command = presign.mock.calls[0]?.[1] as GetObjectCommand
  expect(command).toBeInstanceOf(GetObjectCommand)
  return command.input
}

/** A send that answers only when its signal aborts, as the SDK does. */
function hanging(): Recording {
  return recording(
    (...args) =>
      new Promise((_resolve, reject) => {
        const { abortSignal } = args[1] as { abortSignal: AbortSignal }
        abortSignal.addEventListener('abort', () => {
          reject(new Error('aborted by signal'))
        })
      })
  )
}

beforeEach(() => {
  presign.mockReset()
  presign.mockResolvedValue(SIGNED)
})

describe('describeConfig', () => {
  it('lists every limit a client must know', () => {
    const { service, send } = setup({
      core: { validation: { mimeWhitelist: ['image/*'], maxSizeBytes: 100 } }
    })
    expect(service.describeConfig()).toEqual({
      isConfigured: true,
      mimeWhitelist: ['image/*'],
      maxSizeBytes: 100,
      multipart: { thresholdBytes: 6, partSizeBytes: 5, parallelism: 3 },
      defaultDownloadTtlSeconds: 60,
      maxDownloadTtlSeconds: 300,
      maxUsagePages: 3,
      uploadTtlSeconds: 120,
      maxPartsPerRequest: 2,
      isQuotaConfigured: false,
      isAuditConfigured: false
    })
    expect(send).not.toHaveBeenCalled()
  })

  it.each([[undefined], [{}], [{ mimeWhitelist: [] }]])(
    'answers null for a limit that is not set (%j)',
    (validation) => {
      const { service } = setup({ core: { ...(validation && { validation }) }, configured: false })
      expect(service.describeConfig()).toMatchObject({
        isConfigured: false,
        mimeWhitelist: null,
        maxSizeBytes: null
      })
    }
  )

  it('says a quota rule is configured when one is given', () => {
    const { service } = setup({ uploads: { quota: { check: () => ({ ok: true }) } } })
    expect(service.describeConfig().isQuotaConfigured).toBe(true)
  })

  it('hands out a copy of the whitelist', () => {
    const mimeWhitelist = ['image/png']
    const { service } = setup({ core: { validation: { mimeWhitelist } } })
    expect(service.describeConfig().mimeWhitelist).not.toBe(mimeWhitelist)
  })

  it('repeats no credential, endpoint, bucket or key prefix', () => {
    const marker = 'MARKER-7f3a'
    const { service } = setup({
      core: {
        endpoint: `https://${marker}.example.com`,
        bucket: marker,
        keyPrefix: marker,
        credentials: { accessKeyId: marker, secretAccessKey: marker, sessionToken: marker }
      }
    })
    expect(JSON.stringify(service.describeConfig())).not.toContain(marker)
  })
})

describe('what an error says about the host', () => {
  const bucket = 'MARKER-host-bucket'
  const request = { scope, key: KEY, uploadId: UPLOAD }

  it.each([
    ['a presigner failure', {}, (service: UploadSessionService) => service.getDownloadUrl(request)],
    ['a refused listing', {}, (service: UploadSessionService) => service.listParts(request)],
    [
      'an unreadable listing',
      { Parts: 'x' },
      (service: UploadSessionService) => service.listParts(request)
    ],
    [
      'a refused measurement',
      {},
      (service: UploadSessionService) => service.measureUsage({ scope })
    ]
  ])('does not name the configured bucket after %s', async (_case, answer, call) => {
    presign.mockRejectedValue(new Error('down'))
    const send = recording()
    if ('Parts' in answer) send.mockResolvedValue(answer)
    else send.mockRejectedValue(new Error('down'))
    const { service } = setup({ core: { bucket }, send })
    const error = await refusal(call(service))
    expect(details(error).op).toBeDefined()
    expect(JSON.stringify(error.getResponse())).not.toContain(bucket)
  })
})

describe('getDownloadUrl', () => {
  it('signs a GET of the prefixed key as an attachment for the default lifetime', async () => {
    const { service } = setup()
    const before = Date.now()
    const result = await service.getDownloadUrl({ scope, key: KEY })
    expect(result).toEqual({
      url: SIGNED,
      method: 'GET',
      requiredHeaders: {},
      expiresAt: expect.any(Date) as Date
    })
    expect(result.expiresAt.getTime()).toBeGreaterThanOrEqual(before + 60_000)
    expect(result.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 60_000)
    expect(signedInput()).toEqual({
      Bucket: 'bucket',
      Key: `app/${KEY}`,
      ResponseContentDisposition: 'attachment'
    })
    expect(presign.mock.calls[0]?.[2]).toEqual({ expiresIn: 60 })
  })

  it('encodes the file name and takes the disposition and lifetime asked for', async () => {
    const { service } = setup()
    await service.getDownloadUrl({
      scope,
      key: KEY,
      fileName: 'a"é.png',
      disposition: 'inline',
      ttlSeconds: 300
    })
    expect(signedInput().ResponseContentDisposition).toBe(
      'inline; filename="a__.png"; filename*=UTF-8\'\'a%22%C3%A9.png'
    )
    expect(presign.mock.calls[0]?.[2]).toEqual({ expiresIn: 300 })
  })

  it.each([[0], [301], [1.5], [Number.NaN], ['60'], [null]])(
    'refuses a lifetime of %p instead of clamping it',
    async (ttlSeconds) => {
      const { service } = setup()
      const error = await refusal(
        service.getDownloadUrl({ scope, key: KEY, ttlSeconds: ttlSeconds as number })
      )
      expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_SIGNED_URL_TTL_INVALID)
      expect(presign).not.toHaveBeenCalled()
    }
  )

  it.each([
    ['fileName', ''],
    ['fileName', 'a'.repeat(256)],
    ['fileName', 7],
    ['disposition', 'form-data'],
    ['disposition', null]
  ])('refuses a bad %s without repeating it', async (field, value) => {
    const { service } = setup()
    const error = await refusal(service.getDownloadUrl({ scope, key: KEY, [field]: value }))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_VALIDATION_FAILED)
    const needs =
      field === 'fileName' ? 'a string of 1 to 255 characters' : "'attachment' or 'inline'"
    expect(details(error)).toEqual({ field, reason: `${field} must be ${needs}` })
  })

  it('names the file itself when the key would give it a name with a format character', async () => {
    const { service } = setup()
    await service.getDownloadUrl({ scope, key: `${scope.prefix}/a\u202eb` })
    expect(signedInput().ResponseContentDisposition).toBe(
      'attachment; filename="ab"; filename*=UTF-8\'\'ab'
    )
  })

  it('takes attachment by name and a lifetime of one second', async () => {
    const { service } = setup()
    await service.getDownloadUrl({ scope, key: KEY, disposition: 'attachment', ttlSeconds: 1 })
    expect(signedInput().ResponseContentDisposition).toBe('attachment')
    expect(presign.mock.calls[0]?.[2]).toEqual({ expiresIn: 1 })
  })

  it('says which lifetimes it takes', async () => {
    const { service } = setup()
    const error = await refusal(service.getDownloadUrl({ scope, key: KEY, ttlSeconds: 0 }))
    expect(details(error)).toEqual({ reason: 'ttlSeconds must be a whole number from 1 to 300' })
  })

  it('accepts a file name of 255 characters', async () => {
    const { service } = setup()
    await service.getDownloadUrl({ scope, key: KEY, fileName: 'a'.repeat(255) })
    expect(presign).toHaveBeenCalledTimes(1)
  })

  it('maps a presigner failure and passes a library refusal through', async () => {
    const { service } = setup()
    presign.mockRejectedValueOnce(new Error('boom'))
    const mapped = await refusal(service.getDownloadUrl({ scope, key: KEY }))
    expect(mapped.code).toBe(STORAGE_ERROR_CODES.STORAGE_PROVIDER_ERROR)
    expect(details(mapped)).toMatchObject({ op: 'getDownloadUrl', key: KEY })
    const own = new StorageException(STORAGE_ERROR_CODES.STORAGE_TIMEOUT)
    presign.mockRejectedValueOnce(own)
    expect(await refusal(service.getDownloadUrl({ scope, key: KEY }))).toBe(own)
  })

  it('refuses without a bucket', async () => {
    const { service } = setup({ core: { bucket: '' } })
    const error = await refusal(service.getDownloadUrl({ scope, key: KEY }))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_BUCKET_UNDEFINED)
  })
})

describe('listParts', () => {
  const part = { PartNumber: 1, ETag: '"a"', Size: 5 }

  it('returns one page of parts and a cursor that continues it', async () => {
    const send = recording()
      .mockResolvedValueOnce({ Parts: [part], IsTruncated: true, NextPartNumberMarker: '1' })
      .mockResolvedValueOnce({ Parts: [{ ...part, PartNumber: 2 }], IsTruncated: false })
    const { service } = setup({ send })
    const first = await service.listParts({ scope, key: KEY, uploadId: UPLOAD })
    expect(first).toEqual({
      items: [{ partNumber: 1, etag: '"a"', sizeBytes: 5 }],
      nextCursor: '1'
    })
    const second = await service.listParts({
      scope,
      key: KEY,
      uploadId: UPLOAD,
      cursor: String(first.nextCursor)
    })
    expect(second.nextCursor).toBeNull()
    const commands = send.mock.calls.map((call) => call[0] as ListPartsCommand)
    expect(commands[0]).toBeInstanceOf(ListPartsCommand)
    expect(commands[0]?.input).toEqual({
      Bucket: 'bucket',
      Key: `app/${KEY}`,
      UploadId: UPLOAD,
      PartNumberMarker: undefined
    })
    expect(commands[1]?.input.PartNumberMarker).toBe('1')
  })

  it('returns no items for an upload that holds none', async () => {
    const { service } = setup()
    expect(await service.listParts({ scope, key: KEY, uploadId: UPLOAD })).toEqual({
      items: [],
      nextCursor: null
    })
  })

  it.each([
    [{ name: 'NoSuchUpload' }],
    [{ Code: 'NoSuchUpload' }],
    [{ name: 'Unknown', $metadata: { httpStatusCode: 404 } }]
  ])('answers an unknown upload as not found (%j)', async (failure) => {
    const send = recording().mockRejectedValue(failure)
    const { service } = setup({ send })
    const error = await refusal(service.listParts({ scope, key: KEY, uploadId: UPLOAD }))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_UPLOAD_NOT_FOUND)
    expect(error.getStatus()).toBe(404)
    expect(JSON.stringify(error.getResponse())).not.toContain(UPLOAD)
  })

  it('keeps a missing bucket a missing bucket', async () => {
    const send = recording().mockRejectedValue({
      name: 'NoSuchBucket',
      $metadata: { httpStatusCode: 404 }
    })
    const { service } = setup({ send })
    const error = await refusal(service.listParts({ scope, key: KEY, uploadId: UPLOAD }))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_BUCKET_NOT_FOUND)
  })

  it.each([
    [{ Parts: [{ ...part, PartNumber: 0 }] }],
    [{ Parts: [{ ...part, PartNumber: 10_001 }] }],
    [{ Parts: [{ ...part, PartNumber: '1' }] }],
    [{ Parts: [{ ...part, ETag: '' }] }],
    [{ Parts: [{ ...part, ETag: 1 }] }],
    [{ Parts: [{ ...part, Size: -1 }] }],
    [{ Parts: [{ ...part, Size: Number.NaN }] }],
    [{ Parts: [null] }],
    [{ Parts: 'x' }],
    [{ IsTruncated: true }],
    [{ IsTruncated: true, NextPartNumberMarker: '0' }],
    [{ IsTruncated: true, NextPartNumberMarker: 'x' }]
  ])('refuses a listing it cannot read (%j)', async (answer) => {
    const { service } = setup({ send: recording().mockResolvedValue(answer) })
    const error = await refusal(service.listParts({ scope, key: KEY, uploadId: UPLOAD }))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_PROVIDER_ERROR)
  })

  it('refuses a marker that does not move forward', async () => {
    const send = recording().mockResolvedValue({ IsTruncated: true, NextPartNumberMarker: '5' })
    const { service } = setup({ send })
    const error = await refusal(
      service.listParts({ scope, key: KEY, uploadId: UPLOAD, cursor: '5' })
    )
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_PROVIDER_ERROR)
  })

  it.each([
    ['uploadId', undefined],
    ['uploadId', ''],
    ['uploadId', 'u'.repeat(2049)],
    ['cursor', ''],
    ['cursor', '0'],
    ['cursor', '10001'],
    ['cursor', '1x'],
    ['cursor', '05'],
    ['cursor', '1.5'],
    ['cursor', 7]
  ])('refuses a bad %s without a provider call', async (field, value) => {
    const { service, send } = setup()
    const error = await refusal(
      service.listParts({ scope, key: KEY, uploadId: UPLOAD, [field]: value })
    )
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_VALIDATION_FAILED)
    const needs =
      field === 'uploadId' ? 'a string of 1 to 2048 characters' : 'the nextCursor of a page before'
    expect(details(error)).toEqual({ field, reason: `${field} must be ${needs}` })
    expect(send).not.toHaveBeenCalled()
  })

  it.each([['12'], ['10000']])('takes the cursor %s', async (cursor) => {
    const { service, send } = setup()
    await service.listParts({ scope, key: KEY, uploadId: UPLOAD, cursor })
    expect((send.mock.calls[0]?.[0] as ListPartsCommand).input.PartNumberMarker).toBe(cursor)
  })

  it('returns an empty part with the highest part number', async () => {
    const answer = { Parts: [{ PartNumber: 10_000, ETag: '"z"', Size: 0 }] }
    const { service } = setup({ send: recording().mockResolvedValue(answer) })
    const page = await service.listParts({ scope, key: KEY, uploadId: UPLOAD })
    expect(page.items).toEqual([{ partNumber: 10_000, etag: '"z"', sizeBytes: 0 }])
  })

  it('names the operation and the key when the listing fails or cannot be read', async () => {
    const request = { scope, key: KEY, uploadId: UPLOAD }
    const failing = setup({ send: recording().mockRejectedValue(new Error('down')) })
    expect(details(await refusal(failing.service.listParts(request)))).toMatchObject({
      op: 'listParts',
      key: KEY
    })
    const unreadable = setup({ send: recording().mockResolvedValue({ Parts: 'x' }) })
    expect(details(await refusal(unreadable.service.listParts(request)))).toMatchObject({
      op: 'listParts',
      key: KEY,
      reason: 'the listing could not be read'
    })
  })
})

describe('measureUsage', () => {
  const object = (name: string, size: number): { Key: string; Size: number } => ({
    Key: `app/${scope.prefix}/${name}`,
    Size: size
  })

  it('sums the objects under the scope and no other', async () => {
    const send = recording().mockResolvedValue({
      Contents: [object('a', 1), object('b/c', 2), { Key: 'app/tenants/t10/x', Size: 100 }]
    })
    const { service } = setup({ send })
    expect(await service.measureUsage({ scope })).toEqual({
      bytes: 3,
      objectCount: 2,
      isComplete: true,
      cursor: null
    })
    const command = send.mock.calls[0]?.[0] as ListObjectsV2Command
    expect(command).toBeInstanceOf(ListObjectsV2Command)
    expect(command.input).toEqual({
      Bucket: 'bucket',
      Prefix: 'app/tenants/t1/',
      MaxKeys: 1000,
      ContinuationToken: undefined
    })
  })

  it('reads at most maxUsagePages pages and resumes where it stopped', async () => {
    const page = (next?: string): object => ({
      Contents: [object('a', 1)],
      IsTruncated: next !== undefined,
      NextContinuationToken: next
    })
    const send = recording()
      .mockResolvedValueOnce(page('t1'))
      .mockResolvedValueOnce(page('t2'))
      .mockResolvedValueOnce(page('t3'))
      .mockResolvedValueOnce(page())
    const { service } = setup({ send })
    const first = await service.measureUsage({ scope })
    expect(first).toEqual({ bytes: 3, objectCount: 3, isComplete: false, cursor: 't3' })
    expect(send).toHaveBeenCalledTimes(3)
    const rest = await service.measureUsage({ scope, cursor: 't3' })
    expect(rest).toEqual({ bytes: 1, objectCount: 1, isComplete: true, cursor: null })
    const tokens = send.mock.calls.map(
      (call) => (call[0] as ListObjectsV2Command).input.ContinuationToken
    )
    expect(tokens).toEqual([undefined, 't1', 't2', 't3'])
  })

  it('counts nothing for an empty scope', async () => {
    const { service } = setup()
    expect(await service.measureUsage({ scope })).toEqual({
      bytes: 0,
      objectCount: 0,
      isComplete: true,
      cursor: null
    })
  })

  it.each([
    [{ Contents: [{ Size: 1 }] }],
    [{ Contents: [{ Key: 'app/tenants/t1/a' }] }],
    [{ Contents: [{ Key: 'app/tenants/t1/a', Size: -1 }] }],
    [{ Contents: [{ Key: 'app/tenants/t1/a', Size: Number.POSITIVE_INFINITY }] }],
    [{ Contents: [null] }],
    [{ Contents: 'x' }],
    [{ IsTruncated: true }],
    [{ IsTruncated: true, NextContinuationToken: '' }]
  ])('refuses a listing it cannot read rather than under-count (%j)', async (answer) => {
    // Only the first answer is bad, so accepting it would end in a successful measurement.
    const send = recording().mockResolvedValue({}).mockResolvedValueOnce(answer)
    const { service } = setup({ send })
    const error = await refusal(service.measureUsage({ scope }))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_PROVIDER_ERROR)
  })

  it('refuses a continuation token that does not move', async () => {
    const answer = { IsTruncated: true, NextContinuationToken: 'same' }
    const { service } = setup({ send: recording().mockResolvedValue(answer) })
    const error = await refusal(service.measureUsage({ scope, cursor: 'same' }))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_PROVIDER_ERROR)
  })

  it.each([[''], ['c'.repeat(4097)], [7]])('refuses the cursor %#', async (cursor) => {
    const { service, send } = setup()
    const error = await refusal(service.measureUsage({ scope, cursor: cursor as string }))
    expect(details(error).field).toBe('cursor')
    expect(send).not.toHaveBeenCalled()
  })

  it('maps a provider failure', async () => {
    const { service } = setup({
      send: recording().mockRejectedValue(new Error('boom'))
    })
    const error = await refusal(service.measureUsage({ scope }))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_PROVIDER_ERROR)
    expect(details(error)).toMatchObject({ op: 'measureUsage' })
  })
})

describe('every method that takes a key or a scope', () => {
  type Call = (service: UploadSessionService, request: object) => Promise<unknown>
  const methods: readonly (readonly [string, Call])[] = [
    ['getDownloadUrl', (s, r) => s.getDownloadUrl({ scope, key: KEY, ...r })],
    ['listParts', (s, r) => s.listParts({ scope, key: KEY, uploadId: UPLOAD, ...r })],
    ['measureUsage', (s, r) => s.measureUsage({ scope, ...r })]
  ]

  it.each(methods)('%s fails STORAGE_NOT_CONFIGURED without credentials', async (_name, call) => {
    const { service, send } = setup({ configured: false })
    const error = await refusal(call(service, {}))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_NOT_CONFIGURED)
    expect(send).not.toHaveBeenCalled()
  })

  it.each(methods)('%s refuses a bad scope before any call', async (_name, call) => {
    const { service, send } = setup()
    const error = await refusal(call(service, { scope: { prefix: '../x' } }))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_SCOPE_INVALID)
    expect(send).not.toHaveBeenCalled()
    expect(presign).not.toHaveBeenCalled()
  })

  it.each(methods.slice(0, 2))(
    '%s refuses a key of another scope before any call',
    async (_name, call) => {
      const { service, send } = setup()
      const error = await refusal(call(service, { key: 'tenants/t10/file' }))
      expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_KEY_OUTSIDE_SCOPE)
      expect(send).not.toHaveBeenCalled()
      expect(presign).not.toHaveBeenCalled()
    }
  )

  it.each(methods)('%s refuses a polluted runtime before any call', async (_name, call) => {
    const { service, send } = setup()
    const root = Object.prototype as { zzPlanted?: string }
    let error: StorageException
    root.zzPlanted = 'x'
    try {
      error = await refusal(call(service, {}))
    } finally {
      delete root.zzPlanted
    }
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_VALIDATION_FAILED)
    expect(details(error)).toMatchObject({ planted: 1 })
    expect(send).not.toHaveBeenCalled()
    expect(presign).not.toHaveBeenCalled()
  })

  const listings = methods.slice(1)

  it.each(methods)('%s refuses a look-alike of a signal before any call', async (_name, call) => {
    const { service, send } = setup()
    const lookalike = { aborted: false, addEventListener: () => undefined }
    const error = await refusal(call(service, { abortSignal: lookalike }))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_VALIDATION_FAILED)
    expect(details(error).field).toBe('abortSignal')
    expect(send).not.toHaveBeenCalled()
    expect(presign).not.toHaveBeenCalled()
  })

  it.each(methods)('%s refuses a bad signal before it looks for a bucket', async (_name, call) => {
    const { service } = setup({ core: { bucket: '' } })
    const error = await refusal(call(service, { abortSignal: 'x' }))
    expect(details(error).field).toBe('abortSignal')
  })
  const expectCode = async (work: Promise<unknown>, code: StorageErrorCode): Promise<void> => {
    expect((await refusal(work)).code).toBe(code)
  }

  it.each(methods)('%s ends before any call when already aborted', async (_name, call) => {
    const { service, send } = setup()
    await expectCode(
      call(service, { abortSignal: AbortSignal.abort() }),
      STORAGE_ERROR_CODES.STORAGE_REQUEST_ABORTED
    )
    expect(send).not.toHaveBeenCalled()
    expect(presign).not.toHaveBeenCalled()
  })

  /** A presigner that never answers. */
  const stalledSigning = (): void => {
    presign.mockReturnValue(new Promise<string>(() => undefined))
  }

  it('getDownloadUrl ends when its signal aborts while it signs', async () => {
    stalledSigning()
    const controller = new AbortController()
    const { service } = setup({ uploads: { timeoutMs: 0 } })
    const work = service.getDownloadUrl({ scope, key: KEY, abortSignal: controller.signal })
    controller.abort()
    await expectCode(work, STORAGE_ERROR_CODES.STORAGE_REQUEST_ABORTED)
  })

  it('getDownloadUrl ends with STORAGE_TIMEOUT when signing outlasts its deadline', async () => {
    stalledSigning()
    const { service } = setup({ uploads: { timeoutMs: 20 } })
    const error = await refusal(service.getDownloadUrl({ scope, key: KEY }))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_TIMEOUT)
    expect(details(error)).toEqual({ op: 'getDownloadUrl', key: KEY })
    await expectCode(
      service.getDownloadUrl({ scope, key: KEY, abortSignal: new AbortController().signal }),
      STORAGE_ERROR_CODES.STORAGE_TIMEOUT
    )
  })

  it.each(listings)('%s ends when its signal aborts during the call', async (_name, call) => {
    const controller = new AbortController()
    const { service } = setup({ send: hanging() })
    const work = call(service, { abortSignal: controller.signal })
    controller.abort()
    await expectCode(work, STORAGE_ERROR_CODES.STORAGE_REQUEST_ABORTED)
  })

  it.each(listings)('%s ends with STORAGE_TIMEOUT at its deadline', async (_name, call) => {
    const { service } = setup({ send: hanging(), uploads: { timeoutMs: 20 } })
    await expectCode(call(service, {}), STORAGE_ERROR_CODES.STORAGE_TIMEOUT)
    await expectCode(
      call(service, { abortSignal: new AbortController().signal }),
      STORAGE_ERROR_CODES.STORAGE_TIMEOUT
    )
  })

  it.each(listings)('%s sets no deadline when timeoutMs is 0', async (_name, call) => {
    const send = recording().mockResolvedValue({})
    const { service } = setup({ send, uploads: { timeoutMs: 0 } })
    await call(service, {})
    expect(send.mock.calls[0]?.[1]).toBeUndefined()
  })
})
