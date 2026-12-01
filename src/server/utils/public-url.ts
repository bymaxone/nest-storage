/**
 * @fileoverview Builds the public URL of a stored object from the configured base URL.
 * @layer server/utils
 */
import type { ResolvedBymaxStorageOptions } from '../config/resolved-options'
import { trimTrailingSlashes } from './trim-trailing-slashes'

/** Builds a public URL, avoiding a duplicated bucket segment in the base. */
export function buildPublicUrl(
  options: Pick<ResolvedBymaxStorageOptions, 'cdnBaseUrl' | 'publicBaseUrl'>,
  finalKey: string,
  bucket: string
): string {
  const base = trimTrailingSlashes(options.cdnBaseUrl ?? options.publicBaseUrl)
  return baseCarriesBucket(base, bucket) ? `${base}/${finalKey}` : `${base}/${bucket}/${finalKey}`
}

/**
 * Reports whether the base URL already carries the bucket as a real segment —
 * the leading host label (virtual-hosted-style `bucket.host`) or a path segment
 * (path-style `/bucket` or `/bucket/…`) — rather than an incidental substring,
 * so `bucket="test"` is not matched by a `latest` elsewhere in the base.
 */
function baseCarriesBucket(base: string, bucket: string): boolean {
  // Sticky, so only a scheme at the start is stripped. The literal is a new object on every call.
  const schemeless = base.replace(/[a-z][a-z0-9+.-]*:\/\//iy, '')
  const pathStart = schemeless.indexOf('/')
  const authority = pathStart === -1 ? schemeless : schemeless.slice(0, pathStart)
  const leadingHostLabel = authority.split('.')[0]
  // A base with no path has no path segment to carry the bucket.
  return (
    leadingHostLabel === bucket ||
    (pathStart !== -1 && schemeless.slice(pathStart).split('/').includes(bucket))
  )
}
