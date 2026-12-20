/**
 * @fileoverview The projection of a provider lifecycle rule to a row: expiration by days or date,
 * the actions of one rule, a prefix on the filter, on `And` or on the rule, tag-only and tagged
 * filters, a disabled rule, and the invariant that tag keys and values never reach the result.
 * @layer admin
 */
import type { BucketLifecycleRuleView } from '../server/interfaces/lifecycle-options.interface'
import { summarizeRule } from './lifecycle-summary'

const rule = (extra: Partial<BucketLifecycleRuleView>): BucketLifecycleRuleView => ({
  ID: 'r',
  Status: 'Enabled',
  ...extra
})

describe('summarizeRule', () => {
  it('reads an expiration by days with a prefix filter', () => {
    expect(summarizeRule(rule({ Filter: { Prefix: 'tmp/' }, Expiration: { Days: 7 } }))).toEqual({
      id: 'r',
      prefix: 'tmp/',
      isEnabled: true,
      isOutsideKeyPrefix: false,
      hasTagFilter: false,
      hasSizeFilter: false,
      actions: [{ kind: 'expire', days: 7, date: null }]
    })
  })

  it('reads an expiration by date', () => {
    const summary = summarizeRule(
      rule({ Expiration: { Date: new Date('2030-01-02T00:00:00.000Z') } })
    )
    expect(summary.actions).toEqual([
      { kind: 'expire', days: null, date: '2030-01-02T00:00:00.000Z' }
    ])
    expect(summary.prefix).toBeNull()
  })

  it('reads a date the provider sent as a string', () => {
    const summary = summarizeRule(rule({ Transitions: [{ Date: '2030-01-02' as never }] }))
    expect(summary.actions).toEqual([
      { kind: 'transition', days: null, date: '2030-01-02', storageClass: null }
    ])
  })

  it('returns every action of one rule in the documented order', () => {
    const summary = summarizeRule(
      rule({
        Transitions: [{ Days: 30, StorageClass: 'GLACIER' }],
        AbortIncompleteMultipartUpload: { DaysAfterInitiation: 2 },
        NoncurrentVersionExpiration: { NoncurrentDays: 9 },
        Expiration: { Days: 90 }
      })
    )
    expect(summary.actions).toEqual([
      { kind: 'expire', days: 90, date: null },
      { kind: 'expire_noncurrent', days: 9 },
      { kind: 'abort_incomplete_multipart', days: 2 },
      { kind: 'transition', days: 30, date: null, storageClass: 'GLACIER' }
    ])
  })

  it('names the removal of an expired delete marker', () => {
    expect(
      summarizeRule(rule({ Expiration: { ExpiredObjectDeleteMarker: true } })).actions
    ).toEqual([{ kind: 'remove_expired_delete_marker' }])
  })

  it('keeps an action this build does not name as other, and the rule', () => {
    const summary = summarizeRule(
      rule({ NoncurrentVersionTransitions: [{ NoncurrentDays: 1, StorageClass: 'GLACIER' }] })
    )
    expect(summary.actions).toEqual([{ kind: 'other' }])
  })

  it('reads a tag-only rule without prefix and never returns the tag', () => {
    const summary = summarizeRule(
      rule({
        Filter: { Tag: { Key: 'SECRET-KEY', Value: 'SECRET-VALUE' } },
        Expiration: { Days: 1 }
      })
    )
    expect(summary.prefix).toBeNull()
    expect(summary.hasTagFilter).toBe(true)
    expect(JSON.stringify(summary)).not.toContain('SECRET')
  })

  it('reads a prefix and tags inside And', () => {
    const summary = summarizeRule(
      rule({
        Filter: { And: { Prefix: 'a/', Tags: [{ Key: 'k', Value: 'v' }], ObjectSizeLessThan: 5 } }
      })
    )
    expect(summary.prefix).toBe('a/')
    expect(summary.hasTagFilter).toBe(true)
    expect(summary.hasSizeFilter).toBe(true)
  })

  it('does not call an And without tags a tag filter', () => {
    const summary = summarizeRule(rule({ Filter: { And: { Prefix: 'a/', Tags: [] } } }))
    expect(summary.hasTagFilter).toBe(false)
  })

  it.each([
    [{ ObjectSizeGreaterThan: 1 }],
    [{ ObjectSizeLessThan: 1 }],
    [{ And: { ObjectSizeGreaterThan: 1 } }]
  ])('sees a size filter %j', (filter) => {
    expect(summarizeRule(rule({ Filter: filter })).hasSizeFilter).toBe(true)
  })

  it('reads the deprecated rule-level prefix', () => {
    expect(summarizeRule({ ID: 'old', Status: 'Enabled', Prefix: 'legacy/' } as never).prefix).toBe(
      'legacy/'
    )
  })

  it('ignores a rule-level prefix that is not text', () => {
    expect(summarizeRule({ ID: 'old', Status: 'Enabled', Prefix: 7 } as never).prefix).toBeNull()
  })

  it('returns a disabled rule, flagged, and an id even when the provider sent none', () => {
    const summary = summarizeRule({ Status: 'Disabled', isOutsideKeyPrefix: true })
    expect(summary).toMatchObject({ id: '', isEnabled: false, isOutsideKeyPrefix: true })
  })

  it('freezes the row and its actions', () => {
    const summary = summarizeRule(rule({ Expiration: { Days: 1 } }))
    expect(Object.isFrozen(summary)).toBe(true)
    expect(Object.isFrozen(summary.actions)).toBe(true)
  })
})
