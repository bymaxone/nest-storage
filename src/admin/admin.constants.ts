/**
 * @fileoverview The DI token and the limits of the admin module.
 * @layer admin
 */
import { toSymbol } from '../server/utils/prototype-guard'

/** DI token for the resolved options of the admin module. */
export const BYMAX_STORAGE_ADMIN_OPTIONS = toSymbol('BYMAX_STORAGE_ADMIN_OPTIONS')

/** How long `checkBucket` waits when none is configured, in milliseconds. */
export const DEFAULT_PROBE_TIMEOUT_MS = 2000

/** Round trip above which a bucket is `degraded` when none is configured, in milliseconds. */
export const DEFAULT_DEGRADED_ABOVE_MS = 500

/** Lifecycle rules returned when none is configured; also the most the provider stores. */
export const DEFAULT_MAX_RULES = 1000
