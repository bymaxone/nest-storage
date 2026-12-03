/**
 * @fileoverview Pins the runtime surface of the `./observability` barrel, so a re-export that is dropped,
 * added or pointed at another value fails here and the barrel is measured like any other file.
 * @layer observability
 */
import * as barrel from './index'
import { METRICS_CONTRIBUTOR_METADATA, StorageMetrics } from './storage-metrics'
import {
  HEALTH_INDICATOR_METADATA,
  STORAGE_HEALTH_CACHE_MS,
  STORAGE_HEALTH_INDICATOR_NAME,
  STORAGE_HEALTH_TIMEOUT_MS,
  StorageHealthIndicator
} from './storage-health'

describe('observability barrel', () => {
  it('exports exactly the published runtime names', () => {
    expect(Object.keys(barrel).sort()).toStrictEqual([
      'HEALTH_INDICATOR_METADATA',
      'METRICS_CONTRIBUTOR_METADATA',
      'STORAGE_HEALTH_CACHE_MS',
      'STORAGE_HEALTH_INDICATOR_NAME',
      'STORAGE_HEALTH_TIMEOUT_MS',
      'StorageHealthIndicator',
      'StorageMetrics'
    ])
  })

  it('re-exports each name as the very value its module defines', () => {
    // A re-export of a copy would let the two drift apart without any test noticing.
    expect(barrel.StorageMetrics).toBe(StorageMetrics)
    expect(barrel.METRICS_CONTRIBUTOR_METADATA).toBe(METRICS_CONTRIBUTOR_METADATA)
    expect(barrel.StorageHealthIndicator).toBe(StorageHealthIndicator)
    expect(barrel.HEALTH_INDICATOR_METADATA).toBe(HEALTH_INDICATOR_METADATA)
    expect(barrel.STORAGE_HEALTH_INDICATOR_NAME).toBe(STORAGE_HEALTH_INDICATOR_NAME)
    expect(barrel.STORAGE_HEALTH_TIMEOUT_MS).toBe(STORAGE_HEALTH_TIMEOUT_MS)
    expect(barrel.STORAGE_HEALTH_CACHE_MS).toBe(STORAGE_HEALTH_CACHE_MS)
  })
})
