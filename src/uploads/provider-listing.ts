/**
 * @fileoverview Reads the provider's answers to the two listings. An answer that cannot be read is an
 * error: a part left out or a size taken for zero would be a wrong count with no sign of it.
 * @layer uploads
 */
import { STORAGE_ERROR_CODES } from '../shared/constants/error-codes.constants'
import { StorageException } from '../server/errors/storage-exception'
import { arrayIsArray, numberIsInteger } from '../server/utils/prototype-guard'
import { readOptionalField } from '../server/utils/read-once'
import type { ListPartsResult, UploadedPart } from './interfaces/upload-session.interface'
import { MAX_PART_NUMBER, partNumberOf } from './request-inputs'

/** The provider error for an answer that is not a listing. */
function unreadable(details: Record<string, unknown>): StorageException {
  return new StorageException(STORAGE_ERROR_CODES.STORAGE_PROVIDER_ERROR, undefined, {
    ...details,
    reason: 'the listing could not be read'
  })
}

/** The entries under `field`: none when the provider left it out. */
function entries(answer: unknown, field: string, details: Record<string, unknown>): unknown[] {
  const list = readOptionalField(answer, field) ?? []
  if (!arrayIsArray(list)) throw unreadable(details)
  return list
}

function isSize(value: unknown): value is number {
  return numberIsInteger(value) && (value as number) >= 0
}

function toPart(entry: unknown, details: Record<string, unknown>): UploadedPart {
  const partNumber = readOptionalField(entry, 'PartNumber')
  const etag = readOptionalField(entry, 'ETag')
  const sizeBytes = readOptionalField(entry, 'Size')
  if (
    !numberIsInteger(partNumber) ||
    (partNumber as number) < 1 ||
    (partNumber as number) > MAX_PART_NUMBER ||
    typeof etag !== 'string' ||
    etag === '' ||
    !isSize(sizeBytes)
  ) {
    throw unreadable(details)
  }
  return { partNumber: partNumber as number, etag, sizeBytes }
}

/**
 * One `ListParts` answer as a page.
 *
 * @param answer - The SDK's output.
 * @param cursor - The cursor the request carried; the next one must be further on.
 * @param details - What an error reports about the call.
 * @returns The parts and the cursor of the next page, or `null`.
 * @throws StorageException `STORAGE_PROVIDER_ERROR` for an answer that cannot be read.
 */
export function toPartsPage(
  answer: unknown,
  cursor: string | undefined,
  details: Record<string, unknown>
): ListPartsResult {
  const items = entries(answer, 'Parts', details).map((entry) => toPart(entry, details))
  if (readOptionalField(answer, 'IsTruncated') !== true) return { items, nextCursor: null }
  const next = readOptionalField(answer, 'NextPartNumberMarker')
  const number = partNumberOf(next)
  if (number === undefined || number <= (partNumberOf(cursor) ?? 0)) throw unreadable(details)
  return { items, nextCursor: next as string }
}

/** What one `ListObjectsV2` page adds to a measurement. */
export interface UsagePage {
  bytes: number
  objectCount: number
  /** The token of the next page, or `null`. */
  next: string | null
}

/**
 * Counts one `ListObjectsV2` page, taking only the keys that start with `prefix`.
 *
 * @param answer - The SDK's output.
 * @param prefix - The full prefix of the scope, ending in `/`.
 * @param token - The token the request carried; the next one must differ.
 * @param details - What an error reports about the call.
 * @throws StorageException `STORAGE_PROVIDER_ERROR` for an answer that cannot be read.
 */
export function toUsagePage(
  answer: unknown,
  prefix: string,
  token: string | undefined,
  details: Record<string, unknown>
): UsagePage {
  let bytes = 0
  let objectCount = 0
  for (const entry of entries(answer, 'Contents', details)) {
    const key = readOptionalField(entry, 'Key')
    const size = readOptionalField(entry, 'Size')
    if (typeof key !== 'string' || !isSize(size)) throw unreadable(details)
    if (key.startsWith(prefix)) {
      bytes += size
      objectCount += 1
    }
  }
  if (readOptionalField(answer, 'IsTruncated') !== true) return { bytes, objectCount, next: null }
  const next = readOptionalField(answer, 'NextContinuationToken')
  if (typeof next !== 'string' || next === '' || next === token) throw unreadable(details)
  return { bytes, objectCount, next }
}
