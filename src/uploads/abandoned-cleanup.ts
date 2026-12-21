/**
 * @fileoverview The lifecycle rule that expires single-`PUT` uploads the host never confirmed.
 * @layer uploads
 */
import type {
  BucketLifecycleRule,
  ExpirationRuleInput
} from '../server/interfaces/lifecycle-options.interface'
import { taggedFilter } from '../server/utils/lifecycle-filter'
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
    Filter: taggedFilter(input.prefix, { ...PENDING_TAG_FILTER }),
    Expiration: { Days: resolved.expireAfterDays }
  })
}

/**
 * Builds the input that `BucketLifecycleService.upsert` takes to install the same rule: it merges with
 * the bucket's other rules, keeps `keyPrefix` confinement, and filters on the pending tag.
 *
 * @param options - The `abandonedCleanup` options of the uploads module.
 * @param input - The rule id and the prefix relative to the module's `keyPrefix` (empty for all of it).
 * @returns An expiration rule input carrying the pending tag.
 * @throws StorageException `STORAGE_INVALID_CONFIG` when the options are refused at boot.
 * @example
 *   await lifecycle.upsert(abandonedUploadRuleInput({ provider: 'aws-s3', expireAfterDays: 3 }, { id: 'abandoned-uploads', prefix: '' }))
 */
export function abandonedUploadRuleInput(
  options: AbandonedCleanupOptions,
  input: { id: string; prefix: string; uploadTtlSeconds?: number }
): ExpirationRuleInput {
  const resolved = resolveAbandonedCleanup(options, input.uploadTtlSeconds)
  return {
    id: input.id,
    prefix: input.prefix,
    expirationDays: resolved.expireAfterDays,
    tag: { key: PENDING_TAG_FILTER.Key, value: PENDING_TAG_FILTER.Value }
  }
}
