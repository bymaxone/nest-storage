/**
 * @fileoverview Internal default values applied by `applyDefaults()` when the
 * consumer provides options only partially. Literal types are preserved.
 * @layer server/constants
 */
import {
  DEFAULT_SIGNED_URL_TTL_SECONDS,
  MAX_SIGNED_URL_TTL_SECONDS,
  DEFAULT_MULTIPART_THRESHOLD_BYTES,
  DEFAULT_MULTIPART_PART_SIZE_BYTES,
  DEFAULT_MULTIPART_QUEUE_SIZE
} from '../../shared/constants/default-ttls.constants'
import { literal } from '../../shared/utils/literal'

export const DEFAULT_CACHE_CONTROL = 'public, max-age=31536000, immutable'
export const DEFAULT_CONTENT_DISPOSITION = 'inline'
export const DEFAULT_MAX_ATTEMPTS = 3
export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000
/** How long a file scan may run before the upload is refused, in milliseconds. */
export const DEFAULT_SCANNER_TIMEOUT_MS = 60_000
export const DEFAULT_FORCE_PATH_STYLE = false
export const DEFAULT_PUBLIC_READ = false

// AWS SDK v3 default; non-AWS provider recipes override to 'WHEN_REQUIRED'.
export const DEFAULT_CHECKSUM_CALCULATION = 'WHEN_SUPPORTED'
export const DEFAULT_CHECKSUM_VALIDATION = 'WHEN_SUPPORTED'

export const DEFAULT_SIGNED_URLS = /*#__PURE__*/ literal({
  defaultGetTtlSeconds: DEFAULT_SIGNED_URL_TTL_SECONDS,
  defaultPutTtlSeconds: DEFAULT_SIGNED_URL_TTL_SECONDS,
  maxTtlSeconds: MAX_SIGNED_URL_TTL_SECONDS
})

export const DEFAULT_MULTIPART = /*#__PURE__*/ literal({
  thresholdBytes: DEFAULT_MULTIPART_THRESHOLD_BYTES,
  partSizeBytes: DEFAULT_MULTIPART_PART_SIZE_BYTES,
  queueSize: DEFAULT_MULTIPART_QUEUE_SIZE
})

export const DEFAULT_SCANNER_MODE = 'pre-upload'
export const DEFAULT_SCANNER_REJECT_ON_UNKNOWN = false

/**
 * In-memory idempotency-cache defaults. The cache is per-instance; multi-replica
 * deployments may double-upload if requests hit different pods within the TTL
 * window. Cross-instance deduplication is tracked for a later release.
 */
export const DEFAULT_IDEMPOTENCY_CACHE_MAX_ENTRIES = 1000
export const DEFAULT_IDEMPOTENCY_CACHE_TTL_MS = 86_400_000 // 24 * 60 * 60 * 1000
