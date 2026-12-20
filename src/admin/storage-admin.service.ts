/**
 * @fileoverview The read-only description of the storage configuration and bucket for an operator
 * surface. It reads through `StorageService.checkBucket` and `BucketLifecycleService.get` and nothing
 * else: no write, no signature, no object.
 * @layer admin
 */
import { Inject, Injectable } from '@nestjs/common'
import { BYMAX_STORAGE_OPTIONS } from '../server/bymax-storage.constants'
import type { ResolvedBymaxStorageOptions } from '../server/config/resolved-options'
import { StorageException } from '../server/errors/storage-exception'
import { BucketLifecycleService } from '../server/services/bucket-lifecycle.service'
import { StorageService } from '../server/services/storage.service'
import { abortable, throwIfAborted, sendOptions } from '../server/utils/abort-support'
import { verdictOf } from '../server/utils/settle-or-cut'
import { hrtimeBigint, objectFreeze, toNumber } from '../server/utils/prototype-guard'
import { STORAGE_ERROR_CODES } from '../shared/constants/error-codes.constants'
import { startDeadline } from '../uploads/call-deadline'
import { BYMAX_STORAGE_ADMIN_OPTIONS } from './admin.constants'
import { probeAnswered, probeDown, probeFailureOf } from './bucket-probe'
import { describeStorageConfig } from './config-description'
import type {
  AdminReadOptions,
  BucketProbe,
  LifecycleDescription,
  StorageConfigDescription
} from './interfaces/admin-description.interface'
import type { ResolvedAdminOptions } from './interfaces/admin-options.interface'
import { summarizeRule } from './lifecycle-summary'

/** Nanoseconds in a millisecond. */
const NS_PER_MS = 1_000_000n

/**
 * Describes where files go and under which limits, for a console the host application mounts behind
 * its own guard. Every answer is platform-wide: a bucket is shared by every tenant.
 */
@Injectable()
export class StorageAdminService {
  private readonly description: StorageConfigDescription
  /** The probe in flight, shared by every caller that arrives while it runs. */
  private inFlight: Promise<BucketProbe> | undefined

  constructor(
    @Inject(BYMAX_STORAGE_OPTIONS) private readonly core: ResolvedBymaxStorageOptions,
    @Inject(BYMAX_STORAGE_ADMIN_OPTIONS) private readonly admin: ResolvedAdminOptions,
    @Inject(StorageService) private readonly storage: StorageService,
    @Inject(BucketLifecycleService) private readonly lifecycle: BucketLifecycleService
  ) {
    this.description = describeStorageConfig(core, admin)
  }

  /**
   * The resolved configuration as an operator may see it. It never touches the provider and answers
   * when the provider is down or the credentials are absent.
   *
   * @returns The description; no credential, session token or KMS key id is reachable from it.
   * @example
   *   const { bucket, provider, endpointHost } = admin.describeConfig()
   */
  describeConfig(): StorageConfigDescription {
    return this.description
  }

  /**
   * Asks the provider whether the bucket answers. It names every state it can: a bucket that is
   * missing, refused, in another region, slow or unreachable is a `down` result, not an exception.
   * One probe runs at a time; callers that arrive meanwhile share its answer.
   *
   * @param options - `abortSignal` ends this caller's wait, not the shared probe.
   * @returns `up` or `degraded` with a latency, or `down` with a reason.
   * @throws StorageException `STORAGE_REQUEST_ABORTED` when the caller's signal aborts;
   *   `STORAGE_INVALID_CONFIG` when `options` is malformed.
   */
  async checkBucket(options?: AdminReadOptions): Promise<BucketProbe> {
    const signal = readSignal(options)
    const context = { operation: 'admin.checkBucket' }
    throwIfAborted(signal, context)
    if (!this.core.hasCredentials) return probeDown('not_configured')
    this.inFlight ??= this.sharedProbe()
    return await abortable(this.inFlight, signal, context)
  }

  /**
   * The lifecycle rules of the bucket as rows. A provider without the lifecycle API is
   * `isSupported: false`, a bucket without a configuration has no rules.
   *
   * @param options - `abortSignal` ends the wait for the answer.
   * @returns The rules, at most `maxRules`; `isComplete` is `false` when there were more.
   * @throws StorageException `STORAGE_NOT_CONFIGURED`, `STORAGE_PROVIDER_ERROR`, `STORAGE_TIMEOUT`
   *   and `STORAGE_REQUEST_ABORTED`.
   */
  async listLifecycleRules(options?: AdminReadOptions): Promise<LifecycleDescription> {
    const signal = readSignal(options)
    const context = { operation: 'admin.listLifecycleRules' }
    throwIfAborted(signal, context)
    try {
      const rules = await abortable(this.lifecycle.get(), signal, context)
      return objectFreeze({
        isSupported: true,
        rules: objectFreeze(rules.slice(0, this.admin.maxRules).map(summarizeRule)),
        isComplete: rules.length <= this.admin.maxRules
      })
    } catch (error) {
      if (
        error instanceof StorageException &&
        error.code === STORAGE_ERROR_CODES.STORAGE_LIFECYCLE_UNSUPPORTED
      ) {
        return objectFreeze({ isSupported: false, rules: objectFreeze([]), isComplete: true })
      }
      throw error
    }
  }

  /** The probe every caller shares, released when it ends however it ends. */
  private async sharedProbe(): Promise<BucketProbe> {
    try {
      return await verdictOf(this.probe())
    } finally {
      this.inFlight = undefined
    }
  }

  /** One `HeadBucket` under the module's own deadline, timed. */
  private async probe(): Promise<BucketProbe> {
    const deadline = startDeadline(this.admin.probeTimeoutMs, undefined, {
      operation: 'admin.checkBucket'
    })
    const started = hrtimeBigint()
    try {
      await verdictOf(this.storage.checkBucket(sendOptions(deadline.signal)))
    } catch (error) {
      const failure = deadline.failure(() => {
        if (error instanceof StorageException) return error
        throw error
      })
      return probeDown(probeFailureOf(failure))
    }
    const latencyMs = toNumber((hrtimeBigint() - started) / NS_PER_MS)
    return probeAnswered(latencyMs, this.admin.degradedAboveMs)
  }
}

/** The caller's signal; `throwIfAborted` checks its kind before it is used. */
function readSignal(options: AdminReadOptions | undefined): AbortSignal | undefined {
  return options?.abortSignal
}
