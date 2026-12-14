/**
 * @fileoverview The read half of an upload session for a client that sends files straight to the
 * bucket: the limits it works under, a download link, the parts already sent and the bytes in use.
 * Every method but `describeConfig` takes a scope and reaches nothing outside it. It keeps no state.
 * @layer uploads
 */
import { GetObjectCommand, ListObjectsV2Command, ListPartsCommand } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { Inject, Injectable, Optional } from '@nestjs/common'
import { STORAGE_ERROR_CODES } from '../shared/constants/error-codes.constants'
import type { SignedUrlResult } from '../shared/types/signed-url-types'
import { BYMAX_STORAGE_OPTIONS } from '../server/bymax-storage.constants'
import type { ResolvedBymaxStorageOptions } from '../server/config/resolved-options'
import { mapAwsError } from '../server/errors/aws-error-mapper'
import { StorageException } from '../server/errors/storage-exception'
import { Observed, StorageObserver } from '../server/observability/storage-observer'
import { S3ClientProvider } from '../server/providers/s3-client.provider'
import { KeyResolverService } from '../server/services/key-resolver.service'
import { abortable, sendOptions } from '../server/utils/abort-support'
import { callDetails } from '../server/utils/call-details'
import { assertAbortSignal, resolveBucket } from '../server/utils/call-input'
import { arrayFrom, assertCleanRoot } from '../server/utils/prototype-guard'
import { readOnce } from '../server/utils/read-once'
import { verdictOf } from '../server/utils/settle-or-cut'
import { startDeadline } from './call-deadline'
import { contentDisposition } from './content-disposition'
import type {
  DownloadUrlRequest,
  ListPartsRequest,
  MeasureUsageRequest,
  ListPartsResult,
  UploadsConfigDescription,
  UsageMeasurement
} from './interfaces/upload-session.interface'
import type { ResolvedUploadsOptions } from './interfaces/uploads-options.interface'
import { toPartsPage, toUsagePage } from './provider-listing'
import {
  readDisposition,
  readFileName,
  readPartsCursor,
  readTtlSeconds,
  readUploadId,
  readUsageCursor
} from './request-inputs'
import { assertKeyInScope, readScope } from './scope'
import { BYMAX_STORAGE_UPLOADS_OPTIONS } from './uploads.constants'

/** The most keys S3 returns in one page. */
const PAGE_KEYS = 1000

/** Whether the provider answered that there is no such unfinished upload. */
function isUnknownUpload(error: unknown, mapped: StorageException): boolean {
  const answered = error as { name?: unknown; Code?: unknown } | null | undefined
  return (
    answered?.name === 'NoSuchUpload' ||
    answered?.Code === 'NoSuchUpload' ||
    mapped.code === STORAGE_ERROR_CODES.STORAGE_OBJECT_NOT_FOUND
  )
}

/** The error of a failed `ListParts`: a missing upload is its own code. */
function listPartsFailure(error: unknown, details: Record<string, unknown>): StorageException {
  const mapped = mapAwsError(error, details)
  return isUnknownUpload(error, mapped)
    ? new StorageException(STORAGE_ERROR_CODES.STORAGE_UPLOAD_NOT_FOUND, undefined, details)
    : mapped
}

/**
 * Read operations of an upload session. Registered by `BymaxStorageUploadsModule`; the host calls it
 * from its own guarded routes, with a scope built from the authenticated request.
 *
 * @example
 *   const scope = { prefix: `tenants/${request.user.tenantId}` }
 *   const { url } = await uploads.getDownloadUrl({ scope, key, fileName: 'report.pdf' })
 */
@Injectable()
export class UploadSessionService {
  constructor(
    @Inject(BYMAX_STORAGE_OPTIONS) private readonly core: ResolvedBymaxStorageOptions,
    @Inject(BYMAX_STORAGE_UPLOADS_OPTIONS) private readonly options: ResolvedUploadsOptions,
    @Inject(S3ClientProvider) private readonly s3Provider: S3ClientProvider,
    @Inject(KeyResolverService) private readonly keyResolver: KeyResolverService,
    @Optional() @Inject(StorageObserver) protected readonly observer?: StorageObserver
  ) {}

  /**
   * The limits a client must know. Reads configuration only, and holds no secret.
   *
   * @returns The limits.
   */
  describeConfig(): UploadsConfigDescription {
    const { validation, multipart } = this.core
    const allowed = validation?.mimeWhitelist
    return {
      isConfigured: this.s3Provider.isConfigured(),
      mimeWhitelist: allowed && allowed.length > 0 ? arrayFrom(allowed) : null,
      maxSizeBytes: validation?.maxSizeBytes ?? null,
      multipart: {
        thresholdBytes: multipart.thresholdBytes,
        partSizeBytes: multipart.partSizeBytes,
        parallelism: multipart.queueSize
      },
      defaultDownloadTtlSeconds: this.options.defaultDownloadTtlSeconds,
      maxDownloadTtlSeconds: this.options.maxDownloadTtlSeconds,
      maxUsagePages: this.options.maxUsagePages
    }
  }

  /**
   * Presigns a download of one object. Signing does not look up the object: a link to a missing
   * object fails at the provider. It is asynchronous, so the deadline and the
   * abort signal bound it. The URL is a secret; never log it.
   *
   * @param request - Scope, key and how the file is offered.
   * @returns The URL and when it expires.
   * @throws StorageException `STORAGE_NOT_CONFIGURED`, `STORAGE_SCOPE_INVALID`,
   * `STORAGE_KEY_OUTSIDE_SCOPE`, `STORAGE_VALIDATION_FAILED`, `STORAGE_SIGNED_URL_TTL_INVALID`,
   * `STORAGE_REQUEST_ABORTED` or `STORAGE_TIMEOUT`.
   */
  @Observed('upload_session_download_url')
  async getDownloadUrl(request: DownloadUrlRequest): Promise<SignedUrlResult> {
    assertCleanRoot()
    const given = readOnce(request, [
      'scope',
      'key',
      'fileName',
      'disposition',
      'ttlSeconds',
      'abortSignal'
    ])
    this.assertConfigured()
    const key = this.scopedKey(readScope(given.scope), given.key)
    const header = contentDisposition(
      readDisposition(given.disposition),
      readFileName(given.fileName),
      key
    )
    const ttl = readTtlSeconds(
      given.ttlSeconds,
      this.options.defaultDownloadTtlSeconds,
      this.options.maxDownloadTtlSeconds
    )
    assertAbortSignal(given.abortSignal)
    const bucket = resolveBucket(undefined, this.core.bucket)
    const details = callDetails('getDownloadUrl', { key: given.key })
    const deadline = startDeadline(this.options.timeoutMs, given.abortSignal ?? undefined, details)
    const command = new GetObjectCommand({
      Bucket: bucket,
      Key: key,
      ResponseContentDisposition: header
    })
    try {
      const signing = getSignedUrl(this.s3Provider.getClient(), command, { expiresIn: ttl })
      const url = await abortable(signing, deadline.signal, details)
      const expiresAt = new Date(Date.now() + ttl * 1000)
      return { url, expiresAt, method: 'GET', requiredHeaders: {} }
    } catch (error) {
      throw deadline.failure(() =>
        error instanceof StorageException ? error : mapAwsError(error, details)
      )
    }
  }

  /**
   * Lists the parts the provider holds of an unfinished multipart upload, so that a client can send
   * the ones still missing.
   *
   * @param request - Scope, key, upload id and where to continue.
   * @returns One page of parts.
   * @throws StorageException `STORAGE_UPLOAD_NOT_FOUND` for an upload that does not exist or has
   * ended; `STORAGE_REQUEST_ABORTED`, `STORAGE_TIMEOUT` or a mapped provider error.
   */
  @Observed('upload_session_list_parts')
  async listParts(request: ListPartsRequest): Promise<ListPartsResult> {
    assertCleanRoot()
    const given = readOnce(request, ['scope', 'key', 'uploadId', 'cursor', 'abortSignal'])
    this.assertConfigured()
    const key = this.scopedKey(readScope(given.scope), given.key)
    const uploadId = readUploadId(given.uploadId)
    const cursor = readPartsCursor(given.cursor)
    assertAbortSignal(given.abortSignal)
    const bucket = resolveBucket(undefined, this.core.bucket)
    const details = callDetails('listParts', { key: given.key })
    const deadline = startDeadline(this.options.timeoutMs, given.abortSignal ?? undefined, details)
    const command = new ListPartsCommand({
      Bucket: bucket,
      Key: key,
      UploadId: uploadId,
      PartNumberMarker: cursor
    })
    let answer: unknown
    try {
      answer = await verdictOf(
        this.s3Provider.getClient().send(command, sendOptions(deadline.signal))
      )
    } catch (error) {
      throw deadline.failure(() => listPartsFailure(error, details))
    }
    return toPartsPage(answer, cursor, details)
  }

  /**
   * Adds up the objects under a scope, reading at most `maxUsagePages` pages of 1000 keys. While
   * `isComplete` is false, call again with the returned cursor and sum the results.
   *
   * @param request - Scope and where to continue.
   * @returns What this call counted.
   * @throws StorageException `STORAGE_REQUEST_ABORTED`, `STORAGE_TIMEOUT` or a mapped provider error.
   */
  @Observed('upload_session_measure_usage')
  async measureUsage(request: MeasureUsageRequest): Promise<UsageMeasurement> {
    assertCleanRoot()
    const given = readOnce(request, ['scope', 'cursor', 'abortSignal'])
    this.assertConfigured()
    const scope = readScope(given.scope)
    const prefix = `${this.keyResolver.normalize(scope)}/`
    let token = readUsageCursor(given.cursor)
    assertAbortSignal(given.abortSignal)
    const bucket = resolveBucket(undefined, this.core.bucket)
    const details = callDetails('measureUsage', {})
    const deadline = startDeadline(this.options.timeoutMs, given.abortSignal ?? undefined, details)
    let bytes = 0
    let objectCount = 0
    let pagesLeft = this.options.maxUsagePages
    for (;;) {
      const command = new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: prefix,
        MaxKeys: PAGE_KEYS,
        ContinuationToken: token
      })
      let answer: unknown
      try {
        answer = await verdictOf(
          this.s3Provider.getClient().send(command, sendOptions(deadline.signal))
        )
      } catch (error) {
        throw deadline.failure(() => mapAwsError(error, details))
      }
      const { next, ...counted } = toUsagePage(answer, prefix, token, details)
      bytes += counted.bytes
      objectCount += counted.objectCount
      pagesLeft -= 1
      if (next === null || pagesLeft === 0) {
        return { bytes, objectCount, isComplete: next === null, cursor: next }
      }
      token = next
    }
  }

  private assertConfigured(): void {
    if (!this.s3Provider.isConfigured()) {
      throw new StorageException(STORAGE_ERROR_CODES.STORAGE_NOT_CONFIGURED)
    }
  }

  /** The provider's key for a caller's key, once it is known to be inside the scope. */
  private scopedKey(prefix: string, key: unknown): string {
    return this.keyResolver.normalize(assertKeyInScope(prefix, key, this.keyResolver.getPrefix()))
  }
}
