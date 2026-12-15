/**
 * @fileoverview What the provider says of an uploaded object, compared with what was declared.
 * @layer uploads
 */
import { STORAGE_ERROR_CODES } from '../shared/constants/error-codes.constants'
import { StorageException } from '../server/errors/storage-exception'
import { readField } from '../server/utils/read-once'
import type { ExpectedUpload } from './interfaces/upload-write.interface'

/** The fields of a `HeadObject` answer an upload is judged by. */
export interface StoredObject {
  readonly sizeBytes: number
  readonly contentType: string
  readonly etag: string
  readonly storedAt: string
}

/** Why a stored object, or the list of its parts, is refused. */
export type MismatchReason = 'size' | 'content-type' | 'parts'

/** The refusal of an upload that is not what was declared. */
export function mismatch(key: string, reason: MismatchReason): StorageException {
  return new StorageException(STORAGE_ERROR_CODES.STORAGE_UPLOAD_MISMATCH, undefined, {
    key,
    reason
  })
}

/**
 * Reads a `HeadObject` answer.
 *
 * @throws StorageException `STORAGE_PROVIDER_ERROR` when the answer lacks what it must hold.
 */
export function toStoredObject(answer: unknown, details: Record<string, unknown>): StoredObject {
  const source = answer as object
  const sizeBytes = readField(source, 'ContentLength')
  const contentType = readField(source, 'ContentType')
  const etag = readField(source, 'ETag')
  const modified = readField(source, 'LastModified')
  if (typeof sizeBytes !== 'number' || typeof etag !== 'string' || !(modified instanceof Date)) {
    throw new StorageException(STORAGE_ERROR_CODES.STORAGE_PROVIDER_ERROR, undefined, details)
  }
  return {
    sizeBytes,
    contentType: typeof contentType === 'string' ? contentType : '',
    etag,
    storedAt: modified.toISOString()
  }
}

/** How a stored object differs from what was declared; `undefined` when it does not. */
export function differenceOf(
  stored: StoredObject,
  expected: ExpectedUpload
): MismatchReason | undefined {
  if (stored.sizeBytes !== expected.sizeBytes) return 'size'
  return stored.contentType === expected.contentType ? undefined : 'content-type'
}
