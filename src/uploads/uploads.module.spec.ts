/**
 * @fileoverview The uploads module: its options and what it registers beside the storage module.
 * @layer uploads
 */
import { type DynamicModule, Module } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { BymaxStorageModule } from '../server/bymax-storage.module'
import { S3ClientProvider } from '../server/providers/s3-client.provider'
import { STORAGE_ERROR_CODES } from '../shared/constants/error-codes.constants'
import type {
  BymaxStorageUploadsModuleOptions,
  BymaxStorageUploadsOptionsFactory,
  ResolvedUploadsOptions
} from './interfaces/uploads-options.interface'
import { UploadSessionService } from './upload-session.service'
import { BYMAX_STORAGE_UPLOADS_OPTIONS } from './uploads.constants'
import { BymaxStorageUploadsModule } from './uploads.module'

// Built inside the test that needs it: a configuration refused while this file loads
// fails the whole suite without naming a test.
const core = (): DynamicModule =>
  BymaxStorageModule.forRoot({
    endpoint: 'https://s3.example.com',
    region: 'us-east-1',
    bucket: 'bucket',
    credentials: { accessKeyId: 'AK', secretAccessKey: 'SK' },
    signedUrls: { maxTtlSeconds: 60 },
    requestTimeoutMs: 1234
  })

async function resolved(
  uploads: ReturnType<typeof BymaxStorageUploadsModule.forRoot>
): Promise<ResolvedUploadsOptions> {
  const moduleRef = await Test.createTestingModule({ imports: [core(), uploads] }).compile()
  const options = moduleRef.get<ResolvedUploadsOptions>(BYMAX_STORAGE_UPLOADS_OPTIONS)
  await moduleRef.close()
  return options
}

const boot = async (options: unknown): Promise<ResolvedUploadsOptions> =>
  resolved(BymaxStorageUploadsModule.forRoot(options as BymaxStorageUploadsModuleOptions))

describe('BymaxStorageUploadsModule', () => {
  it('registers the service on the client of the storage module', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [core(), BymaxStorageUploadsModule.forRoot()]
    }).compile()
    await moduleRef.init()
    const service = moduleRef.get(UploadSessionService)
    expect(service.describeConfig().isConfigured).toBe(true)
    expect(moduleRef.get(S3ClientProvider, { strict: false }).isConfigured()).toBe(true)
    await moduleRef.close()
  })

  it('leaves the service unresolved without it', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [core()] }).compile()
    expect(() => moduleRef.get(UploadSessionService)).toThrow()
    await moduleRef.close()
  })

  it('lowers its defaults to the ceiling of the storage module', async () => {
    expect(await boot(undefined)).toEqual({
      maxDownloadTtlSeconds: 60,
      defaultDownloadTtlSeconds: 60,
      maxUsagePages: 10,
      timeoutMs: 1234,
      uploadTtlSeconds: 60,
      maxPartsPerRequest: 100,
      quota: undefined
    })
    expect(await boot({ maxDownloadTtlSeconds: 30 })).toMatchObject({
      maxDownloadTtlSeconds: 30,
      defaultDownloadTtlSeconds: 30
    })
  })

  it('takes each option given', async () => {
    const options = {
      maxDownloadTtlSeconds: 1,
      defaultDownloadTtlSeconds: 1,
      maxUsagePages: 100,
      timeoutMs: 0,
      uploadTtlSeconds: 1,
      maxPartsPerRequest: 1000,
      quota: { check: () => ({ allowed: true }) }
    }
    expect(await boot(options)).toEqual(options)
  })

  it('refuses a quota rule that cannot be read', async () => {
    const quota = {
      get check(): never {
        throw new Error('unreadable')
      }
    }
    await expect(boot({ quota })).rejects.toMatchObject({
      code: STORAGE_ERROR_CODES.STORAGE_INVALID_CONFIG
    })
  })

  it.each([
    [{ maxDownloadTtlSeconds: 61 }, 'maxDownloadTtlSeconds'],
    [{ maxDownloadTtlSeconds: 0 }, 'maxDownloadTtlSeconds'],
    [{ maxDownloadTtlSeconds: 1.5 }, 'maxDownloadTtlSeconds'],
    [{ maxDownloadTtlSeconds: null }, 'maxDownloadTtlSeconds'],
    [{ maxDownloadTtlSeconds: 10, defaultDownloadTtlSeconds: 11 }, 'defaultDownloadTtlSeconds'],
    [{ defaultDownloadTtlSeconds: 0 }, 'defaultDownloadTtlSeconds'],
    [{ maxUsagePages: 0 }, 'maxUsagePages'],
    [{ maxUsagePages: 101 }, 'maxUsagePages'],
    [{ maxUsagePages: '5' }, 'maxUsagePages'],
    [{ timeoutMs: -1 }, 'timeoutMs'],
    [{ uploadTtlSeconds: 0 }, 'uploadTtlSeconds'],
    [{ uploadTtlSeconds: 61 }, 'uploadTtlSeconds'],
    [{ uploadTtlSeconds: null }, 'uploadTtlSeconds'],
    [{ maxPartsPerRequest: 0 }, 'maxPartsPerRequest'],
    [{ maxPartsPerRequest: 1001 }, 'maxPartsPerRequest'],
    [{ maxPartsPerRequest: 1.5 }, 'maxPartsPerRequest'],
    [{ quota: null }, 'quota'],
    [{ quota: {} }, 'quota'],
    [{ quota: { check: 'yes' } }, 'quota'],
    [{ timeoutMs: Number.NaN }, 'timeoutMs'],
    [{ timeoutMs: 2_147_483_648 }, 'timeoutMs']
  ])('refuses %j at boot', async (options, name) => {
    await expect(boot(options)).rejects.toMatchObject({
      code: STORAGE_ERROR_CODES.STORAGE_INVALID_CONFIG,
      response: { error: { details: { reason: expect.stringContaining(name) as string } } }
    })
  })

  it.each([
    [null, 'the uploads options must be an object'],
    ['x', 'the uploads options must be an object'],
    [{ isGlobal: 'yes' }, 'isGlobal must be a boolean']
  ])('refuses %j at once', (options, reason) => {
    expect(() => {
      Reflect.apply(BymaxStorageUploadsModule.forRoot, BymaxStorageUploadsModule, [options])
    }).toThrow(
      expect.objectContaining({
        code: STORAGE_ERROR_CODES.STORAGE_INVALID_CONFIG,
        response: expect.objectContaining({
          error: expect.objectContaining({ details: { reason } }) as unknown
        }) as unknown
      }) as Error
    )
  })

  it('exports the service to the module that imports it', async () => {
    class Consumer {
      constructor(readonly uploads: UploadSessionService) {}
    }
    const moduleRef = await Test.createTestingModule({
      imports: [core(), BymaxStorageUploadsModule.forRoot()],
      providers: [
        {
          provide: Consumer,
          useFactory: (uploads: UploadSessionService) => new Consumer(uploads),
          inject: [UploadSessionService]
        }
      ]
    }).compile()
    expect(moduleRef.get(Consumer).uploads).toBeInstanceOf(UploadSessionService)
    await moduleRef.close()
  })

  it('names its tokens', () => {
    const [given] = BymaxStorageUploadsModule.forRoot().providers ?? []
    expect((given as { provide: symbol }).provide.description).toBe('BYMAX_STORAGE_UPLOADS_GIVEN')
    expect(BYMAX_STORAGE_UPLOADS_OPTIONS.description).toBe('BYMAX_STORAGE_UPLOADS_OPTIONS')
  })

  it('refuses options that throw on read, without their text', async () => {
    const options = {
      get maxUsagePages(): number {
        throw new Error('host text')
      }
    }
    await expect(boot(options)).rejects.toMatchObject({
      code: STORAGE_ERROR_CODES.STORAGE_INVALID_CONFIG,
      response: { error: { details: { reason: 'the options could not be read' } } }
    })
  })

  it('refuses a quota rule that throws when its check is read, without its text', async () => {
    const quota = {
      get check(): never {
        throw new Error('host text')
      }
    }
    const refusal: unknown = await boot({ quota }).catch((error: unknown) => error)
    expect(refusal).toMatchObject({
      code: STORAGE_ERROR_CODES.STORAGE_INVALID_CONFIG,
      response: { error: { details: { reason: 'quota could not be read' } } }
    })
    expect(JSON.stringify((refusal as { getResponse(): unknown }).getResponse())).not.toContain(
      'host text'
    )
  })

  it.each([
    [undefined, undefined],
    [false, undefined],
    [true, true]
  ])('is global only when asked (isGlobal %s)', (isGlobal, global) => {
    const options = isGlobal === undefined ? {} : { isGlobal }
    expect(BymaxStorageUploadsModule.forRoot(options).global).toBe(global)
    expect(
      BymaxStorageUploadsModule.forRootAsync({ ...options, useFactory: () => ({}) }).global
    ).toBe(global)
  })

  it('resolves options from a factory with its injections', async () => {
    @Module({ providers: [{ provide: 'PAGES', useValue: 7 }], exports: ['PAGES'] })
    class ConfigModule {}
    const options = await resolved(
      BymaxStorageUploadsModule.forRootAsync({
        imports: [ConfigModule],
        inject: ['PAGES'],
        useFactory: (pages: unknown) => Promise.resolve({ maxUsagePages: pages as number })
      })
    )
    expect(options.maxUsagePages).toBe(7)
  })

  class Factory implements BymaxStorageUploadsOptionsFactory {
    private readonly pages = 9
    createStorageUploadsOptions(): { maxUsagePages: number } {
      return { maxUsagePages: this.pages }
    }
  }

  it('resolves options from a class', async () => {
    const options = await resolved(BymaxStorageUploadsModule.forRootAsync({ useClass: Factory }))
    expect(options.maxUsagePages).toBe(9)
  })

  it('resolves options from an existing provider', async () => {
    @Module({ providers: [Factory], exports: [Factory] })
    class FactoryModule {}
    const options = await resolved(
      BymaxStorageUploadsModule.forRootAsync({ imports: [FactoryModule], useExisting: Factory })
    )
    expect(options.maxUsagePages).toBe(9)
  })

  it('refuses a factory that fails, and isGlobal returned by one', async () => {
    await expect(
      resolved(
        BymaxStorageUploadsModule.forRootAsync({
          useFactory: () => Promise.reject(new Error('host text'))
        })
      )
    ).rejects.toMatchObject({
      code: STORAGE_ERROR_CODES.STORAGE_INVALID_CONFIG,
      response: { error: { details: { reason: 'the options could not be read' } } }
    })
    await expect(
      resolved(
        BymaxStorageUploadsModule.forRootAsync({
          useFactory: () => ({ isGlobal: true }) as never
        })
      )
    ).rejects.toMatchObject({
      response: { error: { details: { reason: expect.stringContaining('isGlobal') as string } } }
    })
  })

  it('refuses an async descriptor without a source', () => {
    expect(() => BymaxStorageUploadsModule.forRootAsync({})).toThrow(
      'BymaxStorageUploadsModule.forRootAsync requires useFactory, useClass, or useExisting'
    )
  })
})
