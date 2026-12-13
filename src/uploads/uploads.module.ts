/**
 * @fileoverview Registers `UploadSessionService` beside `BymaxStorageModule`, whose client, key
 * resolver and validation options it uses.
 * @layer uploads
 */
import { type DynamicModule, Module, type Provider } from '@nestjs/common'
import { BYMAX_STORAGE_OPTIONS } from '../server/bymax-storage.constants'
import type { ResolvedBymaxStorageOptions } from '../server/config/resolved-options'
import { BuiltinError, toSymbol } from '../server/utils/prototype-guard'
import { verdictOf } from '../server/utils/settle-or-cut'
import type {
  BymaxStorageUploadsModuleAsyncOptions,
  BymaxStorageUploadsModuleOptions,
  BymaxStorageUploadsOptionsFactory
} from './interfaces/uploads-options.interface'
import {
  type GivenUploadsOptions,
  invalidUploadsConfig,
  readUploadsOptions,
  resolveUploadsOptions
} from './resolve-uploads-options'
import { UploadSessionService } from './upload-session.service'
import { BYMAX_STORAGE_UPLOADS_OPTIONS } from './uploads.constants'

/** The options as read, before the storage module's options are known. */
const GIVEN = toSymbol('BYMAX_STORAGE_UPLOADS_GIVEN')

/** Reads what a factory produces; a factory that fails is refused with the library's own code. */
async function readProduced(produce: () => unknown): Promise<GivenUploadsOptions> {
  let raw: unknown
  try {
    raw = await verdictOf(produce())
  } catch (error) {
    throw invalidUploadsConfig('the options could not be read', error)
  }
  const given = readUploadsOptions(raw)
  if (given.isGlobal !== undefined) {
    throw invalidUploadsConfig('isGlobal belongs on the forRootAsync descriptor')
  }
  return given
}

/** The providers that turn the options as read into the service. */
function sharedProviders(): Provider[] {
  return [
    {
      provide: BYMAX_STORAGE_UPLOADS_OPTIONS,
      useFactory: (given: GivenUploadsOptions, core: ResolvedBymaxStorageOptions) =>
        resolveUploadsOptions(given, core),
      inject: [GIVEN, BYMAX_STORAGE_OPTIONS]
    },
    UploadSessionService
  ]
}

/** The dynamic module both configuration paths return. */
function wired(providers: Provider[], isGlobal: boolean | undefined): DynamicModule {
  return {
    module: BymaxStorageUploadsModule,
    ...(isGlobal === true && { global: true }),
    providers: [...providers, ...sharedProviders()],
    exports: [UploadSessionService, BYMAX_STORAGE_UPLOADS_OPTIONS]
  }
}

/** The providers that read the options from the async descriptor. */
function asyncProviders(asyncOptions: BymaxStorageUploadsModuleAsyncOptions): Provider[] {
  const { useFactory, useClass, useExisting } = asyncOptions
  if (useFactory) {
    return [
      {
        provide: GIVEN,
        useFactory: (...args: unknown[]) => readProduced(() => useFactory(...args)),
        inject: [...(asyncOptions.inject ?? [])]
      }
    ]
  }
  const factoryToken = useClass ?? useExisting
  if (!factoryToken) {
    throw new BuiltinError(
      'BymaxStorageUploadsModule.forRootAsync requires useFactory, useClass, or useExisting'
    )
  }
  const given: Provider = {
    provide: GIVEN,
    useFactory: (factory: BymaxStorageUploadsOptionsFactory) =>
      readProduced(() => factory.createStorageUploadsOptions()),
    inject: [factoryToken]
  }
  return useClass ? [given, { provide: useClass, useClass }] : [given]
}

/**
 * The `/uploads` module. Import it where `BymaxStorageModule` is also registered. It adds no
 * controller and no guard.
 */
@Module({})
export class BymaxStorageUploadsModule {
  /**
   * Synchronous configuration.
   *
   * @param options - Every option has a default.
   * @returns The configured module.
   * @throws StorageException `STORAGE_INVALID_CONFIG`; a value checked against the storage module's
   * options fails at boot.
   *
   * @example
   *   imports: [BymaxStorageModule.forRoot(storage), BymaxStorageUploadsModule.forRoot()]
   */
  static forRoot(options: BymaxStorageUploadsModuleOptions = {}): DynamicModule {
    const given = readUploadsOptions(options)
    return wired([{ provide: GIVEN, useValue: given }], given.isGlobal)
  }

  /**
   * Configuration from injected dependencies.
   *
   * @param asyncOptions - `useFactory` (with `inject`), `useClass` or `useExisting`; `isGlobal` goes
   * here.
   * @returns The configured module.
   * @throws Error when none of the three is given.
   *
   * @example
   *   BymaxStorageUploadsModule.forRootAsync({
   *     inject: [ConfigService],
   *     useFactory: (config: ConfigService) => ({
   *       maxDownloadTtlSeconds: Number(config.getOrThrow('DOWNLOAD_TTL_SECONDS'))
   *     })
   *   })
   */
  static forRootAsync(asyncOptions: BymaxStorageUploadsModuleAsyncOptions): DynamicModule {
    return {
      ...wired(asyncProviders(asyncOptions), asyncOptions.isGlobal),
      imports: asyncOptions.imports ?? []
    }
  }
}
