/**
 * @fileoverview Asks the host's quota rule. A rule that fails, or answers something else than it may,
 * refuses the call.
 * @layer uploads
 */
import { STORAGE_ERROR_CODES } from '../shared/constants/error-codes.constants'
import { StorageException } from '../server/errors/storage-exception'
import { abortable } from '../server/utils/abort-support'
import { numberIsFinite } from '../server/utils/prototype-guard'
import { readField } from '../server/utils/read-once'
import { verdictOf } from '../server/utils/settle-or-cut'
import type { CallDeadline } from './call-deadline'
import type { IUploadQuotaPolicy, UploadQuotaRequest } from './interfaces/upload-write.interface'

function unavailable(cause?: unknown): StorageException {
  return new StorageException(
    STORAGE_ERROR_CODES.STORAGE_QUOTA_UNAVAILABLE,
    undefined,
    {},
    undefined,
    cause
  )
}

/** Whether `error` is the unavailable verdict that `refusalOf` raised for a malformed answer. */
function ownVerdict(error: unknown): error is StorageException {
  return (
    error instanceof StorageException &&
    error.code === STORAGE_ERROR_CODES.STORAGE_QUOTA_UNAVAILABLE
  )
}

/** The refusal an answer stands for; `undefined` when it allows the upload. */
function refusalOf(answer: unknown): StorageException | undefined {
  if (typeof answer !== 'object' || answer === null) throw unavailable()
  const ok = readField(answer, 'ok')
  if (ok === true) return undefined
  const usedBytes = readField(answer, 'usedBytes')
  const limitBytes = readField(answer, 'limitBytes')
  if (ok !== false || !numberIsFinite(usedBytes) || !numberIsFinite(limitBytes)) {
    throw unavailable()
  }
  return new StorageException(STORAGE_ERROR_CODES.STORAGE_QUOTA_EXCEEDED, undefined, {
    usedBytes,
    limitBytes
  })
}

/**
 * Asks the quota rule, when there is one.
 *
 * @returns The refusal to throw, or `undefined` when the upload is allowed.
 * @throws StorageException `STORAGE_QUOTA_UNAVAILABLE`, `STORAGE_REQUEST_ABORTED` or
 * `STORAGE_TIMEOUT`.
 */
export async function quotaRefusal(
  policy: IUploadQuotaPolicy | undefined,
  request: UploadQuotaRequest,
  deadline: CallDeadline
): Promise<StorageException | undefined> {
  if (policy === undefined) return undefined
  try {
    // A rule that throws at once rejects this promise like one that rejects later.
    const asked = (async (): Promise<unknown> => await verdictOf(policy.check(request)))()
    return refusalOf(await verdictOf(abortable(asked, deadline.signal, {})))
  } catch (error) {
    // Whatever the rule throws, even a refusal code of the module's own, means it did not answer.
    // Only the answer's own malformed verdict, already unavailable, passes as it is.
    throw deadline.failure(() => (ownVerdict(error) ? error : unavailable(error)))
  }
}
