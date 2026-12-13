/**
 * @fileoverview One deadline for a whole call, joined with the caller's abort signal, and the error a
 * cut call ends with.
 * @layer uploads
 */
import { STORAGE_ERROR_CODES } from '../shared/constants/error-codes.constants'
import { StorageException } from '../server/errors/storage-exception'
import { failureOrAbort, throwIfAborted } from '../server/utils/abort-support'

/** The bounds of one call. */
export interface CallDeadline {
  /** The signal each request of the call carries; `undefined` when there is neither bound. */
  readonly signal: AbortSignal | undefined
  /**
   * What to throw for a request that failed: the caller's abort, else the deadline, else the mapped
   * error. `mapped` runs only in the last case, so a cut call logs no provider failure.
   */
  failure(mapped: () => StorageException): StorageException
}

/**
 * Starts the deadline of a call.
 *
 * @param timeoutMs - The deadline in milliseconds; `0` sets none.
 * @param caller - The caller's signal, already checked for its kind.
 * @param details - What the abort or timeout error reports about the call.
 * @returns The bounds of the call.
 * @throws StorageException `STORAGE_REQUEST_ABORTED` when the caller's signal is already aborted.
 */
export function startDeadline(
  timeoutMs: number,
  caller: AbortSignal | undefined,
  details: Record<string, unknown>
): CallDeadline {
  throwIfAborted(caller, details)
  const own = timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined
  const signal = own && caller ? AbortSignal.any([own, caller]) : (own ?? caller)
  return {
    signal,
    failure(mapped) {
      const expired = own?.aborted === true && caller?.aborted !== true
      return failureOrAbort(
        caller,
        details,
        expired
          ? new StorageException(STORAGE_ERROR_CODES.STORAGE_TIMEOUT, undefined, details)
          : mapped()
      )
    }
  }
}
