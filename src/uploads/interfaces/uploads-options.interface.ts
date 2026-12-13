/**
 * @fileoverview Options of the uploads module, as given and as resolved.
 * @layer uploads/interfaces
 */
import type { ModuleMetadata, Type } from '@nestjs/common'

/** Options of `BymaxStorageUploadsModule.forRoot`. Every one has a default. */
export interface BymaxStorageUploadsModuleOptions {
  /** Registers the module globally. Default `false`. */
  isGlobal?: boolean
  /**
   * Longest lifetime a download URL may be asked for, in seconds: from 1 to the storage module's
   * `signedUrls.maxTtlSeconds`. Default 300, or that ceiling when it is lower.
   */
  maxDownloadTtlSeconds?: number
  /** Lifetime of a download URL when the call names none. Default 60, or the longest when lower. */
  defaultDownloadTtlSeconds?: number
  /** List pages one `measureUsage` call reads at most: 1 to 100. Default 10. */
  maxUsagePages?: number
  /**
   * Deadline of one call to `getDownloadUrl`, `listParts` or `measureUsage`, in milliseconds; `0` sets none. Default
   * the storage module's `requestTimeoutMs`.
   */
  timeoutMs?: number
}

/** The options a factory of `forRootAsync` returns: `isGlobal` belongs on the descriptor. */
export type BymaxStorageUploadsFactoryOptions = Omit<BymaxStorageUploadsModuleOptions, 'isGlobal'>

/** Factory contract for `useExisting` and `useClass`. */
export interface BymaxStorageUploadsOptionsFactory {
  createStorageUploadsOptions():
    BymaxStorageUploadsFactoryOptions | Promise<BymaxStorageUploadsFactoryOptions>
}

/** Descriptor of `BymaxStorageUploadsModule.forRootAsync`. */
export interface BymaxStorageUploadsModuleAsyncOptions extends Pick<ModuleMetadata, 'imports'> {
  isGlobal?: boolean
  useFactory?: (
    ...args: unknown[]
  ) => BymaxStorageUploadsFactoryOptions | Promise<BymaxStorageUploadsFactoryOptions>
  inject?: readonly (string | symbol | Type<unknown>)[]
  useExisting?: Type<BymaxStorageUploadsOptionsFactory>
  useClass?: Type<BymaxStorageUploadsOptionsFactory>
}

/** The options with every default applied, each within its bound. */
export interface ResolvedUploadsOptions {
  maxDownloadTtlSeconds: number
  defaultDownloadTtlSeconds: number
  maxUsagePages: number
  timeoutMs: number
}
