/**
 * @fileoverview Reads the options of the admin module and applies their defaults and bounds. A value
 * outside its bound is refused at boot.
 * @layer admin
 */
import { STORAGE_ERROR_CODES } from '../shared/constants/error-codes.constants'
import { MAX_TIMER_MS } from '../server/constants/timer.constants'
import { StorageException } from '../server/errors/storage-exception'
import { numberIsInteger, objectFreeze, toText } from '../server/utils/prototype-guard'
import { readOptionalField } from '../server/utils/read-once'
import type { StorageProviderName } from './interfaces/admin-description.interface'
import type { ResolvedAdminOptions } from './interfaces/admin-options.interface'
import {
  DEFAULT_DEGRADED_ABOVE_MS,
  DEFAULT_MAX_RULES,
  DEFAULT_PROBE_TIMEOUT_MS
} from './admin.constants'
import { PROVIDER_NAMES } from './provider-table'

/** The options as given, each read once and none yet checked but `isGlobal`. */
export interface GivenAdminOptions {
  isGlobal: boolean | undefined
  probeTimeoutMs: unknown
  degradedAboveMs: unknown
  maxRules: unknown
  providerLabel: unknown
}

/**
 * The configuration error of this module.
 *
 * @param reason - What is wrong, in the library's own words.
 * @param cause - The host's error, when there is one; it never reaches a response.
 */
export function invalidAdminConfig(reason: string, cause?: unknown): StorageException {
  return new StorageException(
    STORAGE_ERROR_CODES.STORAGE_INVALID_CONFIG,
    undefined,
    { reason },
    undefined,
    cause
  )
}

/**
 * Reads every option once.
 *
 * @param raw - What the host passed or its factory returned.
 * @returns The values as given.
 * @throws StorageException `STORAGE_INVALID_CONFIG` when it is not an object, cannot be read, or
 * `isGlobal` is not a boolean.
 */
export function readAdminOptions(raw: unknown): GivenAdminOptions {
  if (typeof raw !== 'object' || raw === null) {
    throw invalidAdminConfig('the admin options must be an object')
  }
  let given: GivenAdminOptions
  try {
    given = {
      isGlobal: readOptionalField(raw, 'isGlobal') as boolean | undefined,
      probeTimeoutMs: readOptionalField(raw, 'probeTimeoutMs'),
      degradedAboveMs: readOptionalField(raw, 'degradedAboveMs'),
      maxRules: readOptionalField(raw, 'maxRules'),
      providerLabel: readOptionalField(raw, 'providerLabel')
    }
  } catch (error) {
    throw invalidAdminConfig('the options could not be read', error)
  }
  if (given.isGlobal !== undefined && typeof given.isGlobal !== 'boolean') {
    throw invalidAdminConfig('isGlobal must be a boolean')
  }
  return given
}

/** A whole number from 1 to `max`, or `fallback` when none is given. */
function whole(value: unknown, name: string, max: number, fallback: number): number {
  if (value === undefined) return fallback
  if (!numberIsInteger(value) || (value as number) < 1 || (value as number) > max) {
    throw invalidAdminConfig(`${name} must be a whole number from 1 to ${toText(max)}`)
  }
  return value as number
}

/** The provider label, when one is given. */
function label(value: unknown): StorageProviderName | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !PROVIDER_NAMES.includes(value as StorageProviderName)) {
    throw invalidAdminConfig('providerLabel must name a provider the library knows')
  }
  return value as StorageProviderName
}

/**
 * Applies the defaults and bounds.
 *
 * @param given - What {@link readAdminOptions} read.
 * @returns The effective options.
 * @throws StorageException `STORAGE_INVALID_CONFIG` naming the option outside its bound.
 */
export function resolveAdminOptions(given: GivenAdminOptions): ResolvedAdminOptions {
  return objectFreeze({
    probeTimeoutMs: whole(
      given.probeTimeoutMs,
      'probeTimeoutMs',
      MAX_TIMER_MS,
      DEFAULT_PROBE_TIMEOUT_MS
    ),
    degradedAboveMs: whole(
      given.degradedAboveMs,
      'degradedAboveMs',
      MAX_TIMER_MS,
      DEFAULT_DEGRADED_ABOVE_MS
    ),
    maxRules: whole(given.maxRules, 'maxRules', DEFAULT_MAX_RULES, DEFAULT_MAX_RULES),
    providerLabel: label(given.providerLabel)
  })
}
