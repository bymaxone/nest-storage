/**
 * @fileoverview Checks of the caller's own values other than the scope and the key. A refusal names the
 * field and never repeats the value.
 * @layer uploads
 */
import { STORAGE_ERROR_CODES } from '../shared/constants/error-codes.constants'
import { StorageException } from '../server/errors/storage-exception'
import { numberIsInteger, toNumber, toText } from '../server/utils/prototype-guard'

const MAX_FILE_NAME_LENGTH = 255
const MAX_UPLOAD_ID_LENGTH = 2048
const MAX_CONTINUATION_LENGTH = 4096

/** The highest part number S3 gives. */
export const MAX_PART_NUMBER = 10_000

const PART_NUMBER_TEXT = /^[1-9]\d{0,4}$/

/** A validation error naming `field` and what it must be. */
function refused(field: string, needs: string): StorageException {
  return new StorageException(STORAGE_ERROR_CODES.STORAGE_VALIDATION_FAILED, undefined, {
    field,
    reason: `${field} must be ${needs}`
  })
}

/** A string of 1 to `max` characters. */
function text(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > max) {
    throw refused(field, `a string of 1 to ${toText(max)} characters`)
  }
  return value
}

/**
 * The file name to offer, when one is given.
 *
 * @throws StorageException `STORAGE_VALIDATION_FAILED` naming `fileName`.
 */
export function readFileName(value: unknown): string | undefined {
  return value === undefined ? undefined : text(value, 'fileName', MAX_FILE_NAME_LENGTH)
}

/**
 * The disposition of a download; `attachment` when none is given.
 *
 * @throws StorageException `STORAGE_VALIDATION_FAILED` naming `disposition`.
 */
export function readDisposition(value: unknown): 'attachment' | 'inline' {
  if (value === undefined) return 'attachment'
  if (value !== 'attachment' && value !== 'inline') {
    throw refused('disposition', "'attachment' or 'inline'")
  }
  return value
}

/**
 * The lifetime of a download URL. A value outside the bound is refused, never lowered.
 *
 * @throws StorageException `STORAGE_SIGNED_URL_TTL_INVALID`.
 */
export function readTtlSeconds(value: unknown, fallback: number, longest: number): number {
  if (value === undefined) return fallback
  if (!numberIsInteger(value) || (value as number) < 1 || (value as number) > longest) {
    throw new StorageException(STORAGE_ERROR_CODES.STORAGE_SIGNED_URL_TTL_INVALID, undefined, {
      reason: `ttlSeconds must be a whole number from 1 to ${toText(longest)}`
    })
  }
  return value as number
}

/**
 * The id of an unfinished upload.
 *
 * @throws StorageException `STORAGE_VALIDATION_FAILED` naming `uploadId`.
 */
export function readUploadId(value: unknown): string {
  return text(value, 'uploadId', MAX_UPLOAD_ID_LENGTH)
}

/** A part number written as text, from 1 to {@link MAX_PART_NUMBER}; `undefined` when it is not one. */
export function partNumberOf(value: unknown): number | undefined {
  if (typeof value !== 'string' || !PART_NUMBER_TEXT.test(value)) return undefined
  const number = toNumber(value)
  return number <= MAX_PART_NUMBER ? number : undefined
}

/**
 * The cursor of a page of parts, which is the part number the page starts after.
 *
 * @throws StorageException `STORAGE_VALIDATION_FAILED` naming `cursor`.
 */
export function readPartsCursor(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (partNumberOf(value) === undefined) throw refused('cursor', 'the nextCursor of a page before')
  return value as string
}

/**
 * The cursor of a measurement, which is the provider's continuation token.
 *
 * @throws StorageException `STORAGE_VALIDATION_FAILED` naming `cursor`.
 */
export function readUsageCursor(value: unknown): string | undefined {
  return value === undefined ? undefined : text(value, 'cursor', MAX_CONTINUATION_LENGTH)
}
