/**
 * @fileoverview The one place that decides the shape of a lifecycle filter built around a tag.
 * @layer server/utils
 */
import type { BucketLifecycleRule } from '../interfaces/lifecycle-options.interface'

/**
 * The filter of an expiration rule that selects objects by a tag. S3 documents `And` as a logical AND
 * of two or more predicates, so a tag with no prefix to pair it with is a plain `Tag` filter.
 *
 * @param prefix - The stored prefix the rule is confined to; empty when it covers the whole bucket.
 * @param tag - The tag an object must carry.
 * @returns `{ And: { Prefix, Tags } }` for a prefix and a tag, `{ Tag }` for a tag alone.
 * @example
 *   taggedFilter('uploads/', { Key: 'k', Value: 'v' }) // { And: { Prefix: 'uploads/', Tags: [...] } }
 *   taggedFilter('', { Key: 'k', Value: 'v' }) // { Tag: { Key: 'k', Value: 'v' } }
 */
export function taggedFilter(
  prefix: string,
  tag: { Key: string; Value: string }
): BucketLifecycleRule['Filter'] {
  return prefix ? { And: { Prefix: prefix, Tags: [tag] } } : { Tag: tag }
}
