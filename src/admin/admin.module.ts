/**
 * @fileoverview Registers `StorageAdminService` beside `BymaxStorageModule`, whose services and
 * options it reads.
 * @layer admin
 */
import { type DynamicModule, Module, type Provider } from '@nestjs/common'
import { BuiltinError, toSymbol } from '../server/utils/prototype-guard'
import { verdictOf } from '../server/utils/settle-or-cut'
import { BYMAX_STORAGE_ADMIN_OPTIONS } from './admin.constants'
import type {
  BymaxStorageAdminModuleAsyncOptions,
  BymaxStorageAdminModuleOptions,
  BymaxStorageAdminOptionsFactory
} from './interfaces/admin-options.interface'
import {
  type GivenAdminOptions,
  invalidAdminConfig,
  readAdminOptions,
  resolveAdminOptions
} from './resolve-admin-options'
import { StorageAdminService } from './storage-admin.service'

/** The options as read, before they are resolved. */
const GIVEN = toSymbol('BYMAX_STORAGE_ADMIN_GIVEN')

/** Reads what a factory produces; a factory that fails is refused with the library's own code. */
async function readProduced(produce: () => unknown): Promise<GivenAdminOptions> {
  let raw: unknown
  try {
    raw = await verdictOf(produce())
  } catch (error) {
    throw invalidAdminConfig('the options could not be read', error)
  }
  const given = readAdminOptions(raw)
  if (given.isGlobal !== undefined) {
    throw invalidAdminConfig('isGlobal belongs on the forRootAsync descriptor')
  }
  return given
}

/** The providers that turn the options as read into the service. */
function sharedProviders(): Provider[] {
  return [
    {
      provide: BYMAX_STORAGE_ADMIN_OPTIONS,
      useFactory: (given: GivenAdminOptions) => resolveAdminOptions(given),
      inject: [GIVEN]
    },
    StorageAdminService
  ]
}

/** The dynamic module both configuration paths return. */
function wired(providers: Provider[], isGlobal: boolean | undefined): DynamicModule {
  return {
    module: BymaxStorageAdminModule,
    ...(isGlobal === true && { global: true }),
    providers: [...providers, ...sharedProviders()],
    exports: [StorageAdminService, BYMAX_STORAGE_ADMIN_OPTIONS]
  }
}

/** The providers that read the options from the async descriptor. */
function asyncProviders(asyncOptions: BymaxStorageAdminModuleAsyncOptions): Provider[] {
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
      'BymaxStorageAdminModule.forRootAsync requires useFactory, useClass, or useExisting'
    )
  }
  const given: Provider = {
    provide: GIVEN,
    useFactory: (factory: BymaxStorageAdminOptionsFactory) =>
      readProduced(() => factory.createStorageAdminOptions()),
    inject: [factoryToken]
  }
  return useClass ? [given, { provide: useClass, useClass }] : [given]
}

/**
 * The `/admin` module. Import it where `BymaxStorageModule` is also registered. It adds no controller
 * and no guard: what it describes is infrastructure, so mount it behind the operator guard of the
 * host application.
 */
@Module({})
export class BymaxStorageAdminModule {
  /**
   * Synchronous configuration.
   *
   * @param options - Every option has a default.
   * @returns The configured module.
   * @throws StorageException `STORAGE_INVALID_CONFIG` for a value outside its bound.
   *
   * @example
   *   imports: [BymaxStorageModule.forRoot(storage), BymaxStorageAdminModule.forRoot()]
   */
  static forRoot(options: BymaxStorageAdminModuleOptions = {}): DynamicModule {
    const given = readAdminOptions(options)
    resolveAdminOptions(given)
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
   *   BymaxStorageAdminModule.forRootAsync({
   *     inject: [ConfigService],
   *     useFactory: (config: ConfigService) => ({ providerLabel: config.get('STORAGE_PROVIDER') })
   *   })
   */
  static forRootAsync(asyncOptions: BymaxStorageAdminModuleAsyncOptions): DynamicModule {
    return {
      ...wired(asyncProviders(asyncOptions), asyncOptions.isGlobal),
      imports: asyncOptions.imports ?? []
    }
  }
}
