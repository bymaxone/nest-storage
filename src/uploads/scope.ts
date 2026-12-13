/**
 * @fileoverview The one rule that keeps a caller inside its own part of the bucket: which prefixes
 * are accepted and which keys are inside one. It runs before any request to the provider.
 * @layer uploads
 */
import { STORAGE_ERROR_CODES } from '../shared/constants/error-codes.constants'
import { StorageException } from '../server/errors/storage-exception'
import { bufferByteLength } from '../server/utils/prototype-guard'
import { readField } from '../server/utils/read-once'

/** Longest scope prefix, in characters. */
const MAX_PREFIX_LENGTH = 512

/** S3's limit for a whole key, in UTF-8 bytes. */
const MAX_KEY_BYTES = 1024

const PREFIX = /^[A-Za-z0-9_-]{1,128}(?:\/[A-Za-z0-9_-]{1,128})*$/

/** A control character or a surrogate with no partner. */
const UNPRINTABLE = /[\p{Cc}\p{Cs}]/u

/** A provider or a proxy may read `\` as `/`, so both end a segment here. */
const SEPARATORS = /[/\\]/

/** The refusal of a scope that is not one; it repeats nothing of the value. */
function invalidScope(cause?: unknown): StorageException {
  return new StorageException(
    STORAGE_ERROR_CODES.STORAGE_SCOPE_INVALID,
    undefined,
    { field: 'scope' },
    undefined,
    cause
  )
}

/**
 * Reads and checks the prefix of a scope, once.
 *
 * @param scope - The caller's scope, whatever it is.
 * @returns The prefix.
 * @throws StorageException `STORAGE_SCOPE_INVALID`.
 */
export function readScope(scope: unknown): string {
  if (typeof scope !== 'object' || scope === null) throw invalidScope()
  let prefix: unknown
  try {
    prefix = readField(scope, 'prefix')
  } catch (error) {
    throw invalidScope(error)
  }
  if (typeof prefix !== 'string' || prefix.length > MAX_PREFIX_LENGTH || !PREFIX.test(prefix)) {
    throw invalidScope()
  }
  return prefix
}

/** Whether every segment of the part after the prefix names something. */
function namesSomething(rest: string): boolean {
  return !rest.split(SEPARATORS).some((part) => part === '' || part === '.' || part === '..')
}

/**
 * Checks that `key` is an object inside `prefix`: `prefix/` followed by segments none of which is
 * empty, `.` or `..`, with no control character, and short enough for the provider once the module's
 * key prefix is added.
 *
 * @param prefix - A prefix {@link readScope} accepted.
 * @param key - The caller's key, whatever it is.
 * @param keyPrefix - The module's key prefix, as it is put before every key.
 * @returns The key.
 * @throws StorageException `STORAGE_KEY_OUTSIDE_SCOPE`, the same for every reason, so that the answer
 * tells nothing about what lies outside.
 */
export function assertKeyInScope(prefix: string, key: unknown, keyPrefix: string): string {
  if (
    typeof key !== 'string' ||
    !key.startsWith(`${prefix}/`) ||
    bufferByteLength(`${keyPrefix}${key}`) > MAX_KEY_BYTES ||
    UNPRINTABLE.test(key) ||
    !namesSomething(key.slice(prefix.length + 1))
  ) {
    throw new StorageException(STORAGE_ERROR_CODES.STORAGE_KEY_OUTSIDE_SCOPE)
  }
  return key
}
