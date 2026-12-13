/**
 * @fileoverview What a cut call ends with, and when a provider failure is mapped.
 * @layer uploads
 */
import { STORAGE_ERROR_CODES } from '../shared/constants/error-codes.constants'
import { StorageException } from '../server/errors/storage-exception'
import { startDeadline } from './call-deadline'

const mappedError = new StorageException(STORAGE_ERROR_CODES.STORAGE_PROVIDER_ERROR)

/** Waits until the deadline of `signal` has passed. */
const expiry = (signal: AbortSignal | undefined): Promise<void> =>
  new Promise((resolve) => {
    signal?.addEventListener('abort', () => {
      resolve()
    })
  })

describe('startDeadline', () => {
  it('maps the failure of a call that was not cut', () => {
    const mapped = jest.fn(() => mappedError)
    const caller = new AbortController().signal
    expect(startDeadline(1000, caller, {}).failure(mapped)).toBe(mappedError)
    expect(mapped).toHaveBeenCalledTimes(1)
    expect(startDeadline(0, undefined, {}).failure(mapped)).toBe(mappedError)
  })

  it('maps nothing when the caller aborted', () => {
    const mapped = jest.fn(() => mappedError)
    const controller = new AbortController()
    const deadline = startDeadline(0, controller.signal, {})
    controller.abort()
    expect(deadline.failure(mapped).code).toBe(STORAGE_ERROR_CODES.STORAGE_REQUEST_ABORTED)
    expect(mapped).not.toHaveBeenCalled()
  })

  it('maps nothing at the deadline, and the caller wins over it', async () => {
    const mapped = jest.fn(() => mappedError)
    const controller = new AbortController()
    const deadline = startDeadline(1, controller.signal, {})
    // The joined signal aborts once the deadline passes; the timer alone keeps no process alive.
    const keepAlive = setTimeout(() => undefined, 1000)
    await expiry(deadline.signal)
    clearTimeout(keepAlive)
    expect(deadline.failure(mapped).code).toBe(STORAGE_ERROR_CODES.STORAGE_TIMEOUT)
    controller.abort()
    expect(deadline.failure(mapped).code).toBe(STORAGE_ERROR_CODES.STORAGE_REQUEST_ABORTED)
    expect(mapped).not.toHaveBeenCalled()
  })
})
