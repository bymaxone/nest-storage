/**
 * @fileoverview Requests, results and host contracts of the writing half of an upload session.
 * @layer uploads/interfaces
 */
import type { UploadedPart, UploadScope } from './upload-session.interface'

/** Who asked for an action, taken by the host from its verified authentication. Never from client input. */
export interface UploadActor {
  /** 1 to 200 printable characters. */
  readonly id: string
  /** 1 to 200 printable characters, when the host has planes. */
  readonly plane?: string
  /** 1 to 200 printable characters, when the host has tenants. Only recorded. */
  readonly tenantId?: string
}

/** The actions the audit sink hears of. */
export type UploadAuditAction =
  | 'storage.upload.begin'
  | 'storage.upload.complete'
  | 'storage.upload.confirm'
  | 'storage.upload.abort'
  | 'storage.object.remove'

/** One audit record. It holds no URL, credential or content. */
export interface UploadAuditEvent {
  readonly action: UploadAuditAction
  readonly actor: UploadActor
  /** The object key; the scope prefix when the call was refused before a key was accepted; empty when the scope was refused. */
  readonly target: string
  readonly outcome: 'requested' | 'succeeded' | 'failed'
  /** ISO 8601. */
  readonly at: string
  /** The error code of a `failed` record; the size in bytes where one is known. */
  readonly details?: { readonly code?: string; readonly sizeBytes?: number }
}

/**
 * The host's audit log, provided under `BYMAX_STORAGE_UPLOADS_AUDIT_SINK`. The `requested` record is
 * written before the action, and a write that fails or outlasts `timeoutMs` refuses the action.
 */
export interface IUploadAuditSink {
  record(event: UploadAuditEvent): void | Promise<void>
}

/** What a quota check is asked. */
export interface UploadQuotaRequest {
  readonly scope: UploadScope
  /** The key being uploaded. */
  readonly key: string
  readonly sizeBytes: number
  /**
   * `begin` before anything is uploaded; `confirm` once the object exists. At `confirm` answer `ok` for
   * a key already counted: a refusal deletes the object.
   */
  readonly phase: 'begin' | 'confirm'
}

/** The answer of a quota check. */
export type UploadQuotaAnswer = { ok: true } | { ok: false; usedBytes: number; limitBytes: number }

/** The host's quota rule. It is checked, not reserved. */
export interface IUploadQuotaPolicy {
  check(request: UploadQuotaRequest): UploadQuotaAnswer | Promise<UploadQuotaAnswer>
}

/** What the uploaded object must turn out to be, taken from the server's own record of `begin`. */
export interface ExpectedUpload {
  contentType: string
  sizeBytes: number
}

/** Request of `begin`. */
export interface BeginUploadRequest {
  scope: UploadScope
  actor: UploadActor
  contentType: string
  sizeBytes: number
  abortSignal?: AbortSignal
}

/** The URL of one part of a multipart upload. A secret; never log it. */
export interface SignedPart {
  partNumber: number
  url: string
  /** The exact number of bytes the URL accepts. */
  sizeBytes: number
}

/** How to send the file. Its URLs are secrets; never log them. */
export type UploadPlan =
  | {
      kind: 'single'
      key: string
      url: string
      method: 'PUT'
      /** Send these headers as they are. A browser sets `Content-Length` itself. */
      requiredHeaders: Record<string, string>
      expiresAt: string
    }
  | {
      kind: 'multipart'
      key: string
      uploadId: string
      partSizeBytes: number
      partCount: number
      /** Parts to send at once. */
      parallelism: number
      /** The first `maxPartsPerRequest` parts; ask `signParts` for the rest. */
      parts: SignedPart[]
      expiresAt: string
    }

/** Request of `signParts`. */
export interface SignPartsRequest {
  scope: UploadScope
  key: string
  uploadId: string
  partNumbers: number[]
  /** The size of the whole file, as given to `begin`. */
  sizeBytes: number
  abortSignal?: AbortSignal
}

/** Result of `signParts`. */
export interface SignPartsResult {
  parts: SignedPart[]
  expiresAt: string
}

/** Request of `complete`. */
export interface CompleteUploadRequest {
  scope: UploadScope
  actor: UploadActor
  key: string
  uploadId: string
  /** Every part, in ascending order, with the ETag its upload answered. */
  parts: Pick<UploadedPart, 'partNumber' | 'etag'>[]
  expected: ExpectedUpload
  abortSignal?: AbortSignal
}

/** Request of `confirm`. */
export interface ConfirmUploadRequest {
  scope: UploadScope
  actor: UploadActor
  key: string
  expected: ExpectedUpload
  abortSignal?: AbortSignal
}

/** An object the provider holds and that matches what was declared. */
export interface ConfirmedUpload {
  key: string
  sizeBytes: number
  contentType: string
  etag: string
  /** The provider's last-modified time, ISO 8601. */
  storedAt: string
}

/** Request of `abort`. */
export interface AbortUploadRequest {
  scope: UploadScope
  actor: UploadActor
  key: string
  uploadId: string
  abortSignal?: AbortSignal
}

/** Request of `remove`. */
export interface RemoveObjectRequest {
  scope: UploadScope
  actor: UploadActor
  key: string
  abortSignal?: AbortSignal
}

/** Result of `remove`. */
export interface RemoveObjectResult {
  status: 'removed' | 'missing'
}
