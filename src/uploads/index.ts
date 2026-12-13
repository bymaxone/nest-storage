/**
 * @fileoverview The `@bymax-one/nest-storage/uploads` subpath: the scoped upload session service and
 * its module.
 * @layer uploads
 */
export { BymaxStorageUploadsModule } from './uploads.module'
export { UploadSessionService } from './upload-session.service'
export { BYMAX_STORAGE_UPLOADS_OPTIONS } from './uploads.constants'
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
