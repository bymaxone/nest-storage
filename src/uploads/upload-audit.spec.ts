/**
 * @fileoverview Specifies what the library logs when the outcome of an audited action cannot be written.
 * @layer uploads
 */
import { AuditTrail } from './upload-audit'

describe('AuditTrail', () => {
  it('logs the action and the target when the outcome record fails, and the call still resolves', async () => {
    const entries: unknown[] = []
    const logger = {
      debug: (): void => undefined,
      log: (): void => undefined,
      warn: (): void => undefined,
      error: (entry: unknown): void => {
        entries.push(entry)
      }
    }
    const sink = {
      record: jest.fn((event: { outcome: string }) =>
        event.outcome === 'requested' ? Promise.resolve() : Promise.reject(new Error('sink down'))
      )
    }
    const trail = new AuditTrail({ sink, logger, timeoutMs: 1000 }, 'storage.upload.begin', {
      id: 'actor-1'
    })
    trail.target = 'tenants/t1/file'
    await trail.requested(undefined)
    await expect(trail.succeeded()).resolves.toBeUndefined()
    expect(entries).toEqual([
      expect.objectContaining({
        message: 'The outcome of an action was not recorded',
        action: 'storage.upload.begin',
        outcome: 'succeeded',
        target: 'tenants/t1/file'
      })
    ])
  })
})
