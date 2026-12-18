/**
 * @fileoverview What each write method of the upload session service says about its own call: the
 * operation and key an error names, the checks it makes before it looks at anything else, and the
 * caller's abort while the `requested` record is being written.
 * @layer uploads
 */
jest.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: jest.fn() }))

import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { S3Client } from '@aws-sdk/client-s3'
import { STORAGE_ERROR_CODES } from '../shared/constants/error-codes.constants'
import type { ResolvedBymaxStorageOptions } from '../server/config/resolved-options'
import type { StorageException } from '../server/errors/storage-exception'
import { S3ClientProvider } from '../server/providers/s3-client.provider'
import { KeyResolverService } from '../server/services/key-resolver.service'
import type { UploadAuditEvent } from './interfaces/upload-write.interface'
import type { ResolvedUploadsOptions } from './interfaces/uploads-options.interface'
import { UploadSessionService } from './upload-session.service'

const presign = jest.mocked(getSignedUrl)
const scope = { prefix: 'tenants/t1' }
const actor = { id: 'user-1' }
const KEY = 'tenants/t1/file'
const expected = { contentType: 'text/plain', sizeBytes: 5 }

type Send = jest.Mock<Promise<unknown>, unknown[]>

interface Setup {
  core?: Partial<ResolvedBymaxStorageOptions>
  uploads?: Partial<ResolvedUploadsOptions>
  record?: (event: UploadAuditEvent) => Promise<void> | void
  send?: Send
}

const never = (): Promise<never> => new Promise<never>(() => undefined)

/** A send that answers only when its signal aborts, as the SDK does. */
const hanging = (): Send =>
  jest.fn<Promise<unknown>, unknown[]>().mockImplementation(
    (...args) =>
      new Promise((_resolve, reject) => {
        const { abortSignal } = args[1] as { abortSignal: AbortSignal }
        abortSignal.addEventListener('abort', () => {
          reject(new Error('aborted by signal'))
        })
      })
  )

function setup(given: Setup = {}): { service: UploadSessionService; send: Send } {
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
  const send: Send = given.send ?? jest.fn<Promise<unknown>, unknown[]>().mockResolvedValue({})
  const provider = new S3ClientProvider(core)
  jest.spyOn(provider, 'isConfigured').mockReturnValue(true)
  jest
    .spyOn(provider, 'getClient')
    .mockReturnValue(Object.assign(new S3Client({ region: 'us-east-1' }), { send }))
  const service = new UploadSessionService(
    core,
    uploads,
    provider,
    new KeyResolverService(core),
    undefined,
    { record: given.record ?? ((): void => undefined) }
  )
  return { service, send }
}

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

type Call = (service: UploadSessionService, more?: object) => Promise<unknown>

/** Each write method with a request it accepts, the operation it names and how it can be stalled. */
const WRITES: readonly {
  name: string
  call: Call
  stall: Setup
}[] = [
  {
    name: 'begin',
    call: (s, more = {}) =>
      s.begin({ scope, actor, contentType: 'text/plain', sizeBytes: 5, ...more }),
    stall: { uploads: { quota: { check: never } } }
  },
  {
    name: 'signParts',
    call: (s, more = {}) =>
      s.signParts({ scope, key: KEY, uploadId: 'u-1', sizeBytes: 12, partNumbers: [1], ...more }),
    stall: {}
  },
  {
    name: 'complete',
    call: (s, more = {}) =>
      s.complete({
        scope,
        actor,
        key: KEY,
        uploadId: 'u-1',
        parts: [{ partNumber: 1, etag: '"1"' }],
        expected,
        ...more
      }),
    stall: {}
  },
  {
    name: 'confirm',
    call: (s, more = {}) => s.confirm({ scope, actor, key: KEY, expected, ...more }),
    stall: {}
  },
  {
    name: 'abort',
    call: (s, more = {}) => s.abort({ scope, actor, key: KEY, uploadId: 'u-1', ...more }),
    stall: {}
  },
  {
    name: 'remove',
    call: (s, more = {}) => s.remove({ scope, actor, key: KEY, ...more }),
    stall: {}
  }
]

beforeEach(() => {
  presign.mockReset()
  presign.mockImplementation(never)
})

describe.each(WRITES)('$name', ({ name, call, stall }) => {
  it('names its operation and its key in the error of a call that outlasts its deadline', async () => {
    const send = hanging()
    const { service } = setup({ ...stall, send, uploads: { ...stall.uploads, timeoutMs: 20 } })
    const error = await refusal(call(service))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_TIMEOUT)
    expect(details(error)).toMatchObject({
      op: name,
      key: expect.stringMatching(/^tenants\/t1\/\S+$/) as string
    })
  })

  it('refuses a bad signal before it looks for a bucket', async () => {
    const { service } = setup({ core: { bucket: '' } })
    const error = await refusal(call(service, { abortSignal: 'x' }))
    expect(details(error).field).toBe('abortSignal')
  })

  it('refuses a polluted runtime before it reads its request', async () => {
    const { service, send } = setup()
    const root = Object.prototype as { zzPlanted?: string }
    root.zzPlanted = 'x'
    let error: StorageException
    try {
      error = await refusal(call(service))
    } finally {
      delete root.zzPlanted
    }
    expect(details(error)).toMatchObject({ planted: 1 })
    expect(send).not.toHaveBeenCalled()
  })
})

describe.each(WRITES.filter(({ name }) => !['signParts'].includes(name)))(
  '$name while its `requested` record is being written',
  ({ call }) => {
    it('reports the caller’s abort, not the sink', async () => {
      const controller = new AbortController()
      const record = (event: UploadAuditEvent): Promise<void> => {
        if (event.outcome !== 'requested') return Promise.resolve()
        controller.abort()
        return never()
      }
      const { service, send } = setup({ record })
      const error = await refusal(call(service, { abortSignal: controller.signal }))
      expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_REQUEST_ABORTED)
      expect(send).not.toHaveBeenCalled()
    })
  }
)
