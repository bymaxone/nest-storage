/**
 * @fileoverview Turns the outcome of `StorageService.checkBucket` into the `BucketProbe` union. A
 * latency exists only for a bucket that answered.
 * @layer admin
 */
import { STORAGE_ERROR_CODES } from '../shared/constants/error-codes.constants'
import type { StorageException } from '../server/errors/storage-exception'
import { objectFreeze } from '../server/utils/prototype-guard'
import type { BucketProbe, BucketProbeFailure } from './interfaces/admin-description.interface'

/** A failed probe. */
export function probeDown(reason: BucketProbeFailure): BucketProbe {
  return objectFreeze({ status: 'down', reason })
}

/** A probe the bucket answered, `degraded` above `degradedAboveMs`. */
export function probeAnswered(latencyMs: number, degradedAboveMs: number): BucketProbe {
  return objectFreeze({
    status: latencyMs > degradedAboveMs ? 'degraded' : 'up',
    latencyMs
  })
}

/** The HTTP status the provider answered with, when the failure carries one. */
function answeredStatus(error: StorageException): unknown {
  const body: unknown = error.getResponse()
  const details = (body as { error?: { details?: Record<string, unknown> } }).error?.details
  return details?.httpStatus
}

/**
 * @param error - What the probe failed with, a deadline of this module's own included.
 * @returns The reason the bucket did not answer.
 */
export function probeFailureOf(error: StorageException): BucketProbeFailure {
  switch (error.code) {
    case STORAGE_ERROR_CODES.STORAGE_NOT_CONFIGURED:
      return 'not_configured'
    case STORAGE_ERROR_CODES.STORAGE_BUCKET_NOT_FOUND:
      return 'not_found'
    case STORAGE_ERROR_CODES.STORAGE_BUCKET_ACCESS_DENIED:
      return 'access_denied'
    case STORAGE_ERROR_CODES.STORAGE_BUCKET_REGION_MISMATCH:
      return 'region_mismatch'
    case STORAGE_ERROR_CODES.STORAGE_TIMEOUT:
      return 'timeout'
    case STORAGE_ERROR_CODES.STORAGE_PROVIDER_ERROR:
      return answeredStatus(error) === undefined ? 'unreachable' : 'error'
    default:
      return 'error'
  }
}
