/**
 * @fileoverview The lifecycle rule that expires single-`PUT` uploads the host never confirmed.
 * @layer uploads
 */
import type { BucketLifecycleRule } from '../server/interfaces/lifecycle-options.interface'
import { objectFreeze } from '../server/utils/prototype-guard'
import type { AbandonedCleanupOptions } from './interfaces/uploads-options.interface'
import { resolveAbandonedCleanup } from './resolve-uploads-options'
import { PENDING_TAG_FILTER } from './uploads.constants'

/**
 * Builds the lifecycle rule that expires an object still tagged as unconfirmed. It takes the very
 * options the module is configured with and applies the same validation.
 *
 * @param options - The `abandonedCleanup` options of the uploads module.
 * @param input - The rule id and the key prefix the module writes under (its `keyPrefix`, or empty).
 * @returns A rule for `PutBucketLifecycleConfiguration`; the host installs it, the module never does.
 * @throws StorageException `STORAGE_INVALID_CONFIG` when the options are refused at boot.
 * @example
 *   const rule = abandonedUploadRule(
 *     { provider: 'aws-s3', expireAfterDays: 3 },
 *     { id: 'abandoned-uploads', prefix: 'tenant-a/' }
 *   )
 */
export function abandonedUploadRule(
  options: AbandonedCleanupOptions,
  input: { id: string; prefix: string; uploadTtlSeconds?: number }
): BucketLifecycleRule {
  const resolved = resolveAbandonedCleanup(options, input.uploadTtlSeconds)
  return objectFreeze({
    ID: input.id,
    Status: 'Enabled',
    Filter: { And: { Prefix: input.prefix, Tags: [{ ...PENDING_TAG_FILTER }] } },
    Expiration: { Days: resolved.expireAfterDays }
  })
}
