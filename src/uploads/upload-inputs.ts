/**
 * @fileoverview Checks of what an upload declares: its content type, its size, its parts. A refusal
 * names the field and never repeats the value.
 * @layer uploads
 */
import {
  STORAGE_ERROR_CODES,
  type StorageErrorCode
} from '../shared/constants/error-codes.constants'
import type { ResolvedBymaxStorageOptions } from '../server/config/resolved-options'
import { StorageException } from '../server/errors/storage-exception'
import { isHeaderValue } from '../server/utils/header-value'
import { assertMimeAllowed } from '../server/utils/mime-allowed'
import {
  arrayIsArray,
  mathCeil,
  mathMin,
  MAX_SAFE_INTEGER,
  numberIsInteger,
  toText
} from '../server/utils/prototype-guard'
import { readField } from '../server/utils/read-once'
import type { ExpectedUpload } from './interfaces/upload-write.interface'
import { MAX_PART_NUMBER } from './request-inputs'
import { MAX_SINGLE_PUT_BYTES } from './uploads.constants'

const MAX_CONTENT_TYPE_LENGTH = 255
const MAX_ETAG_LENGTH = 1024

/** A part a caller says it uploaded. */
export interface GivenPart {
  readonly partNumber: number
  readonly etag: string
}

/** A validation error naming `field` and what it must be. */
function refused(
  field: string,
  needs: string,
  code: StorageErrorCode = STORAGE_ERROR_CODES.STORAGE_VALIDATION_FAILED
): StorageException {
  return new StorageException(code, undefined, { field, reason: `${field} must be ${needs}` })
}

/** A field of a caller's object; an object that cannot be read is refused under `name`. */
function fieldOf(source: unknown, key: string, name: string): unknown {
  if (typeof source !== 'object' || source === null) throw refused(name, 'an object')
  try {
    return readField(source, key)
  } catch {
    // Whatever the getter threw is the caller's own and is not repeated.
  }
  throw refused(name, 'readable')
}

/**
 * The content type of an upload, checked against the storage module's `mimeWhitelist`.
 *
 * @throws StorageException `STORAGE_VALIDATION_FAILED` or `STORAGE_MIME_NOT_ALLOWED`.
 */
export function readContentType(value: unknown, core: ResolvedBymaxStorageOptions): string {
  if (!isHeaderValue(value) || value.length === 0 || value.length > MAX_CONTENT_TYPE_LENGTH) {
    throw refused('contentType', 'a header value of 1 to 255 characters')
  }
  assertMimeAllowed(core.validation?.mimeWhitelist, value)
  return value
}

/** How many parts a file of `sizeBytes` is cut into. */
export function partCountOf(sizeBytes: number, partSizeBytes: number): number {
  return mathCeil(sizeBytes / partSizeBytes)
}

/** Whether a file of `sizeBytes` is sent in parts. */
export function isMultipartSize(sizeBytes: number, thresholdBytes: number): boolean {
  const largestSingle = mathMin(thresholdBytes, MAX_SINGLE_PUT_BYTES)
  return mathMin(sizeBytes, largestSingle) !== sizeBytes
}

/**
 * The declared size of an upload, within `maxSizeBytes` and the most parts S3 takes.
 *
 * @throws StorageException `STORAGE_VALIDATION_FAILED` or `STORAGE_SIZE_EXCEEDED`.
 */
export function readSizeBytes(value: unknown, core: ResolvedBymaxStorageOptions): number {
  if (!numberIsInteger(value) || value === 0 || mathMin(value as number, 0) !== 0) {
    throw refused('sizeBytes', 'a whole number of 1 or more')
  }
  const sizeBytes = value as number
  const maxSizeBytes = core.validation?.maxSizeBytes ?? MAX_SAFE_INTEGER
  if (mathMin(sizeBytes, maxSizeBytes) !== sizeBytes) {
    throw new StorageException(STORAGE_ERROR_CODES.STORAGE_SIZE_EXCEEDED, undefined, {
      maxSize: maxSizeBytes
    })
  }
  const { thresholdBytes, partSizeBytes } = core.multipart
  const parts = partCountOf(sizeBytes, partSizeBytes)
  if (isMultipartSize(sizeBytes, thresholdBytes) && mathMin(parts, MAX_PART_NUMBER) !== parts) {
    throw new StorageException(STORAGE_ERROR_CODES.STORAGE_SIZE_EXCEEDED, undefined, {
      reason: 'too-many-parts'
    })
  }
  return sizeBytes
}

/**
 * What the server declared at `begin`, read once.
 *
 * @throws StorageException as {@link readContentType} and {@link readSizeBytes}.
 */
export function readExpected(value: unknown, core: ResolvedBymaxStorageOptions): ExpectedUpload {
  const contentType = fieldOf(value, 'contentType', 'expected')
  const sizeBytes = fieldOf(value, 'sizeBytes', 'expected')
  return {
    contentType: readContentType(contentType, core),
    sizeBytes: readSizeBytes(sizeBytes, core)
  }
}

/** A list of 1 to `max` entries. */
function list(value: unknown, field: string, max: number, code?: StorageErrorCode): unknown[] {
  if (!arrayIsArray(value) || value.length === 0 || mathMin(value.length, max) !== value.length) {
    throw refused(field, `a list of 1 to ${toText(max)} entries`, code)
  }
  return value as unknown[]
}

/** Whether `value` is a part number from 1 to `count`. */
function isPartNumber(value: unknown, count: number): value is number {
  return (
    numberIsInteger(value) &&
    mathMin(value as number, 0) === 0 &&
    value !== 0 &&
    mathMin(value as number, count) === value
  )
}

/**
 * The part numbers to sign: each once, each a part of the file.
 *
 * @param value - The caller's list.
 * @param count - How many parts the file has.
 * @param max - The most one call signs.
 * @throws StorageException `STORAGE_INVALID_PART_COUNT`.
 */
export function readPartNumbers(value: unknown, count: number, max: number): number[] {
  const code = STORAGE_ERROR_CODES.STORAGE_INVALID_PART_COUNT
  const given = list(value, 'partNumbers', max, code)
  const numbers: number[] = []
  const seen: Record<number, true> = {}
  for (let at = 0; at < given.length; at += 1) {
    const number = given[at]
    if (!isPartNumber(number, count) || seen[number] === true) {
      throw refused('partNumbers', `distinct whole numbers from 1 to ${toText(count)}`, code)
    }
    seen[number] = true
    numbers[at] = number
  }
  return numbers
}

/** One entry of the list of uploaded parts. */
function readPart(entry: unknown): GivenPart {
  const partNumber = fieldOf(entry, 'partNumber', 'parts')
  const etag = fieldOf(entry, 'etag', 'parts')
  if (!isPartNumber(partNumber, MAX_PART_NUMBER)) throw refused('parts', 'numbered from 1')
  if (typeof etag !== 'string' || etag.length === 0 || etag.length > MAX_ETAG_LENGTH) {
    throw refused('parts', 'each given with the ETag its upload answered')
  }
  return { partNumber, etag }
}

/**
 * The parts of a multipart upload being completed, each read once.
 *
 * @throws StorageException `STORAGE_VALIDATION_FAILED` naming `parts`.
 */
export function readParts(value: unknown): GivenPart[] {
  const given = list(value, 'parts', MAX_PART_NUMBER)
  const parts: GivenPart[] = []
  for (let at = 0; at < given.length; at += 1) parts[at] = readPart(given[at])
  return parts
}

/** The size of part `partNumber` of a file: the part size, or what is left for the last one. */
export function partSizeOf(partNumber: number, sizeBytes: number, partSizeBytes: number): number {
  return mathMin(partSizeBytes, sizeBytes - (partNumber - 1) * partSizeBytes)
}
