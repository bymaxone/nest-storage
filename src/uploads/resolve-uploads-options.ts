/**
 * @fileoverview Reads the options of the uploads module and applies their defaults and bounds. A value
 * outside its bound is refused at boot; a default is lowered to fit.
 * @layer uploads
 */
import { STORAGE_ERROR_CODES } from '../shared/constants/error-codes.constants'
import type { ResolvedBymaxStorageOptions } from '../server/config/resolved-options'
import { MAX_TIMER_MS } from '../server/constants/timer.constants'
import { StorageException } from '../server/errors/storage-exception'
import {
  BuiltinSet,
  mathCeil,
  mathMin,
  numberIsInteger,
  objectFreeze,
  toText
} from '../server/utils/prototype-guard'
import { readOptionalField, readField } from '../server/utils/read-once'
import type { IUploadQuotaPolicy } from './interfaces/upload-write.interface'
import type {
  ResolvedAbandonedCleanup,
  ResolvedUploadsOptions
} from './interfaces/uploads-options.interface'
import {
  ABANDONED_CLEANUP_PROVIDERS,
  DEFAULT_CONFIRM_WINDOW_SECONDS,
  DEFAULT_DOWNLOAD_TTL_SECONDS,
  DEFAULT_MAX_DOWNLOAD_TTL_SECONDS,
  DEFAULT_MAX_PARTS_PER_REQUEST,
  DEFAULT_MAX_USAGE_PAGES,
  DEFAULT_UPLOAD_TTL_SECONDS,
  MAX_EXPIRE_AFTER_DAYS,
  MAX_PARTS_PER_REQUEST_CEILING,
  MAX_USAGE_PAGES_CEILING,
  SECONDS_PER_DAY
} from './uploads.constants'

/** The options as given, each read once and none yet checked but `isGlobal`. */
export interface GivenUploadsOptions {
  isGlobal: boolean | undefined
  maxDownloadTtlSeconds: unknown
  defaultDownloadTtlSeconds: unknown
  maxUsagePages: unknown
  timeoutMs: unknown
  uploadTtlSeconds: unknown
  maxPartsPerRequest: unknown
  quota: unknown
  abandonedCleanup: unknown
}

/**
 * The configuration error of this module.
 *
 * @param reason - What is wrong, in the library's own words.
 * @param cause - The host's error, when there is one; it never reaches a response.
 */
export function invalidUploadsConfig(reason: string, cause?: unknown): StorageException {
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
export function readUploadsOptions(raw: unknown): GivenUploadsOptions {
  if (typeof raw !== 'object' || raw === null) {
    throw invalidUploadsConfig('the uploads options must be an object')
  }
  let given: Record<keyof GivenUploadsOptions, unknown>
  try {
    given = {
      isGlobal: readOptionalField(raw, 'isGlobal'),
      maxDownloadTtlSeconds: readOptionalField(raw, 'maxDownloadTtlSeconds'),
      defaultDownloadTtlSeconds: readOptionalField(raw, 'defaultDownloadTtlSeconds'),
      maxUsagePages: readOptionalField(raw, 'maxUsagePages'),
      timeoutMs: readOptionalField(raw, 'timeoutMs'),
      uploadTtlSeconds: readOptionalField(raw, 'uploadTtlSeconds'),
      maxPartsPerRequest: readOptionalField(raw, 'maxPartsPerRequest'),
      quota: readOptionalField(raw, 'quota'),
      abandonedCleanup: readOptionalField(raw, 'abandonedCleanup')
    }
  } catch (error) {
    throw invalidUploadsConfig('the options could not be read', error)
  }
  if (given.isGlobal !== undefined && typeof given.isGlobal !== 'boolean') {
    throw invalidUploadsConfig('isGlobal must be a boolean')
  }
  return given as GivenUploadsOptions
}

/** A whole number from `min` to `max`, or `fallback` when none is given. */
function whole(value: unknown, name: string, min: number, max: number, fallback: number): number {
  if (value === undefined) return fallback
  if (!numberIsInteger(value) || (value as number) < min || (value as number) > max) {
    throw invalidUploadsConfig(
      `${name} must be a whole number from ${toText(min)} to ${toText(max)}`
    )
  }
  return value as number
}

/** The quota rule, when one is given. */
function quotaPolicy(value: unknown): IUploadQuotaPolicy | undefined {
  if (value === undefined) return undefined
  let check: unknown
  try {
    check = readField(value as object, 'check')
  } catch (error) {
    throw invalidUploadsConfig('quota could not be read', error)
  }
  if (typeof check !== 'function') {
    throw invalidUploadsConfig('quota must be an object with a check method')
  }
  return value as IUploadQuotaPolicy
}

const CLEANUP_PROVIDERS = new BuiltinSet<unknown>(ABANDONED_CLEANUP_PROVIDERS)

/** One field of the cleanup options, read once. */
function cleanupField(source: object, key: string): unknown {
  try {
    return readField(source, key)
  } catch (error) {
    throw invalidUploadsConfig('abandonedCleanup could not be read', error)
  }
}

/**
 * The opt-in cleanup of unconfirmed uploads: the provider must be one whose tagging is known, and the
 * rule must outlast the upload URL plus the time the host may take to confirm.
 */
function abandonedCleanup(
  value: unknown,
  uploadTtlSeconds: number
): ResolvedAbandonedCleanup | undefined {
  return value === undefined ? undefined : resolveAbandonedCleanup(value, uploadTtlSeconds)
}

/**
 * Validates the cleanup options against the upload URL lifetime.
 *
 * @param value - The `abandonedCleanup` options.
 * @param uploadTtlSeconds - The upload URL lifetime; the default when omitted.
 * @returns The options with the default applied.
 * @throws StorageException `STORAGE_INVALID_CONFIG` for anything the module refuses at boot.
 */
export function resolveAbandonedCleanup(
  value: unknown,
  uploadTtlSeconds: number = DEFAULT_UPLOAD_TTL_SECONDS
): ResolvedAbandonedCleanup {
  if (typeof value !== 'object' || value === null) {
    throw invalidUploadsConfig('abandonedCleanup must be an object')
  }
  const provider = cleanupField(value, 'provider')
  if (!CLEANUP_PROVIDERS.has(provider)) {
    throw invalidUploadsConfig(
      `abandonedCleanup.provider must be one of ${ABANDONED_CLEANUP_PROVIDERS.join(', ')}`
    )
  }
  const expireAfterDays = whole(
    cleanupField(value, 'expireAfterDays'),
    'abandonedCleanup.expireAfterDays',
    1,
    MAX_EXPIRE_AFTER_DAYS,
    0
  )
  const window = whole(
    cleanupField(value, 'confirmWindowSeconds'),
    'abandonedCleanup.confirmWindowSeconds',
    0,
    MAX_EXPIRE_AFTER_DAYS * SECONDS_PER_DAY,
    DEFAULT_CONFIRM_WINDOW_SECONDS
  )
  const neededDays = mathCeil((uploadTtlSeconds + window) / SECONDS_PER_DAY)
  if (expireAfterDays <= neededDays) {
    throw invalidUploadsConfig(
      `abandonedCleanup.expireAfterDays must exceed ${toText(neededDays)}, the days that uploadTtlSeconds plus confirmWindowSeconds take`
    )
  }
  return objectFreeze({
    provider: provider as ResolvedAbandonedCleanup['provider'],
    expireAfterDays,
    confirmWindowSeconds: window
  })
}

/**
 * Applies the defaults and bounds, against the storage module's own options.
 *
 * @param given - What {@link readUploadsOptions} read.
 * @param core - The storage module's resolved options.
 * @returns The effective options.
 * @throws StorageException `STORAGE_INVALID_CONFIG` naming the option outside its bound.
 */
export function resolveUploadsOptions(
  given: GivenUploadsOptions,
  core: ResolvedBymaxStorageOptions
): ResolvedUploadsOptions {
  const ceiling = core.signedUrls.maxTtlSeconds
  const longest = whole(
    given.maxDownloadTtlSeconds,
    'maxDownloadTtlSeconds',
    1,
    ceiling,
    mathMin(DEFAULT_MAX_DOWNLOAD_TTL_SECONDS, ceiling)
  )
  const uploadTtl = whole(
    given.uploadTtlSeconds,
    'uploadTtlSeconds',
    1,
    ceiling,
    mathMin(DEFAULT_UPLOAD_TTL_SECONDS, ceiling)
  )
  return objectFreeze({
    maxDownloadTtlSeconds: longest,
    defaultDownloadTtlSeconds: whole(
      given.defaultDownloadTtlSeconds,
      'defaultDownloadTtlSeconds',
      1,
      longest,
      mathMin(DEFAULT_DOWNLOAD_TTL_SECONDS, longest)
    ),
    maxUsagePages: whole(
      given.maxUsagePages,
      'maxUsagePages',
      1,
      MAX_USAGE_PAGES_CEILING,
      DEFAULT_MAX_USAGE_PAGES
    ),
    timeoutMs: whole(given.timeoutMs, 'timeoutMs', 0, MAX_TIMER_MS, core.requestTimeoutMs),
    uploadTtlSeconds: uploadTtl,
    maxPartsPerRequest: whole(
      given.maxPartsPerRequest,
      'maxPartsPerRequest',
      1,
      MAX_PARTS_PER_REQUEST_CEILING,
      DEFAULT_MAX_PARTS_PER_REQUEST
    ),
    quota: quotaPolicy(given.quota),
    abandonedCleanup: abandonedCleanup(given.abandonedCleanup, uploadTtl)
  })
}
