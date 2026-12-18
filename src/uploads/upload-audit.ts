/**
 * @fileoverview The record of one audited action: what is asked of the host's sink, when, and what a
 * sink that fails does to the call.
 * @layer uploads
 */
import { STORAGE_ERROR_CODES } from '../shared/constants/error-codes.constants'
import { describeCleanupFailure } from '../server/errors/scan-cleanup-error'
import { StorageException } from '../server/errors/storage-exception'
import { abortable, requestAborted } from '../server/utils/abort-support'
import { emit, type LogSink } from '../server/utils/log-event'
import { STORAGE_LOG_EVENTS } from '../server/utils/log-events'
import { escapeForLog } from '../server/utils/log-value'
import { objectFreeze } from '../server/utils/prototype-guard'
import { verdictOf } from '../server/utils/settle-or-cut'
import { startDeadline } from './call-deadline'
import type {
  IUploadAuditSink,
  UploadActor,
  UploadAuditAction,
  UploadAuditEvent
} from './interfaces/upload-write.interface'

/** What every record of one call shares. */
export interface AuditContext {
  readonly sink: IUploadAuditSink | undefined | null
  readonly logger: LogSink
  readonly timeoutMs: number
}

/** The code a `failed` record carries for what was thrown. */
function codeOf(error: unknown): string {
  return error instanceof StorageException ? error.code : 'UNKNOWN'
}

/**
 * The records of one action. `target` and `sizeBytes` are set as the call learns them.
 */
export class AuditTrail {
  target = ''
  sizeBytes: number | undefined
  private readonly sink: IUploadAuditSink

  /**
   * @param context - The sink, the logger and the deadline of a write.
   * @param action - What is being done.
   * @param actor - Who asked, already checked.
   * @throws StorageException `STORAGE_AUDIT_UNAVAILABLE` when there is no sink.
   */
  constructor(
    private readonly context: AuditContext,
    private readonly action: UploadAuditAction,
    private readonly actor: UploadActor
  ) {
    if (context.sink === undefined || context.sink === null) {
      throw new StorageException(STORAGE_ERROR_CODES.STORAGE_AUDIT_UNAVAILABLE)
    }
    this.sink = context.sink
  }

  /**
   * Writes the `requested` record, which the action waits for.
   *
   * @param signal - The caller's signal, already checked for its kind.
   * @throws StorageException `STORAGE_AUDIT_FAILED` when the sink throws, rejects or outlasts the
   * deadline; `STORAGE_REQUEST_ABORTED` when the caller aborts first.
   */
  async requested(signal: AbortSignal | undefined): Promise<void> {
    try {
      await verdictOf(this.write('requested', undefined, signal))
    } catch (error) {
      if (signal?.aborted !== true) {
        throw new StorageException(
          STORAGE_ERROR_CODES.STORAGE_AUDIT_FAILED,
          undefined,
          {},
          undefined,
          error
        )
      }
      const aborted = requestAborted(signal, {})
      await verdictOf(this.failed(aborted))
      throw aborted
    }
  }

  /** Records that the action was done. A sink that fails is logged and changes nothing. */
  async succeeded(): Promise<void> {
    await verdictOf(this.outcome('succeeded', undefined))
  }

  /** Records that the action was refused or failed. A sink that fails is logged and changes nothing. */
  async failed(error: unknown): Promise<void> {
    await verdictOf(this.outcome('failed', codeOf(error)))
  }

  private async outcome(outcome: 'succeeded' | 'failed', code: string | undefined): Promise<void> {
    try {
      await verdictOf(this.write(outcome, code, undefined))
    } catch (error) {
      emit(this.context.logger, 'error', {
        event: STORAGE_LOG_EVENTS.auditOutcomeFailed,
        message: 'The outcome of an action was not recorded',
        action: this.action,
        outcome,
        target: escapeForLog(this.target),
        cause: describeCleanupFailure(error)
      })
    }
  }

  private async write(
    outcome: UploadAuditEvent['outcome'],
    code: string | undefined,
    signal: AbortSignal | undefined
  ): Promise<void> {
    const deadline = startDeadline(this.context.timeoutMs, signal, {})
    const details = objectFreeze({
      ...(code !== undefined && { code }),
      ...(this.sizeBytes !== undefined && { sizeBytes: this.sizeBytes })
    })
    const event: UploadAuditEvent = objectFreeze({
      action: this.action,
      actor: this.actor,
      target: this.target,
      outcome,
      at: new Date().toISOString(),
      details
    })
    // A sink that throws at once rejects this promise like one that rejects later.
    const written = (async (): Promise<void> => {
      await verdictOf(this.sink.record(event))
    })()
    await verdictOf(abortable(written, deadline.signal, {}))
  }
}

/**
 * Runs one action between its records: a refusal while preparing is one `failed` record, and the
 * action starts only after `requested` was written.
 *
 * @param trail - The records of this call.
 * @param signal - The caller's signal.
 * @param prepare - Checks the request and sets the trail's target.
 * @param act - Does the action.
 * @returns What `act` answered.
 */
export async function audited<P, R>(
  trail: AuditTrail,
  signal: () => AbortSignal | undefined,
  prepare: () => P | Promise<P>,
  act: (prepared: P) => Promise<R>
): Promise<R> {
  let prepared: P
  try {
    prepared = await verdictOf(prepare())
  } catch (error) {
    await verdictOf(trail.failed(error))
    throw error
  }
  await verdictOf(trail.requested(signal()))
  let result: R
  try {
    result = await verdictOf(act(prepared))
  } catch (error) {
    await verdictOf(trail.failed(error))
    throw error
  }
  await verdictOf(trail.succeeded())
  return result
}
