/**
 * @fileoverview The admin service on a real storage module whose S3 client is a `send` spy: what
 * `describeConfig` shows and withholds, the `checkBucket` union, the one-probe-at-a-time rule, and the
 * lifecycle projection with its edge cases.
 * @layer admin
 */
import { GetBucketLifecycleConfigurationCommand, HeadBucketCommand } from '@aws-sdk/client-s3'
import { Test } from '@nestjs/testing'
import { BymaxStorageModule } from '../server/bymax-storage.module'
import type { BymaxStorageModuleOptions } from '../server/interfaces/storage-module-options.interface'
import { S3ClientProvider } from '../server/providers/s3-client.provider'
import { STORAGE_ERROR_CODES } from '../shared/constants/error-codes.constants'
import { BymaxStorageAdminModule } from './admin.module'
import type { BymaxStorageAdminModuleOptions } from './interfaces/admin-options.interface'
import { StorageAdminService } from './storage-admin.service'

const ACCESS = 'MARKER-ACCESS-KEY-ID'
const SECRET = 'MARKER-SECRET-ACCESS-KEY'
const SESSION = 'MARKER-SESSION-TOKEN'
const KMS = 'MARKER-KMS-KEY-ID'

const base: BymaxStorageModuleOptions = {
  endpoint: 'https://s3.us-east-1.amazonaws.com',
  region: 'us-east-1',
  bucket: 'bucket',
  credentials: { accessKeyId: ACCESS, secretAccessKey: SECRET, sessionToken: SESSION },
  keyPrefix: 'app/'
}

type Send = (command: unknown, options?: { abortSignal?: AbortSignal }) => Promise<unknown>

interface Harness {
  service: StorageAdminService
  send: jest.Mock<ReturnType<Send>, Parameters<Send>>
  close: () => Promise<void>
}

async function harness(
  core: BymaxStorageModuleOptions = base,
  admin: BymaxStorageAdminModuleOptions = {},
  answer: Send = () => Promise.resolve({})
): Promise<Harness> {
  const moduleRef = await Test.createTestingModule({
    imports: [BymaxStorageModule.forRoot(core), BymaxStorageAdminModule.forRoot(admin)]
  }).compile()
  await moduleRef.init()
  const send = jest.fn<ReturnType<Send>, Parameters<Send>>(answer)
  const provider = moduleRef.get(S3ClientProvider, { strict: false })
  if (provider.isConfigured()) {
    jest.spyOn(provider.getClient(), 'send').mockImplementation(send as never)
  }
  return { service: moduleRef.get(StorageAdminService), send, close: () => moduleRef.close() }
}

const failure = (name: string, status: number): Send => {
  return () =>
    Promise.reject(Object.assign(new Error(name), { name, $metadata: { httpStatusCode: status } }))
}

/** A request that stays open until its signal aborts, as the SDK does. */
const hanging: Send = (_command, options) =>
  new Promise((_resolve, reject) => {
    options?.abortSignal?.addEventListener('abort', () => {
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
    })
  })

/** Waits until the request has reached the client. */
async function sent(send: jest.Mock): Promise<void> {
  while (send.mock.calls.length === 0) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}

/** The `operation` a library error reports about the call that failed. */
async function operationOf(work: Promise<unknown>): Promise<unknown> {
  return await work.then(
    () => undefined,
    (error: unknown) => {
      const body = (error as { getResponse: () => unknown }).getResponse()
      return (body as { error?: { details?: { operation?: unknown } } }).error?.details?.operation
    }
  )
}

async function codeOf(work: Promise<unknown>): Promise<unknown> {
  return await work.then(
    () => undefined,
    (error: unknown) => (error as { code?: unknown }).code
  )
}

describe('StorageAdminService.describeConfig', () => {
  it('shows where files go and under which limits', async () => {
    const { service, send, close } = await harness({
      ...base,
      forcePathStyle: true,
      cdnBaseUrl: 'https://cdn.example.com/assets',
      validation: {
        mimeWhitelist: ['image/*'],
        maxSizeBytes: 1024,
        customValidators: [
          { name: 'magic-bytes', validate: () => Promise.resolve({ ok: true as const }) }
        ]
      },
      serverSideEncryption: 'aws:kms',
      kmsKeyId: KMS
    })
    const description = service.describeConfig()
    expect(description).toMatchObject({
      isConfigured: true,
      provider: 'aws-s3',
      endpointHost: 's3.us-east-1.amazonaws.com',
      isTls: true,
      region: 'us-east-1',
      bucket: 'bucket',
      isPathStyle: true,
      keyPrefix: 'app/',
      credentials: { isAccessKeySet: true, isSecretSet: true, isSessionTokenSet: true },
      cdnHost: 'cdn.example.com',
      validation: {
        isEnabled: true,
        mimeWhitelist: ['image/*'],
        maxSizeBytes: 1024,
        customValidatorNames: ['magic-bytes']
      },
      encryption: { mode: 'aws:kms', isKmsKeySet: true },
      admin: { probeTimeoutMs: 2000, degradedAboveMs: 500, maxRules: 1000 }
    })
    expect(send).not.toHaveBeenCalled()
    await close()
  })

  it('never carries the access key, the secret, the session token or the KMS key id', async () => {
    const { service, close } = await harness({
      ...base,
      serverSideEncryption: 'aws:kms',
      kmsKeyId: KMS
    })
    const text = JSON.stringify(service.describeConfig())
    for (const marker of [ACCESS, SECRET, SESSION, KMS]) {
      expect(text).not.toContain(marker)
    }
    await close()
  })

  it('reports no restriction as null, distinct from an empty list or zero', async () => {
    const { service, close } = await harness()
    expect(service.describeConfig().validation).toEqual({
      isEnabled: false,
      mimeWhitelist: null,
      maxSizeBytes: null,
      customValidatorNames: []
    })
    expect(service.describeConfig().encryption).toEqual({ mode: null, isKmsKeySet: false })
    expect(service.describeConfig().cdnHost).toBeNull()
    await close()
  })

  it('answers without credentials, naming the state', async () => {
    const { service, close } = await harness({
      ...base,
      credentials: { accessKeyId: '', secretAccessKey: '' }
    })
    expect(service.describeConfig()).toMatchObject({
      isConfigured: false,
      credentials: { isAccessKeySet: false, isSecretSet: false, isSessionTokenSet: false }
    })
    await close()
  })

  it('keeps host and port only for an endpoint, and never a path', async () => {
    const { service, close } = await harness({
      ...base,
      endpoint: 'http://minio.internal:9000/some/path?x=1',
      publicBaseUrl: 'not a url'
    })
    const description = service.describeConfig()
    expect(description).toMatchObject({
      endpointHost: 'minio.internal:9000',
      isTls: false,
      provider: 'other',
      publicBaseHost: null
    })
    expect(JSON.stringify(description)).not.toContain('some/path')
    await close()
  })

  it('lets providerLabel name a self-hosted store', async () => {
    const { service, close } = await harness(
      { ...base, endpoint: 'http://minio.internal:9000' },
      { providerLabel: 'minio' }
    )
    expect(service.describeConfig().provider).toBe('minio')
    await close()
  })

  it('returns one frozen object each time', async () => {
    const { service, close } = await harness()
    const description = service.describeConfig()
    expect(service.describeConfig()).toBe(description)
    expect(Object.isFrozen(description)).toBe(true)
    expect(Object.isFrozen(description.credentials)).toBe(true)
    await close()
  })
})

describe('StorageAdminService.checkBucket', () => {
  it('answers up with a latency when the bucket answers', async () => {
    const { service, send, close } = await harness()
    const probe = await service.checkBucket()
    expect(probe).toMatchObject({ status: 'up' })
    expect(typeof (probe as { latencyMs: number }).latencyMs).toBe('number')
    expect(send.mock.calls[0]?.[0]).toBeInstanceOf(HeadBucketCommand)
    await close()
  })

  it('answers degraded above the threshold', async () => {
    const { service, close } = await harness(base, { degradedAboveMs: 1 }, () => {
      return new Promise((resolve) => {
        setTimeout(() => {
          resolve({})
        }, 25)
      })
    })
    expect(await service.checkBucket()).toMatchObject({ status: 'degraded' })
    await close()
  })

  it.each([
    ['NoSuchBucket', 404, 'not_found'],
    ['Forbidden', 403, 'access_denied'],
    ['PermanentRedirect', 301, 'region_mismatch'],
    ['InternalError', 500, 'error']
  ])('names %s (%i) as %s without a latency', async (name, status, reason) => {
    const { service, close } = await harness(base, {}, failure(name, status))
    const probe = await service.checkBucket()
    expect(probe).toEqual({ status: 'down', reason })
    expect(probe).not.toHaveProperty('latencyMs')
    await close()
  })

  it('names a provider that never answered as unreachable', async () => {
    const { service, close } = await harness(base, {}, () => {
      return Promise.reject(Object.assign(new Error('connect'), { code: 'ECONNREFUSED' }))
    })
    expect(await service.checkBucket()).toEqual({ status: 'down', reason: 'unreachable' })
    await close()
  })

  it('names a provider that timed out by itself as timeout', async () => {
    const { service, close } = await harness(base, {}, failure('TimeoutError', 0))
    expect(await service.checkBucket()).toEqual({ status: 'down', reason: 'timeout' })
    await close()
  })

  it('cuts a probe at probeTimeoutMs', async () => {
    const { service, close } = await harness(base, { probeTimeoutMs: 20 }, hanging)
    expect(await service.checkBucket()).toEqual({ status: 'down', reason: 'timeout' })
    await close()
  })

  it('answers not_configured without credentials and without a request', async () => {
    const { service, send, close } = await harness({
      ...base,
      credentials: { accessKeyId: '', secretAccessKey: '' }
    })
    expect(await service.checkBucket()).toEqual({ status: 'down', reason: 'not_configured' })
    expect(send).not.toHaveBeenCalled()
    await close()
  })

  it('names an error with no answer from the provider as unreachable', async () => {
    const { service, close } = await harness(base, {}, () => Promise.reject(new Error('boom')))
    expect(await service.checkBucket()).toEqual({ status: 'down', reason: 'unreachable' })
    await close()
  })

  it('runs one probe at a time: callers that arrive meanwhile share it', async () => {
    let release: (value: unknown) => void = () => undefined
    let first = true
    const { service, send, close } = await harness(base, {}, () => {
      if (!first) {
        return Promise.resolve({})
      }
      first = false
      return new Promise((resolve) => {
        release = resolve
      })
    })
    const firstCall = service.checkBucket()
    const second = service.checkBucket()
    const third = service.checkBucket()
    await sent(send)
    release({})
    const answers = await Promise.all([firstCall, second, third])
    expect(send).toHaveBeenCalledTimes(1)
    expect(answers[1]).toBe(answers[0])
    expect(answers[2]).toBe(answers[0])
    await service.checkBucket()
    expect(send).toHaveBeenCalledTimes(2)
    await close()
  })

  it('releases the shared probe when it fails, so the next call probes again', async () => {
    let calls = 0
    const { service, send, close } = await harness(base, {}, () => {
      calls += 1
      return calls === 1 ? Promise.reject(new Error('boom')) : Promise.resolve({})
    })
    expect(await service.checkBucket()).toMatchObject({ status: 'down' })
    expect(await service.checkBucket()).toMatchObject({ status: 'up' })
    expect(send).toHaveBeenCalledTimes(2)
    await close()
  })

  it('ends one caller that aborts and leaves the others their answer', async () => {
    let release: (value: unknown) => void = () => undefined
    const { service, send, close } = await harness(base, {}, () => {
      return new Promise((resolve) => {
        release = resolve
      })
    })
    const controller = new AbortController()
    const aborting = service.checkBucket({ abortSignal: controller.signal })
    const staying = service.checkBucket()
    await sent(send)
    controller.abort()
    expect(await codeOf(aborting)).toBe(STORAGE_ERROR_CODES.STORAGE_REQUEST_ABORTED)
    release({})
    expect(await staying).toMatchObject({ status: 'up' })
    await close()
  })

  it('names the call in the error of a signal that is already aborted', async () => {
    const { service, close } = await harness()
    const controller = new AbortController()
    controller.abort()
    expect(await operationOf(service.checkBucket({ abortSignal: controller.signal }))).toBe(
      'admin.checkBucket'
    )
    await close()
  })

  it('refuses a signal that is already aborted before any request, and a value that is no signal', async () => {
    const { service, send, close } = await harness()
    const controller = new AbortController()
    controller.abort()
    expect(await codeOf(service.checkBucket({ abortSignal: controller.signal }))).toBe(
      STORAGE_ERROR_CODES.STORAGE_REQUEST_ABORTED
    )
    expect(await codeOf(service.checkBucket({ abortSignal: {} as AbortSignal }))).toBe(
      STORAGE_ERROR_CODES.STORAGE_VALIDATION_FAILED
    )
    expect(send).not.toHaveBeenCalled()
    await close()
  })
})

describe('StorageAdminService.listLifecycleRules', () => {
  const rules = (...list: object[]): Send => {
    return () => Promise.resolve({ Rules: list })
  }

  it('reads the rules as rows, relative to keyPrefix', async () => {
    const { service, send, close } = await harness(
      base,
      {},
      rules(
        { ID: 'tmp', Status: 'Enabled', Filter: { Prefix: 'app/tmp/' }, Expiration: { Days: 7 } },
        { ID: 'other', Status: 'Disabled', Filter: { Prefix: 'else/' }, Expiration: { Days: 1 } }
      )
    )
    const description = await service.listLifecycleRules()
    expect(description.isSupported).toBe(true)
    expect(description.isComplete).toBe(true)
    expect(description.rules).toEqual([
      expect.objectContaining({
        id: 'tmp',
        prefix: 'tmp/',
        isEnabled: true,
        isOutsideKeyPrefix: false,
        actions: [{ kind: 'expire', days: 7, date: null }]
      }),
      expect.objectContaining({
        id: 'other',
        prefix: 'else/',
        isEnabled: false,
        isOutsideKeyPrefix: true
      })
    ])
    expect(send.mock.calls[0]?.[0]).toBeInstanceOf(GetBucketLifecycleConfigurationCommand)
    await close()
  })

  it('returns no rules for a bucket without a configuration', async () => {
    const { service, close } = await harness(base, {}, failure('NoSuchLifecycleConfiguration', 404))
    expect(await service.listLifecycleRules()).toEqual({
      isSupported: true,
      rules: [],
      isComplete: true
    })
    await close()
  })

  it('answers isSupported false for a provider without the API, instead of throwing', async () => {
    const { service, close } = await harness(base, {}, failure('NotImplemented', 501))
    expect(await service.listLifecycleRules()).toEqual({
      isSupported: false,
      rules: [],
      isComplete: true
    })
    await close()
  })

  it('cuts the list at maxRules and says it is not complete', async () => {
    const list = [1, 2, 3].map((n) => ({
      ID: `r${String(n)}`,
      Status: 'Enabled',
      Expiration: { Days: n }
    }))
    const { service, close } = await harness(base, { maxRules: 2 }, rules(...list))
    const description = await service.listLifecycleRules()
    expect(description.rules.map((rule) => rule.id)).toEqual(['r1', 'r2'])
    expect(description.isComplete).toBe(false)
    await close()
  })

  it('says a list of exactly maxRules rules is complete', async () => {
    const list = [1, 2].map((n) => ({
      ID: `r${String(n)}`,
      Status: 'Enabled',
      Expiration: { Days: n }
    }))
    const { service, close } = await harness(base, { maxRules: 2 }, rules(...list))
    const description = await service.listLifecycleRules()
    expect(description.rules).toHaveLength(2)
    expect(description.isComplete).toBe(true)
    await close()
  })

  it('refuses a signal that is already aborted before any request, naming the call', async () => {
    const { service, send, close } = await harness()
    const controller = new AbortController()
    controller.abort()
    expect(await operationOf(service.listLifecycleRules({ abortSignal: controller.signal }))).toBe(
      'admin.listLifecycleRules'
    )
    expect(send).not.toHaveBeenCalled()
    await close()
  })

  it('keeps the library codes for the failures it does not name', async () => {
    const unconfigured = await harness({
      ...base,
      credentials: { accessKeyId: '', secretAccessKey: '' }
    })
    expect(await codeOf(unconfigured.service.listLifecycleRules())).toBe(
      STORAGE_ERROR_CODES.STORAGE_NOT_CONFIGURED
    )
    await unconfigured.close()
    const broken = await harness(base, {}, failure('InternalError', 500))
    expect(await codeOf(broken.service.listLifecycleRules())).toBe(
      STORAGE_ERROR_CODES.STORAGE_PROVIDER_ERROR
    )
    await broken.close()
  })

  it('ends a wait that is aborted, and refuses a signal that is already aborted', async () => {
    const waiting = await harness(base, {}, hanging)
    const controller = new AbortController()
    const call = waiting.service.listLifecycleRules({ abortSignal: controller.signal })
    controller.abort()
    expect(await codeOf(call)).toBe(STORAGE_ERROR_CODES.STORAGE_REQUEST_ABORTED)
    expect(
      await codeOf(waiting.service.listLifecycleRules({ abortSignal: controller.signal }))
    ).toBe(STORAGE_ERROR_CODES.STORAGE_REQUEST_ABORTED)
    await waiting.close()
  })
})
