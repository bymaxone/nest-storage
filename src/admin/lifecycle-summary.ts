/**
 * @fileoverview Projects the provider's lifecycle rules, as `BucketLifecycleService.get()` returns
 * them, to the rows an operator console shows. Tag keys and values are never copied.
 * @layer admin
 */
import type { BucketLifecycleRuleView } from '../server/interfaces/lifecycle-options.interface'
import { objectFreeze, reflectGet } from '../server/utils/prototype-guard'
import type {
  LifecycleAction,
  LifecycleRuleSummary
} from './interfaces/admin-description.interface'

/** The rule-level `Prefix` AWS deprecated for `Filter`, read by key; older rules still carry it. */
const LEGACY_PREFIX_KEY = 'Prefix'

/** A number the provider sent, or `null`. */
function daysOf(value: number | undefined): number | null {
  return typeof value === 'number' ? value : null
}

/** An ISO date the provider sent (a `Date` or a string), or `null`. */
function dateOf(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString()
  return typeof value === 'string' ? value : null
}

/** The actions of one rule, in the documented order. */
function actionsOf(rule: BucketLifecycleRuleView): LifecycleAction[] {
  const actions: LifecycleAction[] = []
  if (rule.Expiration !== undefined) {
    if (rule.Expiration.ExpiredObjectDeleteMarker === true) {
      actions.push({ kind: 'remove_expired_delete_marker' })
    } else {
      actions.push({
        kind: 'expire',
        days: daysOf(rule.Expiration.Days),
        date: dateOf(rule.Expiration.Date)
      })
    }
  }
  if (rule.NoncurrentVersionExpiration !== undefined) {
    actions.push({
      kind: 'expire_noncurrent',
      days: daysOf(rule.NoncurrentVersionExpiration.NoncurrentDays)
    })
  }
  if (rule.AbortIncompleteMultipartUpload !== undefined) {
    actions.push({
      kind: 'abort_incomplete_multipart',
      days: daysOf(rule.AbortIncompleteMultipartUpload.DaysAfterInitiation)
    })
  }
  for (const transition of rule.Transitions ?? []) {
    actions.push({
      kind: 'transition',
      days: daysOf(transition.Days),
      date: dateOf(transition.Date),
      storageClass: transition.StorageClass ?? null
    })
  }
  for (const _ of rule.NoncurrentVersionTransitions ?? []) {
    actions.push({ kind: 'other' })
  }
  return actions
}

/** The prefix filter of a rule, wherever the provider stored it. */
function prefixOf(rule: BucketLifecycleRuleView): string | null {
  const filter = rule.Filter
  if (filter?.Prefix !== undefined) return filter.Prefix
  if (filter?.And?.Prefix !== undefined) return filter.And.Prefix
  const legacy = reflectGet(rule, LEGACY_PREFIX_KEY)
  return typeof legacy === 'string' ? legacy : null
}

/**
 * @param rule - One rule as `BucketLifecycleService.get()` returns it.
 * @returns The row, frozen.
 */
export function summarizeRule(rule: BucketLifecycleRuleView): LifecycleRuleSummary {
  const filter = rule.Filter
  const and = filter?.And
  return objectFreeze({
    id: rule.ID ?? '',
    prefix: prefixOf(rule),
    isEnabled: rule.Status === 'Enabled',
    isOutsideKeyPrefix: rule.isOutsideKeyPrefix === true,
    hasTagFilter: filter?.Tag !== undefined || (and?.Tags?.length ?? 0) > 0,
    hasSizeFilter:
      filter?.ObjectSizeGreaterThan !== undefined ||
      filter?.ObjectSizeLessThan !== undefined ||
      and?.ObjectSizeGreaterThan !== undefined ||
      and?.ObjectSizeLessThan !== undefined,
    actions: objectFreeze(actionsOf(rule))
  })
}
