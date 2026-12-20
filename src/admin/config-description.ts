/**
 * @fileoverview Builds `StorageConfigDescription` from the resolved options, naming each field. The
 * options hold the access key, the secret and the KMS key id, so nothing here spreads or copies the
 * object: a field that is not named below cannot reach the result.
 * @layer admin
 */
import type { ResolvedBymaxStorageOptions } from '../server/config/resolved-options'
import { BuiltinURL, objectFreeze } from '../server/utils/prototype-guard'
import type {
  StorageConfigDescription,
  StorageProviderName
} from './interfaces/admin-description.interface'
import type { ResolvedAdminOptions } from './interfaces/admin-options.interface'
import { providerOfHost } from './provider-table'

/** The parsed parts of a URL the description keeps. */
interface HostParts {
  /** Host and port, never userinfo, path or query. */
  readonly host: string
  readonly name: string
  readonly isTls: boolean
}

/** The host of a URL, or `null` when it cannot be read as one. */
function hostOf(value: string): HostParts | null {
  try {
    const url = new BuiltinURL(value)
    return { host: url.host, name: url.hostname.toLowerCase(), isTls: url.protocol === 'https:' }
  } catch {
    return null
  }
}

/** The provider: the host's table entry, or the label the host application gave. */
function providerOf(
  endpoint: HostParts | null,
  label: StorageProviderName | undefined
): StorageProviderName {
  if (label !== undefined) return label
  return endpoint === null ? 'other' : providerOfHost(endpoint.name)
}

/** Whether a secret field holds a value. */
function isSet(value: string | undefined): boolean {
  return value !== undefined && value !== ''
}

/** Whether each credential is set, never its value. */
function credentialsOf(
  options: ResolvedBymaxStorageOptions
): StorageConfigDescription['credentials'] {
  return objectFreeze({
    isAccessKeySet: isSet(options.credentials.accessKeyId),
    isSecretSet: isSet(options.credentials.secretAccessKey),
    isSessionTokenSet: isSet(options.credentials.sessionToken)
  })
}

/** What the upload validation lets through, without the validators themselves. */
function validationOf(
  options: ResolvedBymaxStorageOptions
): StorageConfigDescription['validation'] {
  const validation = options.validation
  const whitelist = validation?.mimeWhitelist
  const validators = validation?.customValidators ?? []
  return objectFreeze({
    isEnabled: validation !== undefined,
    mimeWhitelist: whitelist === undefined ? null : objectFreeze([...whitelist]),
    maxSizeBytes: validation?.maxSizeBytes ?? null,
    customValidatorNames: objectFreeze(validators.map((validator) => validator.name))
  })
}

/**
 * @param options - The storage module's resolved options.
 * @param admin - The admin module's resolved options.
 * @returns The description, frozen, with every field named one by one.
 */
export function describeStorageConfig(
  options: ResolvedBymaxStorageOptions,
  admin: ResolvedAdminOptions
): StorageConfigDescription {
  const endpoint = hostOf(options.endpoint)
  const publicBase = hostOf(options.publicBaseUrl)
  const cdn = options.cdnBaseUrl === undefined ? null : hostOf(options.cdnBaseUrl)
  return objectFreeze({
    isConfigured: options.hasCredentials,
    provider: providerOf(endpoint, admin.providerLabel),
    endpointHost: endpoint?.host ?? '',
    isTls: endpoint?.isTls ?? false,
    region: options.region,
    bucket: options.bucket,
    isPathStyle: options.forcePathStyle,
    keyPrefix: options.keyPrefix,
    credentials: credentialsOf(options),
    publicBaseHost: publicBase?.host ?? null,
    cdnHost: cdn?.host ?? null,
    isPublicReadDefault: options.defaultPublicRead,
    signedUrls: objectFreeze({
      defaultGetTtlSeconds: options.signedUrls.defaultGetTtlSeconds,
      defaultPutTtlSeconds: options.signedUrls.defaultPutTtlSeconds,
      maxTtlSeconds: options.signedUrls.maxTtlSeconds
    }),
    multipart: objectFreeze({
      thresholdBytes: options.multipart.thresholdBytes,
      partSizeBytes: options.multipart.partSizeBytes,
      queueSize: options.multipart.queueSize
    }),
    validation: validationOf(options),
    encryption: objectFreeze({
      mode: options.serverSideEncryption ?? null,
      isKmsKeySet: isSet(options.kmsKeyId)
    }),
    requests: objectFreeze({
      maxAttempts: options.maxAttempts,
      requestTimeoutMs: options.requestTimeoutMs,
      uploadIdleTimeoutMs: options.uploadIdleTimeoutMs,
      bodyIdleTimeoutMs: options.bodyIdleTimeoutMs
    }),
    admin: objectFreeze({
      probeTimeoutMs: admin.probeTimeoutMs,
      degradedAboveMs: admin.degradedAboveMs,
      maxRules: admin.maxRules
    })
  })
}
