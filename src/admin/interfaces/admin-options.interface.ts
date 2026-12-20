/**
 * @fileoverview Options of the admin module, as given and as resolved.
 * @layer admin/interfaces
 */
import type { ModuleMetadata, Type } from '@nestjs/common'
import type { StorageProviderName } from './admin-description.interface'

/** Options of `BymaxStorageAdminModule.forRoot`. Every one has a default. */
export interface BymaxStorageAdminModuleOptions {
  /** Registers the module globally. Default `false`. */
  isGlobal?: boolean
  /** How long `checkBucket` waits, in milliseconds: a whole number from 1 to 2147483647. Default 2000. */
  probeTimeoutMs?: number
  /** Round trip above which the bucket is reported `degraded`, in milliseconds: a whole number from 1 to 2147483647. Default 500. */
  degradedAboveMs?: number
  /** Most lifecycle rules returned: 1 to 1000, the provider's own maximum. Default 1000. */
  maxRules?: number
  /** Names the provider when the endpoint host cannot (a self-hosted store). Wins over the host table. */
  providerLabel?: StorageProviderName
}

/** The options a factory of `forRootAsync` returns: `isGlobal` belongs on the descriptor. */
export type BymaxStorageAdminFactoryOptions = Omit<BymaxStorageAdminModuleOptions, 'isGlobal'>

/** Factory contract for `useExisting` and `useClass`. */
export interface BymaxStorageAdminOptionsFactory {
  createStorageAdminOptions():
    BymaxStorageAdminFactoryOptions | Promise<BymaxStorageAdminFactoryOptions>
}

/** Descriptor of `BymaxStorageAdminModule.forRootAsync`. */
export interface BymaxStorageAdminModuleAsyncOptions extends Pick<ModuleMetadata, 'imports'> {
  isGlobal?: boolean
  useFactory?: (
    ...args: unknown[]
  ) => BymaxStorageAdminFactoryOptions | Promise<BymaxStorageAdminFactoryOptions>
  inject?: readonly (string | symbol | Type<unknown>)[]
  useExisting?: Type<BymaxStorageAdminOptionsFactory>
  useClass?: Type<BymaxStorageAdminOptionsFactory>
}

/** The options with every default applied, each within its bound. */
export interface ResolvedAdminOptions {
  readonly probeTimeoutMs: number
  readonly degradedAboveMs: number
  readonly maxRules: number
  readonly providerLabel: StorageProviderName | undefined
}
