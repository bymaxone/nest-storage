/**
 * @fileoverview What this package says about itself to a host that collects capability contributions:
 * the closed list of names, and the contributor the module registers.
 * @layer server
 *
 * The contract is declared here and not imported, so the published package depends on no other for it,
 * at run time or in its declarations. A spec holds these declarations to the real ones of
 * `@bymax-one/nest-core`, which only the tests depend on.
 *
 * The root module reports what its own options decide. The `./uploads` and `./observability` subpaths are
 * imported by the host and not configured here, so the root cannot observe them and does not report them.
 */
import { Inject, Injectable, SetMetadata } from '@nestjs/common'

import { BYMAX_STORAGE_OPTIONS } from './bymax-storage.constants'
import type { ResolvedBymaxStorageOptions } from './config/resolved-options'
import { objectFreeze } from './utils/prototype-guard'

/** The version of this package, which the build writes in. */
declare const __PACKAGE_VERSION__: string

/**
 * Every capability name this package can contribute. The list is closed: it is never built from
 * configuration, a tenant, a route or any other runtime string.
 */
export const BYMAX_STORAGE_CAPABILITIES = objectFreeze([
  'storage',
  'storage.cdn',
  'storage.encryption',
  'storage.validation',
  'storage.scanning'
] as const)

/** The metadata key a host reads to find a contributor. */
const CONTRIBUTOR_METADATA = 'bymax-one:capability-contributor'

/** The revision of the contract the contribution is written against. */
const CONTRACT_VERSION = 1

/** One feature a package reports. */
export interface StorageCapabilityEntry {
  readonly name: string
  readonly isEnabled: boolean
  readonly isPublic?: boolean
}

/** What one contributor says about itself. */
export interface StorageCapabilityContribution {
  readonly contractVersion: typeof CONTRACT_VERSION
  readonly package: string
  readonly version: string
  readonly capabilities: readonly StorageCapabilityEntry[]
}

/** A provider that contributes capabilities. */
export interface StorageCapabilityContributor {
  contributeCapabilities(): StorageCapabilityContribution
}

/** Whether each name is on, from the resolved options. Nothing else of the options is read. */
function enabledBy(
  options: ResolvedBymaxStorageOptions
): Record<(typeof BYMAX_STORAGE_CAPABILITIES)[number], boolean> {
  return {
    storage: options.hasCredentials,
    'storage.cdn': options.cdnBaseUrl !== undefined,
    'storage.encryption': options.serverSideEncryption !== undefined,
    'storage.validation': options.validation !== undefined,
    'storage.scanning': options.scanner !== undefined
  }
}

/**
 * Contributes the capabilities of this package. Every name is reported, enabled or not, and none is
 * public: nothing here decides what a browser renders, and a switched-off name would otherwise read
 * as a missing security control.
 */
@SetMetadata(CONTRIBUTOR_METADATA, BYMAX_STORAGE_CAPABILITIES)
@Injectable()
export class StorageCapabilitiesContributor implements StorageCapabilityContributor {
  private readonly contribution: StorageCapabilityContribution

  /**
   * Builds the contribution once. Only the names and flags are kept: no endpoint, bucket, credential,
   * key prefix or key id of the options can reach it.
   *
   * @param options - The resolved module options.
   */
  public constructor(@Inject(BYMAX_STORAGE_OPTIONS) options: ResolvedBymaxStorageOptions) {
    const enabled = enabledBy(options)
    this.contribution = objectFreeze({
      contractVersion: CONTRACT_VERSION,
      package: '@bymax-one/nest-storage',
      version: __PACKAGE_VERSION__,
      capabilities: objectFreeze(
        BYMAX_STORAGE_CAPABILITIES.map((name) =>
          objectFreeze({ name, isEnabled: enabled[name], isPublic: false })
        )
      )
    })
  }

  /**
   * Say what this package provides. It is synchronous and never throws.
   *
   * @returns The same frozen contribution on every call.
   */
  public contributeCapabilities(): StorageCapabilityContribution {
    return this.contribution
  }
}
