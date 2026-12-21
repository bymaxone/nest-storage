/**
 * @fileoverview Upload sessions for a client that sends files straight to the bucket: the upload from
 * `begin` to `confirm`, a download link, the parts already sent and the bytes in use. Every method but
 * `describeConfig` takes a scope and reaches nothing outside it. It keeps no state.
 * @layer uploads
 */
import { randomUUID } from 'node:crypto'
import {
  AbortMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  ListPartsCommand
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { Inject, Injectable, Logger, Optional } from '@nestjs/common'
import { STORAGE_ERROR_CODES } from '../shared/constants/error-codes.constants'
import type { SignedUrlResult } from '../shared/types/signed-url-types'
import { BYMAX_STORAGE_OPTIONS } from '../server/bymax-storage.constants'
import type { ResolvedBymaxStorageOptions } from '../server/config/resolved-options'
import { mapAwsError } from '../server/errors/aws-error-mapper'
import { describeCleanupFailure, withCleanupFailure } from '../server/errors/scan-cleanup-error'
import { StorageException } from '../server/errors/storage-exception'
import { Observed, StorageObserver } from '../server/observability/storage-observer'
import { S3ClientProvider } from '../server/providers/s3-client.provider'
import { KeyResolverService } from '../server/services/key-resolver.service'
import { abortable, CLEANUP_DEADLINE_MS, sendOptions } from '../server/utils/abort-support'
import { callDetails } from '../server/utils/call-details'
import { assertAbortSignal, resolveBucket } from '../server/utils/call-input'
import { emit } from '../server/utils/log-event'
import { STORAGE_LOG_EVENTS } from '../server/utils/log-events'
import { escapeForLog } from '../server/utils/log-value'
import { arrayFrom, assertCleanRoot, mathMin, toBoolean } from '../server/utils/prototype-guard'
import { readOnce } from '../server/utils/read-once'
import { verdictOf } from '../server/utils/settle-or-cut'
import { readActor } from './actor'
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
import type {
  AbortUploadRequest,
  BeginUploadRequest,
  CompleteUploadRequest,
  ConfirmedUpload,
  ConfirmUploadRequest,
  ExpectedUpload,
  IUploadAuditSink,
  RemoveObjectRequest,
  RemoveObjectResult,
  SignPartsRequest,
  SignPartsResult,
  UploadAuditAction,
  UploadPlan
} from './interfaces/upload-write.interface'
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
import { audited, AuditTrail } from './upload-audit'
import {
  isMultipartSize,
  partCountOf,
  readContentType,
  readExpected,
  readPartNumbers,
  readParts,
  readSizeBytes,
  type GivenPart
} from './upload-inputs'
import { differenceOf, mismatch } from './upload-object'
import { presignParts, presignPut, type PartSigning } from './upload-presign'
import { quotaRefusal } from './upload-quota'
import {
  ask,
  assemble,
  clearPendingTag,
  drop,
  lookUp,
  openUpload,
  uploadFailure,
  type Call,
  type Checked,
  type ScopedObject
} from './upload-requests'
import {
  BYMAX_STORAGE_UPLOADS_AUDIT_SINK,
  BYMAX_STORAGE_UPLOADS_OPTIONS
} from './uploads.constants'

/** The most keys S3 returns in one page. */
const PAGE_KEYS = 1000

/** Refuses a list that is not every part of the file, in order. */
function assertEveryPart(parts: readonly GivenPart[], count: number, key: string): void {
  if (parts.length !== count || !parts.every((part, at) => part.partNumber === at + 1)) {
    throw mismatch(key, 'parts')
  }
}

/** When a URL signed now for `ttlSeconds` stops working. */
function expiryOf(ttlSeconds: number): string {
  return new Date(Date.now() + ttlSeconds * 1000).toISOString()
}

/** The bytes a confirmation adds to the confirmed count. */
const confirmedBytes = (result: ConfirmedUpload): number => result.sizeBytes

/**
 * Operations of an upload session. Registered by `BymaxStorageUploadsModule`; the host calls it
 * from its own guarded routes, with a scope built from the authenticated request.
 *
 * @example
 *   const scope = { prefix: `tenants/${request.user.tenantId}` }
 *   const actor = { id: request.user.id, tenantId: request.user.tenantId }
 *   const plan = await uploads.begin({ scope, actor, contentType: 'application/pdf', sizeBytes })
 */
@Injectable()
export class UploadSessionService {
  private readonly logger = new Logger(UploadSessionService.name)

  constructor(
    @Inject(BYMAX_STORAGE_OPTIONS) private readonly core: ResolvedBymaxStorageOptions,
    @Inject(BYMAX_STORAGE_UPLOADS_OPTIONS) private readonly options: ResolvedUploadsOptions,
    @Inject(S3ClientProvider) private readonly s3Provider: S3ClientProvider,
    @Inject(KeyResolverService) private readonly keyResolver: KeyResolverService,
    @Optional() @Inject(StorageObserver) protected readonly observer?: StorageObserver,
    @Optional()
    @Inject(BYMAX_STORAGE_UPLOADS_AUDIT_SINK)
    private readonly sink?: IUploadAuditSink | null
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
      maxUsagePages: this.options.maxUsagePages,
      uploadTtlSeconds: this.options.uploadTtlSeconds,
      maxPartsPerRequest: this.options.maxPartsPerRequest,
      isQuotaConfigured: this.options.quota !== undefined,
      isAuditConfigured: toBoolean(this.sink)
    }
  }

  /**
   * Plans the upload of one file under a new key and signs its URLs: one `PUT` up to the multipart
   * threshold, parts above it. Each URL takes exactly the bytes declared. Uploads are not scanned.
   *
   * @param request - Scope, actor, content type and size.
   * @returns The plan. Its URLs are secrets; never log them.
   * @throws StorageException for a refused actor, scope, type, size or quota, a sink that is missing
   * or fails, an abort, the deadline or a provider error.
   */
  @Observed('upload_session_begin')
  async begin(request: BeginUploadRequest): Promise<UploadPlan> {
    assertCleanRoot()
    const given = readOnce(request, ['scope', 'actor', 'contentType', 'sizeBytes', 'abortSignal'])
    this.assertConfigured()
    const trail = this.trail('storage.upload.begin', given.actor)
    const prepare = async (): Promise<Checked & { contentType: string; sizeBytes: number }> => {
      const prefix = this.prefixOf(trail, given.scope)
      const contentType = readContentType(given.contentType, this.core)
      const sizeBytes = readSizeBytes(given.sizeBytes, this.core)
      trail.sizeBytes = sizeBytes
      const object = this.objectIn(trail, prefix, `${prefix}/${randomUUID()}`)
      const call = this.boundsOf('begin', object.key, given.abortSignal)
      await verdictOf(this.assertQuota({ ...object, ...call }, sizeBytes, 'begin'))
      return { ...object, ...call, contentType, sizeBytes }
    }
    return await verdictOf(
      audited(
        trail,
        () => given.abortSignal,
        prepare,
        async (file) =>
          await verdictOf(
            isMultipartSize(file.sizeBytes, this.core.multipart.thresholdBytes)
              ? this.planParts(file)
              : this.planPut(file)
          )
      )
    )
  }

  /**
   * Signs the URLs of parts of an upload `begin` opened. It is not audited.
   *
   * @param request - Scope, key, upload id, the size declared at `begin` and the part numbers.
   * @returns One URL per part number. They are secrets; never log them.
   * @throws StorageException `STORAGE_INVALID_PART_COUNT` for numbers that are not parts of the file,
   * repeated, none or more than `maxPartsPerRequest`.
   */
  @Observed('upload_session_sign_parts')
  async signParts(request: SignPartsRequest): Promise<SignPartsResult> {
    assertCleanRoot()
    const given = readOnce(request, [
      'scope',
      'key',
      'uploadId',
      'partNumbers',
      'sizeBytes',
      'abortSignal'
    ])
    this.assertConfigured()
    const finalKey = this.scopedKey(readScope(given.scope), given.key)
    const uploadId = readUploadId(given.uploadId)
    const sizeBytes = readSizeBytes(given.sizeBytes, this.core)
    const count = partCountOf(sizeBytes, this.core.multipart.partSizeBytes)
    const numbers = readPartNumbers(given.partNumbers, count, this.options.maxPartsPerRequest)
    const call = this.boundsOf('signParts', given.key, given.abortSignal)
    const signing = this.signing(call.bucket, finalKey, uploadId, sizeBytes)
    const expiresAt = expiryOf(signing.ttlSeconds)
    const parts = await verdictOf(this.signed(signing, numbers, call))
    return { parts, expiresAt }
  }

  /**
   * Puts the parts of a multipart upload together, then checks the object as `confirm` does.
   *
   * @param request - Scope, actor, key, upload id, every part with its ETag and what was declared.
   * @returns The stored object.
   * @throws StorageException `STORAGE_UPLOAD_MISMATCH` with `reason: 'parts'` leaves the upload open;
   * with `size` or `content-type` the object is deleted. `STORAGE_UPLOAD_NOT_FOUND` for an upload
   * that has ended: call `confirm`.
   */
  @Observed('upload_session_complete', { confirmedBytes })
  async complete(request: CompleteUploadRequest): Promise<ConfirmedUpload> {
    assertCleanRoot()
    const given = readOnce(request, [
      'scope',
      'actor',
      'key',
      'uploadId',
      'parts',
      'expected',
      'abortSignal'
    ])
    this.assertConfigured()
    const trail = this.trail('storage.upload.complete', given.actor)
    const prepare = (): Checked & {
      uploadId: string
      expected: ExpectedUpload
      parts: GivenPart[]
    } => {
      const object = this.objectIn(trail, this.prefixOf(trail, given.scope), given.key)
      const uploadId = readUploadId(given.uploadId)
      const expected = this.expectedOf(trail, given.expected)
      const parts = readParts(given.parts)
      const count = partCountOf(expected.sizeBytes, this.core.multipart.partSizeBytes)
      assertEveryPart(parts, count, object.key)
      const call = this.boundsOf('complete', object.key, given.abortSignal)
      return { ...object, ...call, uploadId, expected, parts }
    }
    return await verdictOf(
      audited(
        trail,
        () => given.abortSignal,
        prepare,
        async (upload) => {
          const { uploadId, parts } = upload
          await verdictOf(assemble(this.s3Provider.getClient(), upload, uploadId, parts))
          return await verdictOf(this.accept(upload, upload.expected))
        }
      )
    )
  }

  /**
   * Checks that the uploaded object is what was declared and within the quota; an object that is not
   * is deleted. Repeating it for the same object answers the same.
   *
   * @param request - Scope, actor, key and what `begin` was given, from the application's own record.
   * @returns The stored object.
   * @throws StorageException `STORAGE_OBJECT_NOT_FOUND`, `STORAGE_UPLOAD_MISMATCH`,
   * `STORAGE_QUOTA_EXCEEDED` or `STORAGE_QUOTA_UNAVAILABLE` (the object is kept).
   */
  @Observed('upload_session_confirm', { confirmedBytes })
  async confirm(request: ConfirmUploadRequest): Promise<ConfirmedUpload> {
    assertCleanRoot()
    const given = readOnce(request, ['scope', 'actor', 'key', 'expected', 'abortSignal'])
    this.assertConfigured()
    const trail = this.trail('storage.upload.confirm', given.actor)
    const prepare = (): Checked & { expected: ExpectedUpload } => {
      const object = this.objectIn(trail, this.prefixOf(trail, given.scope), given.key)
      const expected = this.expectedOf(trail, given.expected)
      return { ...object, ...this.boundsOf('confirm', object.key, given.abortSignal), expected }
    }
    return await verdictOf(
      audited(
        trail,
        () => given.abortSignal,
        prepare,
        async (upload) => await verdictOf(this.settle(upload))
      )
    )
  }

  /**
   * Ends an unfinished multipart upload and drops its parts. An upload that does not exist succeeds.
   *
   * @param request - Scope, actor, key and upload id.
   */
  @Observed('upload_session_abort')
  async abort(request: AbortUploadRequest): Promise<void> {
    assertCleanRoot()
    const given = readOnce(request, ['scope', 'actor', 'key', 'uploadId', 'abortSignal'])
    this.assertConfigured()
    const trail = this.trail('storage.upload.abort', given.actor)
    const prepare = (): Checked & { uploadId: string } => {
      const object = this.objectIn(trail, this.prefixOf(trail, given.scope), given.key)
      const uploadId = readUploadId(given.uploadId)
      return { ...object, ...this.boundsOf('abort', object.key, given.abortSignal), uploadId }
    }
    await verdictOf(
      audited(
        trail,
        () => given.abortSignal,
        prepare,
        async (upload) => {
          await verdictOf(drop(this.s3Provider.getClient(), upload, upload.uploadId))
        }
      )
    )
  }

  /**
   * Deletes one object of the scope.
   *
   * @param request - Scope, actor and key.
   * @returns `missing` when there was no object; that is audited like a removal.
   */
  @Observed('upload_session_remove')
  async remove(request: RemoveObjectRequest): Promise<RemoveObjectResult> {
    assertCleanRoot()
    const given = readOnce(request, ['scope', 'actor', 'key', 'abortSignal'])
    this.assertConfigured()
    const trail = this.trail('storage.object.remove', given.actor)
    const prepare = (): Checked => {
      const object = this.objectIn(trail, this.prefixOf(trail, given.scope), given.key)
      return { ...object, ...this.boundsOf('remove', object.key, given.abortSignal) }
    }
    return await verdictOf(
      audited(
        trail,
        () => given.abortSignal,
        prepare,
        async (object): Promise<RemoveObjectResult> => {
          if ((await verdictOf(lookUp(this.s3Provider.getClient(), object))) === undefined)
            return { status: 'missing' }
          const command = new DeleteObjectCommand({ Bucket: object.bucket, Key: object.finalKey })
          const client = this.s3Provider.getClient()
          await verdictOf(
            ask(() => client.send(command, sendOptions(object.deadline.signal)), object)
          )
          return { status: 'removed' }
        }
      )
    )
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
      throw deadline.failure(() => uploadFailure(error, details))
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

  private trail(action: UploadAuditAction, actor: unknown): AuditTrail {
    const context = { sink: this.sink, logger: this.logger, timeoutMs: this.options.timeoutMs }
    return new AuditTrail(context, action, readActor(actor))
  }

  /** The scope's prefix, which is the audit target until a key is accepted. */
  private prefixOf(trail: AuditTrail, scope: unknown): string {
    const prefix = readScope(scope)
    trail.target = prefix
    return prefix
  }

  private objectIn(trail: AuditTrail, prefix: string, key: unknown): ScopedObject {
    const finalKey = this.scopedKey(prefix, key)
    trail.target = key as string
    return { prefix, key: key as string, finalKey }
  }

  private expectedOf(trail: AuditTrail, expected: unknown): ExpectedUpload {
    const checked = readExpected(expected, this.core)
    trail.sizeBytes = checked.sizeBytes
    return checked
  }

  /** Starts the deadline of the provider requests of one call. */
  private boundsOf(operation: string, key: unknown, signal: unknown): Call {
    assertAbortSignal(signal)
    const caller = (signal ?? undefined) as AbortSignal | undefined
    const bucket = resolveBucket(undefined, this.core.bucket)
    const details = callDetails(operation, { key })
    const deadline = startDeadline(this.options.timeoutMs, caller, details)
    return { bucket, details, deadline }
  }

  private signing(bucket: string, key: string, uploadId: string, sizeBytes: number): PartSigning {
    const { partSizeBytes } = this.core.multipart
    const ttlSeconds = this.options.uploadTtlSeconds
    return { bucket, key, uploadId, sizeBytes, partSizeBytes, ttlSeconds }
  }

  private async signed(
    signing: PartSigning,
    numbers: readonly number[],
    call: Call
  ): Promise<SignPartsResult['parts']> {
    const client = this.s3Provider.getClient()
    const parts = ask(
      async () =>
        await verdictOf(
          abortable(presignParts(client, signing, numbers), call.deadline.signal, call.details)
        ),
      call
    )
    return (await verdictOf(parts)) as SignPartsResult['parts']
  }

  private async planPut(
    file: Checked & { contentType: string; sizeBytes: number }
  ): Promise<UploadPlan> {
    const client = this.s3Provider.getClient()
    const ttl = this.options.uploadTtlSeconds
    const expiresAt = expiryOf(ttl)
    const target = { bucket: file.bucket, key: file.finalKey }
    const answer = ask(
      async () =>
        await verdictOf(
          abortable(
            presignPut(
              client,
              this.core,
              target,
              file,
              ttl,
              this.options.abandonedCleanup !== undefined
            ),
            file.deadline.signal,
            file.details
          )
        ),
      file
    )
    const { url, requiredHeaders } = (await verdictOf(answer)) as Awaited<
      ReturnType<typeof presignPut>
    >
    return { kind: 'single', key: file.key, url, method: 'PUT', requiredHeaders, expiresAt }
  }

  /** Opens a multipart upload and signs its first parts; an upload that cannot be planned is dropped. */
  private async planParts(
    file: Checked & { contentType: string; sizeBytes: number }
  ): Promise<UploadPlan> {
    const uploadId = await verdictOf(openUpload(this.s3Provider.getClient(), this.core, file))
    const { partSizeBytes, queueSize } = this.core.multipart
    const partCount = partCountOf(file.sizeBytes, partSizeBytes)
    const signing = this.signing(file.bucket, file.finalKey, uploadId, file.sizeBytes)
    const expiresAt = expiryOf(signing.ttlSeconds)
    const first = mathMin(partCount, this.options.maxPartsPerRequest)
    const numbers = arrayFrom({ length: first }, (_, at) => at + 1)
    let parts: SignPartsResult['parts']
    try {
      parts = await verdictOf(this.signed(signing, numbers, file))
    } catch (error) {
      return await verdictOf(this.discard(file, error, uploadId))
    }
    return {
      kind: 'multipart',
      key: file.key,
      uploadId,
      partSizeBytes,
      partCount,
      parallelism: queueSize,
      parts,
      expiresAt
    }
  }

  private async assertQuota(
    object: Checked,
    sizeBytes: number,
    phase: 'begin' | 'confirm'
  ): Promise<void> {
    const request = { scope: { prefix: object.prefix }, key: object.key, sizeBytes, phase }
    const refusal = await verdictOf(quotaRefusal(this.options.quota, request, object.deadline))
    if (refusal !== undefined) throw refusal
  }

  /** Accepts the object, then ends its eligibility for the cleanup of unconfirmed uploads. */
  private async settle(upload: Checked & { expected: ExpectedUpload }): Promise<ConfirmedUpload> {
    const stored = await verdictOf(this.accept(upload, upload.expected))
    if (this.options.abandonedCleanup !== undefined) {
      await verdictOf(clearPendingTag(this.s3Provider.getClient(), upload))
    }
    return stored
  }

  /** The stored object, once it is what was declared and within the quota; otherwise it is deleted. */
  private async accept(object: Checked, expected: ExpectedUpload): Promise<ConfirmedUpload> {
    const stored = await verdictOf(lookUp(this.s3Provider.getClient(), object))
    if (stored === undefined) {
      throw new StorageException(
        STORAGE_ERROR_CODES.STORAGE_OBJECT_NOT_FOUND,
        undefined,
        object.details
      )
    }
    const reason = differenceOf(stored, expected)
    if (reason !== undefined) {
      return await verdictOf(this.discard(object, mismatch(object.key, reason)))
    }
    try {
      await verdictOf(this.assertQuota(object, stored.sizeBytes, 'confirm'))
    } catch (error) {
      const exceeded = STORAGE_ERROR_CODES.STORAGE_QUOTA_EXCEEDED
      if (!(error instanceof StorageException) || error.code !== exceeded) throw error
      return await verdictOf(this.discard(object, error))
    }
    return { key: object.key, ...stored }
  }

  /**
   * Removes what a refused upload left, on a deadline of its own so that the caller's abort does not
   * cut it, and throws the refusal. A removal that fails is logged and reported in the refusal.
   */
  private async discard(object: Checked, refusal: unknown, uploadId?: string): Promise<never> {
    try {
      await verdictOf(this.removeRefused(object.bucket, object.finalKey, uploadId))
    } catch (cleanupError) {
      emit(this.logger, 'warn', {
        event: STORAGE_LOG_EVENTS.uploadCleanupFailed,
        message: 'A refused upload is still stored',
        storedKey: escapeForLog(object.finalKey),
        cleanupFailure: describeCleanupFailure(cleanupError)
      })
      throw withCleanupFailure(refusal, { key: object.key }, cleanupError)
    }
    throw refusal
  }

  @Observed('upload_session_cleanup')
  private async removeRefused(
    bucket: string,
    finalKey: string,
    uploadId: string | undefined
  ): Promise<void> {
    const client = this.s3Provider.getClient()
    const options = sendOptions(AbortSignal.timeout(CLEANUP_DEADLINE_MS))
    const target = { Bucket: bucket, Key: finalKey }
    try {
      await verdictOf(
        uploadId === undefined
          ? client.send(new DeleteObjectCommand(target), options)
          : client.send(new AbortMultipartUploadCommand({ ...target, UploadId: uploadId }), options)
      )
    } catch (error) {
      throw mapAwsError(error, callDetails('cleanup', {}))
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
