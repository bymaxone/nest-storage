/**
 * @fileoverview The DI token and the limits of the uploads module.
 * @layer uploads
 */
import { toSymbol } from '../server/utils/prototype-guard'

/** DI token for the resolved options of the uploads module. */
export const BYMAX_STORAGE_UPLOADS_OPTIONS = toSymbol('BYMAX_STORAGE_UPLOADS_OPTIONS')

/**
 * DI token of the audit sink (`IUploadAuditSink`), provided by the host. Without one, every audited
 * action is refused.
 */
export const BYMAX_STORAGE_UPLOADS_AUDIT_SINK = toSymbol('BYMAX_STORAGE_UPLOADS_AUDIT_SINK')

/** Longest lifetime of an upload URL when none is configured, in seconds. */
export const DEFAULT_UPLOAD_TTL_SECONDS = 900

/** Part URLs signed in one call when none is configured. */
export const DEFAULT_MAX_PARTS_PER_REQUEST = 100

/** The most part URLs one call may be configured to sign. */
export const MAX_PARTS_PER_REQUEST_CEILING = 1000

/** The largest body S3 accepts in one `PutObject`: 5 GiB. */
export const MAX_SINGLE_PUT_BYTES = 5_368_709_120

/** Longest lifetime of a download URL when none is configured, in seconds. */
export const DEFAULT_MAX_DOWNLOAD_TTL_SECONDS = 300

/** Lifetime of a download URL when the call names none, in seconds. */
export const DEFAULT_DOWNLOAD_TTL_SECONDS = 60

/** List pages one `measureUsage` call reads when none is configured. */
export const DEFAULT_MAX_USAGE_PAGES = 10

/** The most list pages one `measureUsage` call may be configured to read. */
export const MAX_USAGE_PAGES_CEILING = 100
