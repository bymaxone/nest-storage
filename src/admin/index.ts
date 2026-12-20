/**
 * @fileoverview The `@bymax-one/nest-storage/admin` subpath: a read-only description of the storage
 * configuration, the bucket and its lifecycle rules, for an operator surface.
 * @layer admin
 */
export { BymaxStorageAdminModule } from './admin.module'
export { StorageAdminService } from './storage-admin.service'
export { BYMAX_STORAGE_ADMIN_OPTIONS } from './admin.constants'
export type {
  BymaxStorageAdminFactoryOptions,
  BymaxStorageAdminModuleAsyncOptions,
  BymaxStorageAdminModuleOptions,
  BymaxStorageAdminOptionsFactory,
  ResolvedAdminOptions
} from './interfaces/admin-options.interface'
export type {
  AdminReadOptions,
  BucketProbe,
  BucketProbeFailure,
  LifecycleAction,
  LifecycleDescription,
  LifecycleRuleSummary,
  StorageConfigDescription,
  StorageProviderName
} from './interfaces/admin-description.interface'
