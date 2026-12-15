/**
 * @fileoverview Options of the uploads module, as given and as resolved.
 * @layer uploads/interfaces
 */
import type { ModuleMetadata, Type } from '@nestjs/common'
import type { IUploadQuotaPolicy } from './upload-write.interface'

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
   * Deadline of one call of the service, and of one write to the audit sink, in milliseconds. Default
   * the storage module's `requestTimeoutMs`. `0` sets none: a call then lasts as long as the provider
   * and the sink take, which is the host's choice to make.
   */
  timeoutMs?: number
  /**
   * Lifetime of an upload URL, in seconds: from 1 to the storage module's `signedUrls.maxTtlSeconds`.
   * Default 900, or that ceiling when it is lower.
   */
  uploadTtlSeconds?: number
  /** Part URLs one call signs at most: 1 to 1000. Default 100. */
  maxPartsPerRequest?: number
  /** The quota rule of the host; none when absent. */
  quota?: IUploadQuotaPolicy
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
  uploadTtlSeconds: number
  maxPartsPerRequest: number
  quota: IUploadQuotaPolicy | undefined
}
