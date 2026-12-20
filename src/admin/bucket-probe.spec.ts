/**
 * @fileoverview The `up` / `degraded` boundary of a probe the bucket answered: a latency equal to
 * `degradedAboveMs` is still `up`, one above it is `degraded`.
 * @layer admin
 */
import { probeAnswered } from './bucket-probe'

describe('probeAnswered', () => {
  it('keeps a latency equal to the threshold up', () => {
    expect(probeAnswered(500, 500)).toEqual({ status: 'up', latencyMs: 500 })
  })

  it('calls a latency one above the threshold degraded', () => {
    expect(probeAnswered(501, 500)).toEqual({ status: 'degraded', latencyMs: 501 })
  })
})
