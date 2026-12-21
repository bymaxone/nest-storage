/**
 * @fileoverview The opt-in cleanup of unconfirmed uploads: what boot refuses, that the rule builder
 * answers to the same options, and that the rule it builds passes the `keyPrefix` guard of the
 * lifecycle service.
 * @layer uploads
 */
import type { S3Client } from '@aws-sdk/client-s3'
import { applyDefaults } from '../server/config/apply-defaults'
import type { S3ClientProvider } from '../server/providers/s3-client.provider'
import { BucketLifecycleService } from '../server/services/bucket-lifecycle.service'
import { KeyResolverService } from '../server/services/key-resolver.service'
import { STORAGE_ERROR_CODES } from '../shared/constants/error-codes.constants'
import { abandonedUploadRule } from './abandoned-cleanup'
import {
  readUploadsOptions,
  resolveAbandonedCleanup,
  resolveUploadsOptions
} from './resolve-uploads-options'

const core = applyDefaults({
  endpoint: 'https://s3.example.com',
  region: 'us-east-1',
  bucket: 'bucket',
  credentials: { accessKeyId: 'k', secretAccessKey: 's' }
})

/** The code of the error `work` throws, or `undefined` when it throws nothing. */
function codeOf(work: () => unknown): unknown {
  try {
    work()
  } catch (error) {
    return (error as { code?: unknown }).code
  }
  return undefined
}

const REFUSED = STORAGE_ERROR_CODES.STORAGE_INVALID_CONFIG

/** The reason a refusal gives in its response body. */
function reasonIn(error: unknown): unknown {
  const body = (
    error as { getResponse(): { error: { details?: { reason?: unknown } } } }
  ).getResponse()
  return body.error.details?.reason
}

/** The reason of the error `work` throws, or `undefined` when it throws nothing. */
function reasonOf(work: () => unknown): unknown {
  try {
    work()
  } catch (error) {
    return reasonIn(error)
  }
  return undefined
}

describe('abandonedCleanup options', () => {
  it('stays off when absent and applies the default confirm window when given', () => {
    expect(resolveUploadsOptions({} as never, core).abandonedCleanup).toBeUndefined()
    expect(resolveAbandonedCleanup({ provider: 'minio', expireAfterDays: 3 })).toEqual({
      provider: 'minio',
      expireAfterDays: 3,
      confirmWindowSeconds: 86_400
    })
  })

  it.each([
    ['not an object', 'yes'],
    ['null', null],
    ['an unlisted provider', { provider: 'r2', expireAfterDays: 9 }],
    ['no provider', { expireAfterDays: 9 }],
    ['no days', { provider: 'aws-s3' }],
    ['fractional days', { provider: 'aws-s3', expireAfterDays: 2.5 }],
    ['days above the ceiling', { provider: 'aws-s3', expireAfterDays: 3651 }],
    ['a negative window', { provider: 'aws-s3', expireAfterDays: 9, confirmWindowSeconds: -1 }],
    ['days equal to the days the URL and window take', { provider: 'aws-s3', expireAfterDays: 2 }],
    [
      'a window that eats the days',
      { provider: 'aws-s3', expireAfterDays: 3, confirmWindowSeconds: 172_800 }
    ]
  ])('refuses %s at boot', (_name, value) => {
    expect(codeOf(() => resolveAbandonedCleanup(value))).toBe(REFUSED)
  })

  it.each([
    ['not an object', 'yes', 'abandonedCleanup must be an object'],
    [
      'an unlisted provider',
      { provider: 'r2', expireAfterDays: 9 },
      'abandonedCleanup.provider must be one of aws-s3, minio'
    ],
    [
      'fractional days',
      { provider: 'aws-s3', expireAfterDays: 2.5 },
      'abandonedCleanup.expireAfterDays must be a whole number from 1 to 3650'
    ],
    [
      'a negative window',
      { provider: 'aws-s3', expireAfterDays: 9, confirmWindowSeconds: -1 },
      'abandonedCleanup.confirmWindowSeconds must be a whole number from 0 to 315360000'
    ],
    [
      'days that the URL and window outlast',
      { provider: 'aws-s3', expireAfterDays: 2 },
      'abandonedCleanup.expireAfterDays must exceed 2, the days that uploadTtlSeconds plus confirmWindowSeconds take'
    ]
  ])('says why it refuses %s', (_name, value, reason) => {
    expect(reasonOf(() => resolveAbandonedCleanup(value))).toBe(reason)
  })

  it('accepts a confirm window of many days when the days outlast it', () => {
    expect(
      resolveAbandonedCleanup({
        provider: 'aws-s3',
        expireAfterDays: 3650,
        confirmWindowSeconds: 3_000_000
      }).confirmWindowSeconds
    ).toBe(3_000_000)
  })

  it('says the options of the cleanup could not be read, and why', () => {
    const cause = new Error('boom')
    const trap = Object.defineProperty({}, 'provider', {
      get: () => {
        throw cause
      }
    })
    let thrown: unknown
    try {
      resolveAbandonedCleanup(trap)
    } catch (error) {
      thrown = error
    }
    expect(reasonIn(thrown)).toBe('abandonedCleanup could not be read')
    expect((thrown as { cause?: unknown }).cause).toBe(cause)
  })

  it('hands the cleanup options through the module options as given', () => {
    const given = { provider: 'minio', expireAfterDays: 4 }
    expect(readUploadsOptions({ abandonedCleanup: given }).abandonedCleanup).toBe(given)
  })

  it('counts the configured upload TTL in the days it requires', () => {
    expect(
      codeOf(() =>
        resolveAbandonedCleanup(
          { provider: 'aws-s3', expireAfterDays: 3, confirmWindowSeconds: 0 },
          172_801
        )
      )
    ).toBe(REFUSED)
    expect(
      resolveAbandonedCleanup(
        { provider: 'aws-s3', expireAfterDays: 4, confirmWindowSeconds: 0 },
        172_801
      ).expireAfterDays
    ).toBe(4)
  })

  it('reads each field exactly once', () => {
    const reads = { provider: 0, expireAfterDays: 0, confirmWindowSeconds: 0 }
    const counted = {
      get provider(): string {
        reads.provider += 1
        return 'aws-s3'
      },
      get expireAfterDays(): number {
        reads.expireAfterDays += 1
        return 4
      },
      get confirmWindowSeconds(): number {
        reads.confirmWindowSeconds += 1
        return 0
      }
    }
    resolveAbandonedCleanup(counted)
    expect(reads).toEqual({ provider: 1, expireAfterDays: 1, confirmWindowSeconds: 1 })
  })

  it('refuses an object that throws on read', () => {
    const trap = Object.defineProperty({}, 'provider', {
      get: () => {
        throw new Error('boom')
      }
    })
    expect(codeOf(() => resolveAbandonedCleanup(trap))).toBe(REFUSED)
  })

  it('resolves through the module options', () => {
    const given = { abandonedCleanup: { provider: 'minio', expireAfterDays: 4 } }
    expect(resolveUploadsOptions(given as never, core).abandonedCleanup).toEqual({
      provider: 'minio',
      expireAfterDays: 4,
      confirmWindowSeconds: 86_400
    })
  })
})

describe('abandonedUploadRule', () => {
  it('filters on the pending tag under the prefix and expires after the configured days', () => {
    expect(
      abandonedUploadRule({ provider: 'aws-s3', expireAfterDays: 3 }, { id: 'r', prefix: 'a/' })
    ).toEqual({
      ID: 'r',
      Status: 'Enabled',
      Filter: { And: { Prefix: 'a/', Tags: [{ Key: 'bymax-upload', Value: 'pending' }] } },
      Expiration: { Days: 3 }
    })
  })

  it('filters on the tag alone when there is no prefix, since And needs two predicates', () => {
    expect(
      abandonedUploadRule({ provider: 'aws-s3', expireAfterDays: 3 }, { id: 'r', prefix: '' })
        .Filter
    ).toEqual({ Tag: { Key: 'bymax-upload', Value: 'pending' } })
  })

  it('answers to the same check as boot: options boot refuses build no rule', () => {
    const refused = { provider: 'aws-s3', expireAfterDays: 2 } as const
    expect(codeOf(() => resolveAbandonedCleanup(refused))).toBe(REFUSED)
    expect(codeOf(() => abandonedUploadRule(refused, { id: 'r', prefix: 'a/' }))).toBe(REFUSED)
    const longTtl = { uploadTtlSeconds: 172_801 }
    expect(
      codeOf(() =>
        abandonedUploadRule(
          { provider: 'aws-s3', expireAfterDays: 2, confirmWindowSeconds: 0 },
          { id: 'r', prefix: 'a/', ...longTtl }
        )
      )
    ).toBe(REFUSED)
  })

  it('is confined to keyPrefix for the lifecycle service', async () => {
    const resolved = applyDefaults({
      endpoint: 'https://s3.example.com',
      region: 'us-east-1',
      bucket: 'bucket',
      credentials: { accessKeyId: 'k', secretAccessKey: 's' },
      keyPrefix: 'tenant-a'
    })
    const rule = abandonedUploadRule(
      { provider: 'aws-s3', expireAfterDays: 3 },
      { id: 'r', prefix: 'tenant-a/' }
    )
    const send = jest.fn().mockResolvedValueOnce({ Rules: [rule] })
    const provider = Object.assign(Object.create(null) as S3ClientProvider, {
      isConfigured: (): boolean => true,
      getClient: (): S3Client => Object.assign(Object.create(null) as S3Client, { send })
    })
    const service = new BucketLifecycleService(resolved, provider, new KeyResolverService(resolved))
    const [view] = await service.get()
    expect(view?.isOutsideKeyPrefix).toBeUndefined()
    expect(view?.Filter?.And?.Prefix).toBe('')
  })
})
