/**
 * @fileoverview The `@bymax-one/nest-storage/uploads` subpath: the scoped upload session service and
 * its module.
 * @layer uploads
 */
export { BymaxStorageUploadsModule } from './uploads.module'
export { UploadSessionService } from './upload-session.service'
export {
  BYMAX_STORAGE_UPLOADS_AUDIT_SINK,
  BYMAX_STORAGE_UPLOADS_OPTIONS
} from './uploads.constants'
export type { SignedUrlResult } from '../shared/types/signed-url-types'
export type {
  BymaxStorageUploadsFactoryOptions,
  BymaxStorageUploadsModuleAsyncOptions,
  BymaxStorageUploadsModuleOptions,
  BymaxStorageUploadsOptionsFactory,
  ResolvedUploadsOptions
} from './interfaces/uploads-options.interface'
export type {
  DownloadUrlRequest,
  ListPartsRequest,
  MeasureUsageRequest,
  ListPartsResult,
  UploadedPart,
  UploadScope,
  UploadsConfigDescription,
  UsageMeasurement
} from './interfaces/upload-session.interface'
export type {
  AbortUploadRequest,
  BeginUploadRequest,
  CompleteUploadRequest,
  ConfirmedUpload,
  ConfirmUploadRequest,
  ExpectedUpload,
  IUploadAuditSink,
  IUploadQuotaPolicy,
  RemoveObjectRequest,
  RemoveObjectResult,
  SignedPart,
  SignPartsRequest,
  SignPartsResult,
  UploadActor,
  UploadAuditAction,
  UploadAuditEvent,
  UploadPlan,
  UploadQuotaAnswer,
  UploadQuotaRequest
} from './interfaces/upload-write.interface'
export { abandonedUploadRule, abandonedUploadRuleInput } from './abandoned-cleanup'
export type {
  AbandonedCleanupOptions,
  AbandonedCleanupProvider
} from './interfaces/uploads-options.interface'
