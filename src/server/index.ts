/**
 * @fileoverview Public barrel for the server entry (`.` subpath). Exposes only
 * the module, the DI tokens, the public types, and `StorageException` — internal
 * services and providers are intentionally not re-exported.
 * @layer server/barrel
 */

// Module
export { BymaxStorageModule } from './bymax-storage.module'
export {
  BYMAX_STORAGE_CAPABILITIES,
  StorageCapabilitiesContributor
} from './bymax-storage.capabilities'
export type {
  StorageCapabilityContribution,
  StorageCapabilityContributor,
  StorageCapabilityEntry
} from './bymax-storage.capabilities'

// Services
export { StorageService } from './services/storage.service'
export { SignedUrlService } from './services/signed-url.service'
export { BucketLifecycleService } from './services/bucket-lifecycle.service'

// Observability: the counts the optional `observability` subpath publishes, and the closed sets they are keyed by
export { StorageMetricsTally } from './observability/storage-metrics-tally'
export {
  STORAGE_OPERATIONS,
  STORAGE_OUTCOMES,
  SCAN_VERDICTS
} from './observability/storage-operations'
export type {
  StorageOperation,
  StorageOutcome,
  ScanVerdict
} from './observability/storage-operations'

// No-op helpers (default implementations for validation and scanning)
export { NoOpUploadValidator } from './providers/no-op-validator'
export { NoOpFileScanner } from './providers/no-op-scanner'

// Provider Recipes — pre-tuned configs for each supported S3-compatible provider
export { providerRecipes } from './config/provider-recipes'

// DI Tokens
export {
  BYMAX_STORAGE_OPTIONS,
  BYMAX_STORAGE_S3_CLIENT,
  BYMAX_STORAGE_UPLOAD_VALIDATORS,
  BYMAX_STORAGE_FILE_SCANNER
} from './bymax-storage.constants'

// Interfaces
export type {
  BymaxStorageModuleOptions,
  BymaxStorageModuleAsyncOptions,
  BymaxStorageModuleOptionsFactory,
  UploadOptions,
  DownloadBufferOptions,
  DownloadOptions,
  ListOptions,
  ListResult,
  CopyOptions,
  DeleteManyOptions,
  DeleteManyResult,
  FailedDeletion,
  SignedGetUrlOptions,
  SignedPutUrlOptions,
  MultipartUploadUrlsOptions,
  MultipartUploadUrlsResult,
  IUploadValidator,
  IFileScanner,
  FileScanResult,
  ProviderRecipe,
  BucketLifecycleRule,
  BucketLifecycleRuleView,
  LifecycleBucketOptions,
  ExpirationRuleInput,
  AbortMultipartRuleInput,
  LifecycleRuleInput,
  LifecycleTagInput
} from './interfaces'

// Errors
export { StorageException } from './errors/storage-exception'

// Re-export from shared for convenience
export type { UploadResult, ObjectMetadata, ListedObject, SignedUrlResult } from '../shared'
export { STORAGE_ERROR_CODES } from '../shared'
export type { StorageErrorCode } from '../shared'
