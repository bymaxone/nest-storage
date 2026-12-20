/**
 * @fileoverview Unit tests for `BucketLifecycleService.upsert` with a tag-filtered expiration rule:
 * what is written, what is refused, and what the other rules keep. The S3 client is a `send` spy.
 * @layer server/services
 */
import { type LifecycleRule, type S3Client } from '@aws-sdk/client-s3'
import { BucketLifecycleService } from './bucket-lifecycle.service'
import type { LifecycleRuleInput } from '../interfaces/lifecycle-options.interface'
import type { S3ClientProvider } from '../providers/s3-client.provider'
import { KeyResolverService } from './key-resolver.service'
import { applyDefaults } from '../config/apply-defaults'
import type { BymaxStorageModuleOptions } from '../interfaces/storage-module-options.interface'
import { abandonedUploadRuleInput } from '../../uploads/abandoned-cleanup'

function makeService(overrides: Partial<BymaxStorageModuleOptions> = {}): {
  service: BucketLifecycleService
  send: jest.Mock
} {
  const resolved = applyDefaults({
    endpoint: 'https://s3.example.com',
    region: 'us-east-1',
    bucket: 'test-bucket',
    credentials: { accessKeyId: 'k', secretAccessKey: 's' },
    ...overrides
  })
  const send = jest.fn()
  const s3Provider = Object.assign(Object.create(null) as S3ClientProvider, {
    isConfigured: (): boolean => true,
    getClient: (): S3Client => Object.assign(Object.create(null) as S3Client, { send })
  })
  return {
    service: new BucketLifecycleService(resolved, s3Provider, new KeyResolverService(resolved)),
    send
  }
}

function written(send: jest.Mock): LifecycleRule[] {
  const calls = send.mock.calls as [
    { input: { LifecycleConfiguration: { Rules: LifecycleRule[] } } }
  ][]
  const put = calls[1]
  if (put === undefined) throw new Error('the rules were never written')
  return put[0].input.LifecycleConfiguration.Rules
}

/** An input an untyped caller could send: any fields, with no type to check them. */
function loose(fields: object): LifecycleRuleInput {
  return Object.assign(Object.create(null) as LifecycleRuleInput, fields)
}

async function reasonOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    const body = (
      error as { getResponse(): { error: { code: string; details: { reason: unknown } } } }
    ).getResponse().error
    expect(body.code).toBe('STORAGE_LIFECYCLE_RULE_INVALID')
    return body.details.reason
  }
  throw new Error('expected the call to reject')
}

const tagged = {
  id: 'abandoned',
  prefix: 'uploads/',
  expirationDays: 3,
  tag: { key: 'bymax-upload', value: 'pending' }
}

describe('BucketLifecycleService.upsert, tag-filtered expiration rules', () => {
  it('stores the prefix and the tag under And, with the expiration', async () => {
    const { service, send } = makeService()
    send.mockResolvedValueOnce({ Rules: [] }).mockResolvedValueOnce({})
    await service.upsert(tagged)
    expect(written(send)).toEqual([
      {
        ID: 'abandoned',
        Status: 'Enabled',
        Filter: { And: { Prefix: 'uploads/', Tags: [{ Key: 'bymax-upload', Value: 'pending' }] } },
        Expiration: { Days: 3 }
      }
    ])
  })

  it('stores a tag with no prefix as a plain Tag filter, since And needs two predicates', async () => {
    const { service, send } = makeService()
    send.mockResolvedValueOnce({ Rules: [] }).mockResolvedValueOnce({})
    await service.upsert({ ...tagged, prefix: '' })
    expect(written(send)).toEqual([
      {
        ID: 'abandoned',
        Status: 'Enabled',
        Filter: { Tag: { Key: 'bymax-upload', Value: 'pending' } },
        Expiration: { Days: 3 }
      }
    ])
  })

  it('keeps a host rule that has its own And and Tag filter, byte for byte', async () => {
    const { service, send } = makeService()
    const theirs: LifecycleRule[] = [
      {
        ID: 'tagged-scratch',
        Status: 'Disabled',
        Filter: {
          And: {
            Prefix: 'scratch/',
            Tags: [{ Key: 'tier', Value: 'tmp' }],
            ObjectSizeGreaterThan: 10
          }
        },
        NoncurrentVersionExpiration: { NoncurrentDays: 5 }
      },
      {
        ID: 'by-tag',
        Status: 'Enabled',
        Filter: { Tag: { Key: 'k', Value: 'v' } },
        Expiration: { Days: 9 }
      },
      {
        ID: 'abort-stale',
        Status: 'Enabled',
        Filter: { Prefix: '' },
        AbortIncompleteMultipartUpload: { DaysAfterInitiation: 3 }
      }
    ]
    send.mockResolvedValueOnce({ Rules: structuredClone(theirs) }).mockResolvedValueOnce({})
    await service.upsert(tagged)
    expect(JSON.stringify(written(send).slice(0, 3))).toBe(JSON.stringify(theirs))
    expect(written(send)).toHaveLength(4)
  })

  it('replaces its own rule by id and keeps the rest', async () => {
    const { service, send } = makeService()
    const other: LifecycleRule = {
      ID: 'x',
      Status: 'Enabled',
      Filter: { Prefix: 'x/' },
      Expiration: { Days: 1 }
    }
    send
      .mockResolvedValueOnce({
        Rules: [
          other,
          {
            ID: 'abandoned',
            Status: 'Enabled',
            Filter: { Prefix: 'old/' },
            Expiration: { Days: 9 }
          }
        ]
      })
      .mockResolvedValueOnce({})
    await service.upsert(tagged)
    expect(written(send)[0]).toEqual(other)
    expect(written(send)[1]).toMatchObject({ ID: 'abandoned', Expiration: { Days: 3 } })
  })

  it('stays inside keyPrefix: the prefix gains it, an empty prefix is the namespace, and get() reads it back inside', async () => {
    const { service, send } = makeService({ keyPrefix: 'tenant-a' })
    send.mockResolvedValueOnce({ Rules: [] }).mockResolvedValueOnce({})
    await service.upsert({ ...tagged, prefix: '' })
    const rule = written(send)[0]
    if (rule === undefined) throw new Error('no rule was written')
    expect(rule.Filter).toEqual({
      And: { Prefix: 'tenant-a/', Tags: [{ Key: 'bymax-upload', Value: 'pending' }] }
    })
    send.mockResolvedValueOnce({ Rules: [rule] })
    const view = (await service.get())[0]
    expect(view).not.toHaveProperty('isOutsideKeyPrefix')
    expect(view?.Filter?.And?.Prefix).toBe('')
    expect(view?.Filter?.And?.Tags).toEqual([{ Key: 'bymax-upload', Value: 'pending' }])
  })

  it('refuses a path-traversing prefix even with a tag', async () => {
    const { service, send } = makeService({ keyPrefix: 'tenant-a' })
    send.mockResolvedValue({ Rules: [] })
    await expect(service.upsert({ ...tagged, prefix: '../other/' })).rejects.toBeDefined()
    expect(send).not.toHaveBeenCalled()
  })

  it('still refuses an empty prefix without a tag', async () => {
    const { service } = makeService()
    expect(await reasonOf(service.upsert(loose({ id: 'a', prefix: '', expirationDays: 3 })))).toBe(
      'Prefix must be a non-empty string'
    )
  })

  it('refuses a tag on a multipart-abort rule, typed or not', async () => {
    const { service, send } = makeService()
    const untyped = { id: 'a', prefix: 'u/', abortIncompleteMultipartDays: 3, tag: tagged.tag }
    expect(await reasonOf(service.upsert(loose(untyped)))).toBe(
      'A multipart-abort rule cannot filter on a tag'
    )
    expect(send).not.toHaveBeenCalled()
  })

  it.each([
    ['an empty key', { key: '', value: 'v' }],
    ['a key over 128 characters', { key: 'k'.repeat(129), value: 'v' }],
    ['a non-string key', { key: 7, value: 'v' }],
    ['a missing key', { value: 'v' }]
  ])('refuses %s', async (_name, tag) => {
    const { service, send } = makeService()
    expect(await reasonOf(service.upsert(loose({ ...tagged, tag })))).toBe(
      'A tag key is a string of 1 to 128 characters'
    )
    expect(send).not.toHaveBeenCalled()
  })

  it.each([
    ['a value over 256 characters', { key: 'k', value: 'v'.repeat(257) }],
    ['a non-string value', { key: 'k', value: 1 }],
    ['a missing value', { key: 'k' }]
  ])('refuses %s', async (_name, tag) => {
    const { service } = makeService()
    expect(await reasonOf(service.upsert(loose({ ...tagged, tag })))).toBe(
      'A tag value is a string of up to 256 characters'
    )
  })

  it('accepts the S3 limits exactly: a 128-character key and an empty or 256-character value', async () => {
    const { service, send } = makeService()
    send.mockResolvedValue({ Rules: [] })
    await service.upsert({ ...tagged, tag: { key: 'k'.repeat(128), value: '' } })
    await service.upsert({ ...tagged, tag: { key: 'k', value: 'v'.repeat(256) } })
    expect(send).toHaveBeenCalledTimes(4)
  })

  it('refuses a tag that is not an object', async () => {
    const { service } = makeService()
    expect(await reasonOf(service.upsert(loose({ ...tagged, tag: 'bymax' })))).toBe(
      'A tag key is a string of 1 to 128 characters'
    )
  })

  it('installs the abandoned-upload rule through upsert, merged with the host rules', async () => {
    const { service, send } = makeService({ keyPrefix: 'tenant-a' })
    const abort: LifecycleRule = {
      ID: 'abort-stale',
      Status: 'Enabled',
      Filter: { Prefix: 'tenant-a/' },
      AbortIncompleteMultipartUpload: { DaysAfterInitiation: 3 }
    }
    send.mockResolvedValueOnce({ Rules: [abort] }).mockResolvedValueOnce({})
    await service.upsert(
      abandonedUploadRuleInput(
        { provider: 'aws-s3', expireAfterDays: 3 },
        { id: 'abandoned-uploads', prefix: '' }
      )
    )
    expect(written(send)).toEqual([
      abort,
      {
        ID: 'abandoned-uploads',
        Status: 'Enabled',
        Filter: { And: { Prefix: 'tenant-a/', Tags: [{ Key: 'bymax-upload', Value: 'pending' }] } },
        Expiration: { Days: 3 }
      }
    ])
  })
})
