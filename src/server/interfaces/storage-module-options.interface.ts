/**
 * @fileoverview Public configuration contracts for the dynamic module —
 * synchronous options, async options, and the options factory.
 * @layer server/interfaces
 */
import type { ModuleMetadata, Type } from '@nestjs/common'
import type { IUploadValidator } from './upload-validator.interface'
import type { IFileScanner } from './file-scanner.interface'

/**
 * Synchronous configuration for `BymaxStorageModule.forRoot()`.
 *
 * `defaultPublicRead` applies an ACL on uploads. NOTE: ACLs fail with HTTP 400
 * `AccessControlListNotSupported` on modern AWS S3 buckets (Object Ownership =
 * "Bucket owner enforced"), and their effect on Cloudflare R2 was not measured —
 * prefer a bucket policy, a CDN, or signed URLs.
 */
export interface BymaxStorageModuleOptions {
  /** S3-compatible endpoint. REQUIRED. */
  endpoint: string
  /** Region — `'auto'` for R2, any non-empty string for MinIO. REQUIRED. */
  region: string
  /** Default bucket — overridable per call. REQUIRED. */
  bucket: string
  /** Credentials — inject via ConfigService, never hardcode. REQUIRED. */
  credentials: {
    accessKeyId: string
    secretAccessKey: string
    /** STS / OIDC temporary session token. */
    sessionToken?: string
  }
  /** `false` = virtual-hosted, `true` = path-style (MinIO). Default: `false`. */
  forcePathStyle?: boolean
  /** Public base URL for direct links. Fallback: endpoint + bucket. */
  publicBaseUrl?: string
  /** When set, `getPublicUrl()` returns the CDN URL instead. */
  cdnBaseUrl?: string
  /**
   * Apply ACL `public-read` on uploads. Default: `false`. Fails with HTTP 400
   * on modern AWS S3 (ACLs disabled); not measured on R2 — prefer bucket
   * policy / CDN / signed URLs.
   */
  defaultPublicRead?: boolean
  /** Global key prefix applied to every operation — useful for multi-tenant isolation. */
  keyPrefix?: string
  /** Default `Cache-Control` header on uploads. */
  defaultCacheControl?: string
  /** Default `Content-Disposition`. */
  defaultContentDisposition?: 'inline' | 'attachment'

  /** Signed-URL options. A key set to `undefined` or `null` means its default. */
  signedUrls?: {
    /** Default GET TTL (seconds): a whole number of at least 1. Default: `300`. */
    defaultGetTtlSeconds?: number
    /** Default PUT TTL (seconds): a whole number of at least 1. Default: `300`. */
    defaultPutTtlSeconds?: number
    /** Hard cap, a whole number of at least 1 — higher TTLs are silently clamped. Default: `604800` (7 days). */
    maxTtlSeconds?: number
  }

  /** Multipart options. A key set to `undefined` or `null` means its default. */
  multipart?: {
    /** Bytes threshold to switch to multipart, a whole number of at least 1. Default: `5242880` (5 MB). */
    thresholdBytes?: number
    /** Size per part, a whole number from 5 MB (S3 minimum) to 5 GB (S3 maximum). Default: 5 MB. */
    partSizeBytes?: number
    /** Concurrent parts, a whole number from 1 to 1000. Default: `4`. */
    queueSize?: number
  }

  /** Enables the validation pipeline when present. */
  validation?: {
    /** MIME whitelist — supports wildcards like `'image/*'`. */
    mimeWhitelist?: readonly string[]
    /**
     * Max upload size in bytes, a whole number of at least 1. A buffer is checked by its length and a stream is counted as it
     * is read, so the limit holds whether or not the caller declares `size`.
     */
    maxSizeBytes?: number
    /** Custom validators run in order; the first rejection short-circuits. */
    customValidators?: readonly IUploadValidator[]
  }

  /** Enables the file scanner when present. */
  scanner?: {
    impl: IFileScanner
    /** `'pre-upload'` (default) scans before; `'post-upload'` scans after. */
    mode?: 'pre-upload' | 'post-upload'
    /** Reject when the scanner returns `'unknown'`. Default: `false`. */
    rejectOnUnknown?: boolean
    /**
     * Longest a scan may run, in milliseconds, an integer from `1` to `2147483647`; past it the upload
     * is refused with `STORAGE_TIMEOUT`. There is no setting that waits without limit. Default: `60000`.
     */
    timeoutMs?: number
  }

  /** Server-side encryption. */
  serverSideEncryption?: 'AES256' | 'aws:kms'
  /** Required when `serverSideEncryption === 'aws:kms'`. */
  kmsKeyId?: string
  /**
   * S3Client `requestChecksumCalculation`. AWS SDK v3 defaults to
   * `'WHEN_SUPPORTED'` (CRC32 integrity headers); non-AWS providers (R2, B2,
   * MinIO, Spaces) require `'WHEN_REQUIRED'`. Provider recipes set it.
   */
  requestChecksumCalculation?: 'WHEN_SUPPORTED' | 'WHEN_REQUIRED'
  /** S3Client `responseChecksumValidation` (checksum mode on GET). Same provider caveat. */
  responseChecksumValidation?: 'WHEN_SUPPORTED' | 'WHEN_REQUIRED'
  /** Total attempts including the first try (maps to `maxAttempts`). An integer of at least `1`. Default: `3`. */
  maxAttempts?: number
  /** Per-attempt timeout until the response headers arrive. An integer from `1` to `2147483647` (the longest a timer holds). Default: `30000` ms. */
  requestTimeoutMs?: number
  /**
   * Longest silence, in milliseconds, tolerated from a stream body while a multipart upload,
   * a pre-upload scan or a validator's `readBytes` waits for its next bytes; past it the
   * upload is aborted and rejects `STORAGE_TIMEOUT`.
   * An integer from `0` to `2147483647` (the longest a timer holds); `0` turns the guard off. Default: `requestTimeoutMs`.
   */
  uploadIdleTimeoutMs?: number
  /**
   * Longest silence, in milliseconds, tolerated from a download body while the caller is waiting
   * for its next bytes; past it the stream fails with `STORAGE_TIMEOUT` (`details.phase` is
   * `'body-idle'`) and the connection is released. The clock runs only while a read is pending, so
   * a consumer that is slow to read never trips it. An integer from `0` to `2147483647` (the longest a timer holds); `0` turns the guard
   * off. Default: `requestTimeoutMs`.
   */
  bodyIdleTimeoutMs?: number
}

/**
 * Asynchronous configuration for `BymaxStorageModule.forRootAsync()` — the
 * standard NestJS async dynamic-module options shape.
 */
export interface BymaxStorageModuleAsyncOptions extends Pick<ModuleMetadata, 'imports'> {
  useFactory?: (
    ...args: unknown[]
  ) => BymaxStorageModuleOptions | Promise<BymaxStorageModuleOptions>
  inject?: readonly (string | symbol | Type<unknown>)[]
  useExisting?: Type<BymaxStorageModuleOptionsFactory>
  useClass?: Type<BymaxStorageModuleOptionsFactory>
}

/** Factory contract for `useExisting` / `useClass` async configuration. */
export interface BymaxStorageModuleOptionsFactory {
  createStorageOptions(): BymaxStorageModuleOptions | Promise<BymaxStorageModuleOptions>
}
