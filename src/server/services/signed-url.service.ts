/**
 * @fileoverview Issues presigned URLs (GET, PUT, and multipart) via
 * `@aws-sdk/s3-request-presigner`. Every TTL flows through `clampTtl`; every
 * AWS failure is normalised through `mapAwsError`. Signed URLs are temporary
 * credentials — they are NEVER logged.
 * @layer server/services
 */
import { Inject, Injectable, Optional } from '@nestjs/common'
import {
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  GetObjectCommand,
  PutObjectCommand,
  UploadPartCommand
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { BYMAX_STORAGE_OPTIONS } from '../bymax-storage.constants'
import type { ResolvedBymaxStorageOptions } from '../config/resolved-options'
import type {
  SignedGetUrlOptions,
  SignedPutUrlOptions,
  MultipartUploadUrlsOptions,
  MultipartUploadUrlsResult
} from '../interfaces/signed-url-options.interface'
import type { SignedUrlResult } from '../../shared/types/signed-url-types'
import { S3ClientProvider } from '../providers/s3-client.provider'
import { KeyResolverService } from './key-resolver.service'
import { Observed, StorageObserver } from '../observability/storage-observer'
import { StorageException } from '../errors/storage-exception'
import { resolveBucket as resolveBucketInput } from '../utils/call-input'
import { mapAwsError } from '../errors/aws-error-mapper'
import { STORAGE_ERROR_CODES } from '../../shared/constants/error-codes.constants'
import { buildACL } from '../utils/header-utils'
import { withoutPartChecksum, withoutPutChecksum } from '../utils/presign-checksum'
import { readOnce } from '../utils/read-once'
import { callDetails, callerFields } from '../utils/call-details'
import { clampTtl } from '../utils/ttl-clamp'
import { assertMimeAllowed } from '../utils/mime-allowed'
import { assertHeaderValues, assertMetadata, copyMetadata } from '../utils/header-value'
import {
  BuiltinSet,
  arrayFrom,
  assertCleanRoot,
  numberIsFinite,
  numberIsInteger,
  toText
} from '../utils/prototype-guard'
import { allOf, stepOf, verdictOf } from '../utils/settle-or-cut'

/** The `GetObject` a download URL signs, with the response overrides the caller asked for. */
function getCommand(
  bucket: string,
  key: string,
  options: Pick<SignedGetUrlOptions, 'responseContentDisposition' | 'responseContentType'>
): GetObjectCommand {
  return new GetObjectCommand({
    Bucket: bucket,
    Key: key,
    ...(options.responseContentDisposition !== undefined
      ? { ResponseContentDisposition: options.responseContentDisposition }
      : {}),
    ...(options.responseContentType !== undefined
      ? { ResponseContentType: options.responseContentType }
      : {})
  })
}

/** The `PutObject` an upload URL signs. */
function putCommand(
  bucket: string,
  key: string,
  options: Pick<SignedPutUrlOptions, 'contentType' | 'metadata'>,
  acl: 'public-read' | undefined
): PutObjectCommand {
  return withoutPutChecksum(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      ContentType: options.contentType,
      ACL: acl,
      ...(options.metadata !== undefined ? { Metadata: options.metadata } : {})
    })
  )
}

/**
 * The presigner options of an upload URL. `content-type` is named because the presigner leaves it out of the
 * signature otherwise, and the URL holder could store any type under a key approved for another. An ACL is
 * signed as a header and kept out of the query, because the caller is told to send it as one.
 */
function putPresignOptions(
  ttl: number,
  acl: 'public-read' | undefined
): { expiresIn: number; signableHeaders: Set<string>; unhoistableHeaders?: Set<string> } {
  if (acl === undefined)
    return { expiresIn: ttl, signableHeaders: new BuiltinSet(['content-type']) }
  return {
    expiresIn: ttl,
    signableHeaders: new BuiltinSet(['content-type', 'x-amz-acl']),
    unhoistableHeaders: new BuiltinSet(['x-amz-acl'])
  }
}

/** Refuses a part count that is not an integer from 1 to the provider's maximum. */
function assertPartCount(parts: number): void {
  if (!numberIsInteger(parts) || parts < 1 || parts > MAX_MULTIPART_PARTS) {
    throw new StorageException(STORAGE_ERROR_CODES.STORAGE_INVALID_PART_COUNT, undefined, {
      reason: `parts must be an integer from 1 to ${toText(MAX_MULTIPART_PARTS)}`,
      // Only a number is repeated: any other value is the caller's to keep.
      ...(numberIsFinite(parts) ? { provided: parts } : {})
    })
  }
}

/** S3 allows part numbers 1 to 10 000 in one multipart upload. */
const MAX_MULTIPART_PARTS = 10_000

@Injectable()
export class SignedUrlService {
  constructor(
    @Inject(BYMAX_STORAGE_OPTIONS) private readonly options: ResolvedBymaxStorageOptions,
    @Inject(S3ClientProvider) private readonly s3Provider: S3ClientProvider,
    @Inject(KeyResolverService) private readonly keyResolver: KeyResolverService,
    @Optional() @Inject(StorageObserver) protected readonly observer?: StorageObserver
  ) {}

  /**
   * Issues a presigned GET URL for downloading an object.
   *
   * SECURITY: The returned URL is a temporary credential. NEVER log it, store it
   * in a database, or cache it across users. Issue a fresh URL per request.
   *
   * @param options - The download URL options.
   * @returns The presigned URL and its expiry metadata.
   * @throws StorageException `STORAGE_NOT_CONFIGURED` when the client is absent.
   * @throws StorageException `STORAGE_SIGNED_URL_TTL_INVALID` for non-positive TTL.
   */
  @Observed('get_download_url', { span: 'storage.download_url' })
  async getDownloadUrl(request: SignedGetUrlOptions): Promise<SignedUrlResult> {
    assertCleanRoot()
    this.assertConfigured()
    // One read of each field: the header check and the signature must see the same values.
    const options = readOnce(request, [
      'key',
      'bucket',
      'ttlSeconds',
      'responseContentDisposition',
      'responseContentType'
    ])
    assertHeaderValues({
      responseContentDisposition: options.responseContentDisposition,
      responseContentType: options.responseContentType
    })
    const finalKey = this.keyResolver.normalize(options.key)
    const bucket = this.resolveBucket(options.bucket)
    const ttl = clampTtl(
      options.ttlSeconds,
      this.options.signedUrls.defaultGetTtlSeconds,
      this.options.signedUrls.maxTtlSeconds
    )
    try {
      const command = getCommand(bucket, finalKey, options)
      const url = await verdictOf(
        getSignedUrl(this.s3Provider.getClient(), command, { expiresIn: ttl })
      )
      return {
        url,
        expiresAt: new Date(Date.now() + ttl * 1000),
        method: 'GET',
        requiredHeaders: {}
      }
    } catch (err) {
      if (err instanceof StorageException) throw err
      throw mapAwsError(
        err,
        callDetails('getDownloadUrl', { key: options.key, bucket: options.bucket })
      )
    }
  }

  /**
   * Issues a presigned PUT URL for uploading an object. The client MUST send
   * every header listed in `requiredHeaders` verbatim — each one is part of the
   * URL signature, so an omitted header yields `SignatureDoesNotMatch`. The map
   * always carries `Content-Type` and additionally lists `x-amz-acl` when an ACL
   * is signed; that header is signed too (`X-Amz-SignedHeaders` lists it) and is kept
   * out of the query string, so a PUT that leaves it out or sends another value is
   * refused. The metadata pairs travel in the signed query string, so they are not listed. The `Content-Type`
   * is signed (`X-Amz-SignedHeaders` lists `content-type`), so a PUT that sends any
   * other type is refused by the provider and nothing is stored.
   *
   * SECURITY: The returned URL is a temporary credential — NEVER log it. A signed
   * PUT bypasses the server-side MIME/size validation pipeline. Size limits are
   * NOT enforced at presign time: a SigV4 PUT signature can only pin an exact
   * `Content-Length`, never a maximum, so binding one would reject valid smaller
   * uploads. Enforce size after the fact via a post-upload HEAD/size check plus
   * the post-upload scanner path for defence-in-depth.
   *
   * ACL caveat: `publicRead` emits `ACL: public-read`, which returns HTTP 400
   * `AccessControlListNotSupported` on modern AWS S3 buckets (Object Ownership
   * = "Bucket owner enforced"); its effect on Cloudflare R2 was not measured. Whether the grant
   * is public has not been measured on any provider: MinIO does not implement
   * object ACLs (a PUT with an ACL stores an owner-only one, and PutObjectAcl is
   * not implemented). A browser PUT needs `x-amz-acl` in the bucket's CORS
   * `AllowedHeaders` (preflight measured on MinIO; browsers not run). Prefer a
   * bucket policy, CDN, or signed GET URL for public delivery.
   *
   * @param options - The upload URL options.
   * @returns The presigned URL, its expiry metadata, and required headers.
   * @throws StorageException `STORAGE_NOT_CONFIGURED` when the client is absent.
   * @throws StorageException `STORAGE_SIGNED_URL_TTL_INVALID` for non-positive TTL.
   * @throws StorageException `STORAGE_MIME_NOT_ALLOWED` when `validation.mimeWhitelist` is set and excludes `contentType`.
   */
  @Observed('get_upload_url')
  async getUploadUrl(request: SignedPutUrlOptions): Promise<SignedUrlResult> {
    assertCleanRoot()
    this.assertConfigured()
    // One read of each field: the whitelist check and the signature must see the same content type.
    const options = readOnce(request, [
      'key',
      'bucket',
      'contentType',
      'ttlSeconds',
      'publicRead',
      'metadata'
    ])
    if (options.metadata !== undefined) options.metadata = copyMetadata(options.metadata)
    assertMimeAllowed(this.options.validation?.mimeWhitelist, options.contentType)
    assertHeaderValues({ contentType: options.contentType })
    assertMetadata(options.metadata)
    const finalKey = this.keyResolver.normalize(options.key)
    const bucket = this.resolveBucket(options.bucket)
    const ttl = clampTtl(
      options.ttlSeconds,
      this.options.signedUrls.defaultPutTtlSeconds,
      this.options.signedUrls.maxTtlSeconds
    )
    try {
      const acl = buildACL(options.publicRead, this.options.defaultPublicRead)
      const command = putCommand(bucket, finalKey, options, acl)
      const url = await verdictOf(
        getSignedUrl(this.s3Provider.getClient(), command, putPresignOptions(ttl, acl))
      )
      return {
        url,
        expiresAt: new Date(Date.now() + ttl * 1000),
        method: 'PUT',
        requiredHeaders: this.buildPutRequiredHeaders(options, acl)
      }
    } catch (err) {
      if (err instanceof StorageException) throw err
      throw mapAwsError(
        err,
        callDetails('getUploadUrl', { key: options.key, bucket: options.bucket })
      )
    }
  }

  /**
   * Builds the set of headers a client MUST send for a signed PUT. Always includes `Content-Type`; adds
   * `x-amz-acl` when an ACL is signed. The metadata pairs are not listed: the presigner puts each
   * `x-amz-meta-<key>` in the signed query string, and a client that sent the same pair as a header too
   * would be refused by the provider.
   */
  private buildPutRequiredHeaders(
    options: SignedPutUrlOptions,
    acl: 'public-read' | undefined
  ): Record<string, string> {
    const headers: Record<string, string> = { 'Content-Type': options.contentType }
    if (acl !== undefined) {
      headers['x-amz-acl'] = acl
    }
    return headers
  }

  /**
   * Presigns a multipart upload: creates the upload session on S3, then returns
   * N presigned `UploadPart` URLs (1-indexed) and a presigned `CompleteMultipart`
   * URL. The client uploads parts directly to S3 and then calls the complete URL.
   *
   * SECURITY: All returned URLs are temporary credentials — NEVER log them.
   *
   * @param options - The multipart URL options.
   * @returns `uploadId`, `partUrls`, and `completeUrl`.
   * @throws StorageException `STORAGE_NOT_CONFIGURED` when the client is absent.
   * @throws StorageException `STORAGE_INVALID_PART_COUNT` when `parts` is not an integer from 1 to 10 000.
   * @throws StorageException `STORAGE_SIGNED_URL_TTL_INVALID` for non-positive TTL.
   * @throws StorageException `STORAGE_PROVIDER_ERROR` when no `UploadId` is returned.
   * @throws StorageException `STORAGE_MIME_NOT_ALLOWED` when `validation.mimeWhitelist` is set and excludes `contentType`.
   */
  @Observed('get_multipart_upload_urls')
  async getMultipartUploadUrls(
    request: MultipartUploadUrlsOptions
  ): Promise<MultipartUploadUrlsResult> {
    assertCleanRoot()
    this.assertConfigured()
    // One read of each field: the whitelist check and the signature must see the same content type.
    const options = readOnce(request, ['key', 'bucket', 'contentType', 'parts', 'ttlSeconds'])
    assertMimeAllowed(this.options.validation?.mimeWhitelist, options.contentType)
    assertHeaderValues({ contentType: options.contentType })
    assertPartCount(options.parts)
    const finalKey = this.keyResolver.normalize(options.key)
    const bucket = this.resolveBucket(options.bucket)
    const ttl = clampTtl(
      options.ttlSeconds,
      this.options.signedUrls.defaultPutTtlSeconds,
      this.options.signedUrls.maxTtlSeconds
    )
    try {
      const createCmd = new CreateMultipartUploadCommand({
        Bucket: bucket,
        Key: finalKey,
        ContentType: options.contentType
      })
      const createResp = await verdictOf(this.s3Provider.getClient().send(createCmd))
      const uploadId = createResp.UploadId
      if (!uploadId) {
        throw new StorageException(STORAGE_ERROR_CODES.STORAGE_PROVIDER_ERROR, undefined, {
          reason: 'CreateMultipartUpload returned no UploadId',
          ...callerFields({ key: options.key, bucket: options.bucket })
        })
      }
      return await verdictOf(
        this.presignMultipartParts({ finalKey, bucket, uploadId, parts: options.parts, ttl })
      )
    } catch (err) {
      if (err instanceof StorageException) throw err
      throw mapAwsError(
        err,
        callDetails('getMultipartUploadUrls', { key: options.key, bucket: options.bucket })
      )
    }
  }

  /** Presigns all part URLs and the complete URL in parallel. */
  private async presignMultipartParts(params: {
    finalKey: string
    bucket: string
    uploadId: string
    parts: number
    ttl: number
  }): Promise<MultipartUploadUrlsResult> {
    const { finalKey, bucket, uploadId, parts, ttl } = params
    const client = this.s3Provider.getClient()
    const opts = { expiresIn: ttl }

    const partNums = arrayFrom({ length: parts }, (_, i) => i + 1)
    const partUrls = await allOf(
      partNums.map(async (partNumber) => {
        const cmd = withoutPartChecksum(
          new UploadPartCommand({
            Bucket: bucket,
            Key: finalKey,
            UploadId: uploadId,
            PartNumber: partNumber
          })
        )
        // A part is followed, not scanned: the whole batch is guarded, and a scan per part grows with the parts.
        const url = await stepOf(getSignedUrl(client, cmd, opts))
        return { partNumber, url }
      })
    )

    const completeCmd = new CompleteMultipartUploadCommand({
      Bucket: bucket,
      Key: finalKey,
      UploadId: uploadId
    })
    const completeUrl = await verdictOf(getSignedUrl(client, completeCmd, opts))

    return { uploadId, partUrls, completeUrl }
  }

  /** Throws when the S3 client was never built (missing credentials). */
  private assertConfigured(): void {
    if (!this.s3Provider.isConfigured()) {
      throw new StorageException(STORAGE_ERROR_CODES.STORAGE_NOT_CONFIGURED)
    }
  }

  /** Resolves the target bucket from a per-call override or the module default. */
  private resolveBucket(perCall?: string): string {
    return resolveBucketInput(perCall, this.options.bucket)
  }
}
