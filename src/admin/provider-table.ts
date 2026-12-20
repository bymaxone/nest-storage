/**
 * @fileoverview The closed table that names the provider behind an endpoint host. A host the table
 * does not know is `other`: the table never guesses, and a self-hosted store has no suffix to match.
 * @layer admin
 */
import { objectFreeze } from '../server/utils/prototype-guard'
import type { StorageProviderName } from './interfaces/admin-description.interface'

/** Every name `StorageConfigDescription.provider` can take. */
export const PROVIDER_NAMES: readonly StorageProviderName[] = objectFreeze([
  'aws-s3',
  'cloudflare-r2',
  'backblaze-b2',
  'digitalocean-spaces',
  'wasabi',
  'minio',
  'other'
])

/** One host suffix and the provider it names, in the order they are tried. */
const SUFFIXES: readonly (readonly [string, StorageProviderName])[] = objectFreeze([
  ['.r2.cloudflarestorage.com', 'cloudflare-r2'],
  ['.backblazeb2.com', 'backblaze-b2'],
  ['.digitaloceanspaces.com', 'digitalocean-spaces'],
  ['.wasabisys.com', 'wasabi'],
  ['.amazonaws.com', 'aws-s3'],
  ['.amazonaws.com.cn', 'aws-s3']
])

/**
 * @param host - The endpoint host, lower-cased, without port.
 * @returns The provider the host's suffix names, or `other`.
 */
export function providerOfHost(host: string): StorageProviderName {
  for (const [suffix, name] of SUFFIXES) {
    if (host.endsWith(suffix)) return name
  }
  return 'other'
}
