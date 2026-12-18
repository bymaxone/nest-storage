/**
 * @fileoverview Each read and write of the upload session service runs the root-prototype guard itself, as its
 * first step. The observing wrapper is replaced with one that leaves each method as written, so what
 * refuses here is the method's own check.
 * @layer uploads
 */
import { Test, type TestingModule } from '@nestjs/testing'
import { BymaxStorageModule } from '../server/bymax-storage.module'
import { isRootRefusal } from '../server/utils/prototype-guard'
import { UploadSessionService } from './upload-session.service'
import { BymaxStorageUploadsModule } from './uploads.module'

jest.mock('../server/observability/storage-observer', () => ({
  ...jest.requireActual<object>('../server/observability/storage-observer'),
  Observed: () => (): void => undefined
}))

/** An argument no entry can accept: without the guard first, each fails on its own validation. */
const BAD = undefined as never

describe('every upload read runs the guard itself', () => {
  let moduleRef: TestingModule | undefined

  afterEach(async () => {
    Reflect.deleteProperty(Object.prototype, 'plantedByTest')
    await moduleRef?.close()
    moduleRef = undefined
  })

  async function setup(): Promise<UploadSessionService> {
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
        }),
        BymaxStorageUploadsModule.forRoot({})
      ]
    }).compile()
    await moduleRef.init()
    return moduleRef.get(UploadSessionService)
  }

  const ENTRIES: [string, (service: UploadSessionService) => Promise<unknown>][] = [
    ['getDownloadUrl', (service) => service.getDownloadUrl(BAD)],
    ['listParts', (service) => service.listParts(BAD)],
    ['measureUsage', (service) => service.measureUsage(BAD)],
    ['begin', (service) => service.begin(BAD)],
    ['signParts', (service) => service.signParts(BAD)],
    ['complete', (service) => service.complete(BAD)],
    ['confirm', (service) => service.confirm(BAD)],
    ['abort', (service) => service.abort(BAD)],
    ['remove', (service) => service.remove(BAD)]
  ]

  async function outcome(call: () => Promise<unknown>): Promise<unknown> {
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
    const service = await setup()
    Reflect.set(Object.prototype, 'plantedByTest', 1)
    const result = await outcome(() => call(service))
    expect(isRootRefusal(result)).toBe(true)
  })

  /*
   * The control: the same unusable argument, no plant, is the method's own failure and not a refusal.
   */
  it.each(ENTRIES)(
    '%s answers with its own error when the runtime is clean',
    async (_name, call) => {
      const service = await setup()
      const result = await outcome(() => call(service))
      expect(isRootRefusal(result)).toBe(false)
    }
  )
})
