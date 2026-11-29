/**
 * @fileoverview Dependency-injection tokens. `Symbol()` tokens are used instead
 * of strings to avoid collision with tokens from other libraries.
 * @layer server/di-tokens
 */
import { toSymbol } from './utils/prototype-guard'
export const BYMAX_STORAGE_OPTIONS = toSymbol('BYMAX_STORAGE_OPTIONS')
export const BYMAX_STORAGE_S3_CLIENT = toSymbol('BYMAX_STORAGE_S3_CLIENT')
export const BYMAX_STORAGE_UPLOAD_VALIDATORS = toSymbol('BYMAX_STORAGE_UPLOAD_VALIDATORS')
export const BYMAX_STORAGE_FILE_SCANNER = toSymbol('BYMAX_STORAGE_FILE_SCANNER')
export const BYMAX_STORAGE_IDEMPOTENCY_CACHE = toSymbol('BYMAX_STORAGE_IDEMPOTENCY_CACHE')
