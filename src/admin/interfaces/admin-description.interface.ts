/**
 * @fileoverview The read-only shapes the admin subpath returns: the configuration as an operator may
 * see it, the answer of a bucket probe, and the lifecycle rules as rows a console can show.
 * @layer admin/interfaces
 */

/** The provider an endpoint host belongs to, decided by a closed table; `other` when not recognised. */
export type StorageProviderName =
  'aws-s3' | 'cloudflare-r2' | 'backblaze-b2' | 'digitalocean-spaces' | 'wasabi' | 'minio' | 'other'

/** What `describeConfig()` returns. No field holds a credential, a key id or a URL path. */
export interface StorageConfigDescription {
  /** `false` when the credentials are absent, so no client was built. */
  readonly isConfigured: boolean
  /** Derived from the endpoint host by a closed table, or the `providerLabel` option. */
  readonly provider: StorageProviderName
  /** Host and port only: no scheme-embedded credentials, no path, no query. */
  readonly endpointHost: string
  readonly isTls: boolean
  readonly region: string
  readonly bucket: string
  readonly isPathStyle: boolean
  readonly keyPrefix: string
  /** Whether each credential is set; never its value. */
  readonly credentials: {
    readonly isAccessKeySet: boolean
    readonly isSecretSet: boolean
    readonly isSessionTokenSet: boolean
  }
  /** The host of `publicBaseUrl`, or `null` when it cannot be read as a URL. */
  readonly publicBaseHost: string | null
  /** The host of `cdnBaseUrl`, or `null` when none is set. */
  readonly cdnHost: string | null
  readonly isPublicReadDefault: boolean
  readonly signedUrls: {
    readonly defaultGetTtlSeconds: number
    readonly defaultPutTtlSeconds: number
    readonly maxTtlSeconds: number
  }
  readonly multipart: {
    readonly thresholdBytes: number
    readonly partSizeBytes: number
    readonly queueSize: number
  }
  readonly validation: {
    readonly isEnabled: boolean
    /** `null` when every type is allowed. */
    readonly mimeWhitelist: readonly string[] | null
    /** `null` when no limit is set. */
    readonly maxSizeBytes: number | null
    readonly customValidatorNames: readonly string[]
  }
  readonly encryption: {
    readonly mode: 'AES256' | 'aws:kms' | null
    readonly isKmsKeySet: boolean
  }
  readonly requests: {
    readonly maxAttempts: number
    readonly requestTimeoutMs: number
    readonly uploadIdleTimeoutMs: number
    readonly bodyIdleTimeoutMs: number
  }
  /** The admin module's own effective options. */
  readonly admin: {
    readonly probeTimeoutMs: number
    readonly degradedAboveMs: number
    readonly maxRules: number
  }
}

/** Why the bucket did not answer. */
export type BucketProbeFailure =
  | 'not_configured'
  | 'not_found'
  | 'access_denied'
  | 'region_mismatch'
  | 'timeout'
  | 'unreachable'
  | 'error'

/** The answer of `checkBucket()`: a latency exists only when the bucket answered. */
export type BucketProbe =
  | { readonly status: 'up' | 'degraded'; readonly latencyMs: number }
  | { readonly status: 'down'; readonly reason: BucketProbeFailure }

/** One thing a lifecycle rule does. */
export type LifecycleAction =
  | { readonly kind: 'expire'; readonly days: number | null; readonly date: string | null }
  | { readonly kind: 'expire_noncurrent'; readonly days: number | null }
  | { readonly kind: 'abort_incomplete_multipart'; readonly days: number | null }
  | {
      readonly kind: 'transition'
      readonly days: number | null
      readonly date: string | null
      readonly storageClass: string | null
    }
  | { readonly kind: 'remove_expired_delete_marker' }
  /** An action this build does not name. */
  | { readonly kind: 'other' }

/** One lifecycle rule as a row; a console that wants one row per action flattens `actions`. */
export interface LifecycleRuleSummary {
  readonly id: string
  /** Relative to `keyPrefix`; `null` when the rule has no prefix filter (whole bucket or tag-only). */
  readonly prefix: string | null
  readonly isEnabled: boolean
  /** Written outside this module's `keyPrefix`; shown as stored. */
  readonly isOutsideKeyPrefix: boolean
  readonly hasTagFilter: boolean
  readonly hasSizeFilter: boolean
  /** In a fixed order: expire, expire_noncurrent, abort_incomplete_multipart, transition, delete marker. */
  readonly actions: readonly LifecycleAction[]
}

/** What `listLifecycleRules()` returns. */
export interface LifecycleDescription {
  /** `false` when the provider does not implement the lifecycle API. */
  readonly isSupported: boolean
  readonly rules: readonly LifecycleRuleSummary[]
  /** `false` when more than `maxRules` exist. */
  readonly isComplete: boolean
}

/** Per-call options of the two reads that reach the provider. */
export interface AdminReadOptions {
  /** Cancels the call; it then fails with `STORAGE_REQUEST_ABORTED`. */
  readonly abortSignal?: AbortSignal
}
