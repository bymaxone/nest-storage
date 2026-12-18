/**
 * @fileoverview Reads the options of the uploads module and applies their defaults and bounds. A value
 * outside its bound is refused at boot; a default is lowered to fit.
 * @layer uploads
 */
import { STORAGE_ERROR_CODES } from '../shared/constants/error-codes.constants'
import type { ResolvedBymaxStorageOptions } from '../server/config/resolved-options'
import { MAX_TIMER_MS } from '../server/constants/timer.constants'
import { StorageException } from '../server/errors/storage-exception'
import { mathMin, numberIsInteger, objectFreeze, toText } from '../server/utils/prototype-guard'
import { readOptionalField, readField } from '../server/utils/read-once'
import type { IUploadQuotaPolicy } from './interfaces/upload-write.interface'
import type { ResolvedUploadsOptions } from './interfaces/uploads-options.interface'
import {
  DEFAULT_DOWNLOAD_TTL_SECONDS,
  DEFAULT_MAX_DOWNLOAD_TTL_SECONDS,
  DEFAULT_MAX_PARTS_PER_REQUEST,
  DEFAULT_MAX_USAGE_PAGES,
  DEFAULT_UPLOAD_TTL_SECONDS,
  MAX_PARTS_PER_REQUEST_CEILING,
  MAX_USAGE_PAGES_CEILING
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
      quota: readOptionalField(raw, 'quota')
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
    uploadTtlSeconds: whole(
      given.uploadTtlSeconds,
      'uploadTtlSeconds',
      1,
      ceiling,
      mathMin(DEFAULT_UPLOAD_TTL_SECONDS, ceiling)
    ),
    maxPartsPerRequest: whole(
      given.maxPartsPerRequest,
      'maxPartsPerRequest',
      1,
      MAX_PARTS_PER_REQUEST_CEILING,
      DEFAULT_MAX_PARTS_PER_REQUEST
    ),
    quota: quotaPolicy(given.quota)
  })
}
