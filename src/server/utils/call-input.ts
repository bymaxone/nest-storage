/**
 * @fileoverview The per-call inputs that are checked for their kind before they are used: the target
 * bucket and the abort signal. A value of the wrong kind is refused with a typed error that names the
 * field and nothing of the value, before any request, so it can neither reach the SDK (which would put
 * it in its own error message) nor a log line.
 * @layer server/utils
 */
import { StorageException } from '../errors/storage-exception'
import { STORAGE_ERROR_CODES } from '../../shared/constants/error-codes.constants'

// Given an already aborted source first, `AbortSignal.any` still checks the kind of the next one and
// registers nothing on it.
const ABORTED_SIGNAL = AbortSignal.abort()

/** A validation error that names `field` and the kind of value it needs; the value itself is never read. */
function wrongKind(field: string, needs: string): StorageException {
  return new StorageException(STORAGE_ERROR_CODES.STORAGE_VALIDATION_FAILED, undefined, {
    field,
    reason: `${field} must be ${needs}`
  })
}

/**
 * Resolves the bucket a call targets: the per-call override when there is one, else the module default.
 *
 * @param perCall - The caller's `bucket`, whatever it is; `undefined` and `null` mean "not given".
 * @param moduleDefault - The module's configured bucket, possibly empty.
 * @returns The bucket name.
 * @throws StorageException `STORAGE_VALIDATION_FAILED` naming `bucket` when the override is not a string.
 * @throws StorageException `STORAGE_BUCKET_UNDEFINED` when no non-empty bucket is left.
 */
export function resolveBucket(perCall: unknown, moduleDefault: string): string {
  if (perCall !== undefined && perCall !== null && typeof perCall !== 'string') {
    throw wrongKind('bucket', 'a string')
  }
  const bucket = perCall ?? moduleDefault
  if (!bucket) {
    throw new StorageException(STORAGE_ERROR_CODES.STORAGE_BUCKET_UNDEFINED)
  }
  return bucket
}

/**
 * Throws unless `signal` is absent or a real `AbortSignal`. A look-alike is refused: `AbortSignal.any`
 * rejects it with a raw `TypeError`, and the SDK names a value it cannot use in its message.
 *
 * @param signal - The caller's `abortSignal`, whatever it is; `undefined` and `null` mean "none".
 * @throws StorageException `STORAGE_VALIDATION_FAILED` naming `abortSignal`.
 */
export function assertAbortSignal(signal: unknown): void {
  if (signal === undefined || signal === null) return
  if (!isUsableSignal(signal)) {
    throw wrongKind('abortSignal', 'an AbortSignal')
  }
}

/** Whether the engine takes `signal` as an `AbortSignal` and it still has what the library reads. */
function isUsableSignal(signal: unknown): boolean {
  try {
    AbortSignal.any([ABORTED_SIGNAL, signal as AbortSignal])
    const { aborted, addEventListener } = signal as {
      aborted?: unknown
      addEventListener?: unknown
    }
    return typeof aborted === 'boolean' && typeof addEventListener === 'function'
  } catch {
    return false
  }
}
