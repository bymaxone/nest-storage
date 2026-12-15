/**
 * @fileoverview Requests and results of the upload session service.
 * @layer uploads/interfaces
 */

/**
 * The part of the bucket one caller may reach, chosen by the host from the authenticated request and
 * never from client input.
 */
export interface UploadScope {
  /**
   * Path segments of `A-Z a-z 0-9 _ -` (1 to 128 characters each) joined by `/`, 512 characters at
   * most, with no leading or trailing `/`. Relative to the module's `keyPrefix`.
   */
  readonly prefix: string
}

/** The limits a client must know before it asks for anything. Holds no secret. */
export interface UploadsConfigDescription {
  /** Whether the storage module has credentials. */
  isConfigured: boolean
  /** The MIME types uploads are limited to, or `null` when any is accepted. */
  mimeWhitelist: string[] | null
  /** The largest upload in bytes, or `null` when no size limit is configured. */
  maxSizeBytes: number | null
  multipart: { thresholdBytes: number; partSizeBytes: number; parallelism: number }
  defaultDownloadTtlSeconds: number
  maxDownloadTtlSeconds: number
  maxUsagePages: number
  /** Lifetime of an upload URL, in seconds. */
  uploadTtlSeconds: number
  /** Part URLs one call signs at most. */
  maxPartsPerRequest: number
  /** Whether a quota rule is checked. */
  isQuotaConfigured: boolean
  /** Whether an audit sink is provided; without one, every audited action is refused. */
  isAuditConfigured: boolean
}

/** Request of `getDownloadUrl`. */
export interface DownloadUrlRequest {
  scope: UploadScope
  /** The object's key, inside the scope and relative to the module's `keyPrefix`. */
  key: string
  /** Name the browser offers the file under: 1 to 255 characters; format characters are removed. */
  fileName?: string
  /**
   * Default `'attachment'`. `inline` renders an HTML or SVG object on the bucket's origin, so never
   * take this value from end-user input.
   */
  disposition?: 'attachment' | 'inline'
  /** Whole seconds, from 1 to `maxDownloadTtlSeconds`; a value outside is refused, never lowered. */
  ttlSeconds?: number
  /** Ends the call with `STORAGE_REQUEST_ABORTED` when it aborts. */
  abortSignal?: AbortSignal
}

/** Request of `listParts`. */
export interface ListPartsRequest {
  scope: UploadScope
  key: string
  uploadId: string
  /** `nextCursor` of the page before. */
  cursor?: string
  /** Ends the call with `STORAGE_REQUEST_ABORTED` when it aborts. */
  abortSignal?: AbortSignal
}

/** One part the provider already holds. */
export interface UploadedPart {
  partNumber: number
  etag: string
  sizeBytes: number
}

/** One page of the parts of an unfinished upload. */
export interface ListPartsResult {
  items: UploadedPart[]
  /** `null` on the last page. */
  nextCursor: string | null
}

/** Request of `measureUsage`. */
export interface MeasureUsageRequest {
  scope: UploadScope
  /** `cursor` of the measurement before. */
  cursor?: string
  /** Ends the call with `STORAGE_REQUEST_ABORTED` when it aborts. */
  abortSignal?: AbortSignal
}

/** What one `measureUsage` call counted. Sum the calls until `isComplete`. */
export interface UsageMeasurement {
  bytes: number
  objectCount: number
  isComplete: boolean
  /** Where the next call continues; `null` when complete. */
  cursor: string | null
}
