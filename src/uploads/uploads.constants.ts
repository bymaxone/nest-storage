/**
 * @fileoverview The DI token and the limits of the uploads module.
 * @layer uploads
 */
import { toSymbol } from '../server/utils/prototype-guard'

/** DI token for the resolved options of the uploads module. */
export const BYMAX_STORAGE_UPLOADS_OPTIONS = toSymbol('BYMAX_STORAGE_UPLOADS_OPTIONS')

/** Longest lifetime of a download URL when none is configured, in seconds. */
export const DEFAULT_MAX_DOWNLOAD_TTL_SECONDS = 300

/** Lifetime of a download URL when the call names none, in seconds. */
export const DEFAULT_DOWNLOAD_TTL_SECONDS = 60

/** List pages one `measureUsage` call reads when none is configured. */
export const DEFAULT_MAX_USAGE_PAGES = 10

/** The most list pages one `measureUsage` call may be configured to read. */
export const MAX_USAGE_PAGES_CEILING = 100
