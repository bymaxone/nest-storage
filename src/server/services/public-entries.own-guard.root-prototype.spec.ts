/**
 * @fileoverview An observed method of a service runs the root-prototype guard itself, as its first step,
 * and does not lean on the observing wrapper that checks before it. The wrapper is replaced with one
 * that leaves each method as written, so what refuses here is the method's own check.
 * @layer server/services
 */
import { Test, type TestingModule } from '@nestjs/testing'
import { BymaxStorageModule } from '../bymax-storage.module'
import { isRootRefusal } from '../utils/prototype-guard'
import { BucketLifecycleService } from './bucket-lifecycle.service'
import { SignedUrlService } from './signed-url.service'
import { StorageService } from './storage.service'

jest.mock('../observability/storage-observer', () => ({
  ...jest.requireActual<object>('../observability/storage-observer'),
  Observed: () => (): void => undefined
}))

/** An argument no entry can accept: without the guard first, each fails on its own validation. */
const BAD = undefined as never

describe('every observed method runs the guard itself', () => {
  let moduleRef: TestingModule | undefined

  afterEach(async () => {
    Reflect.deleteProperty(Object.prototype, 'plantedByTest')
    await moduleRef?.close()
    moduleRef = undefined
  })

  async function setup(): Promise<{
    storage: StorageService
    signed: SignedUrlService
    lifecycle: BucketLifecycleService
  }> {
    // Nothing listens on this endpoint: a method that got past its guard cannot reach a provider.
    moduleRef = await Test.createTestingModule({
      imports: [
        BymaxStorageModule.forRoot({
          endpoint: 'http://127.0.0.1:1',
          region: 'us-east-1',
          bucket: 'b',
          forcePathStyle: true,
          credentials: { accessKeyId: 'k', secretAccessKey: 's' },
          requestChecksumCalculation: 'WHEN_REQUIRED',
          responseChecksumValidation: 'WHEN_REQUIRED',
          maxAttempts: 1
        })
      ]
    }).compile()
    await moduleRef.init()
    return {
      storage: moduleRef.get(StorageService),
      signed: moduleRef.get(SignedUrlService),
      lifecycle: moduleRef.get(BucketLifecycleService)
    }
  }

  type Services = Awaited<ReturnType<typeof setup>>
  const ENTRIES: [string, (s: Services) => unknown][] = [
    ['upload', (s) => s.storage.upload(BAD)],
    ['head', (s) => s.storage.head(BAD)],
    ['download', (s) => s.storage.download(BAD)],
    ['delete', (s) => s.storage.delete(BAD)],
    ['checkBucket', (s) => s.storage.checkBucket({ bucket: 1 } as never)],
    ['list', (s) => s.storage.list(BAD)],
    ['copy', (s) => s.storage.copy(BAD)],
    ['deleteMany', (s) => s.storage.deleteMany(BAD)],
    ['getDownloadUrl', (s) => s.signed.getDownloadUrl(BAD)],
    ['getUploadUrl', (s) => s.signed.getUploadUrl(BAD)],
    ['getMultipartUploadUrls', (s) => s.signed.getMultipartUploadUrls(BAD)],
    ['lifecycle get', (s) => s.lifecycle.get({ bucket: 1 } as never)],
    ['lifecycle upsert', (s) => s.lifecycle.upsert(BAD)],
    ['lifecycle remove', (s) => s.lifecycle.remove(BAD)]
  ]

  async function outcome(call: () => unknown): Promise<unknown> {
    try {
      return await call()
    } catch (error) {
      return error
    }
  }

  /*
   * The argument is unusable, so a method that reads it first fails with its own error.
   */
  it.each(ENTRIES)('%s refuses on its own before it reads its argument', async (_name, call) => {
    const services = await setup()
    Reflect.set(Object.prototype, 'plantedByTest', 1)
    const result = await outcome(() => call(services))
    expect(isRootRefusal(result)).toBe(true)
  })

  /*
   * The control: the same unusable argument, no plant, is the method's own failure and not a refusal.
   */
  it.each(ENTRIES)(
    '%s answers with its own error when the runtime is clean',
    async (_name, call) => {
      const services = await setup()
      const result = await outcome(() => call(services))
      expect(isRootRefusal(result)).toBe(false)
    }
  )
})
