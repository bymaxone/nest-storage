/**
 * @fileoverview The headers an upload URL asks the presigner to sign, read from the options handed
 * to it. The SDK signs the length and the condition whatever it is given, so only the arguments
 * show that the module itself names them.
 * @layer uploads
 */
jest.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: jest.fn() }))

import { S3Client } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import type { ResolvedBymaxStorageOptions } from '../server/config/resolved-options'
import { presignParts, presignPut } from './upload-presign'

const presigner = jest.mocked(getSignedUrl)
const client = new S3Client({
  region: 'us-east-1',
  credentials: { accessKeyId: 'test', secretAccessKey: 'test' }
})
const target = { bucket: 'bucket', key: 'tenants/t1/file' }
const plain = { defaultPublicRead: false } as ResolvedBymaxStorageOptions
const strict = {
  defaultPublicRead: false,
  serverSideEncryption: 'aws:kms',
  kmsKeyId: 'key-1'
} as ResolvedBymaxStorageOptions

/** The members of a header set the presigner was given, sorted. */
const members = (set: ReadonlySet<string> | undefined): string[] => [...(set ?? [])].sort()

/** The options of the only call the presigner has had. */
function onlyOptions(): { signable: string[]; unhoistable: string[] } {
  expect(presigner).toHaveBeenCalledTimes(1)
  const options = presigner.mock.calls[0]?.[2]
  return {
    signable: members(options?.signableHeaders),
    unhoistable: members(options?.unhoistableHeaders)
  }
}

beforeEach(() => {
  presigner.mockReset()
  presigner.mockResolvedValue('https://signed.invalid/object')
})

afterAll(() => {
  client.destroy()
})

describe('the headers the presigner is asked to sign', () => {
  it('asks for the type, the length and the condition of a single PUT, and no other header', async () => {
    await presignPut(client, plain, target, { contentType: 'text/plain', sizeBytes: 5 }, 60)

    expect(onlyOptions()).toEqual({
      signable: ['content-length', 'content-type', 'if-none-match'],
      unhoistable: []
    })
  })

  it('adds the encryption headers the client must send, and keeps them in the request', async () => {
    const { requiredHeaders } = await presignPut(
      client,
      strict,
      target,
      { contentType: 'text/plain', sizeBytes: 5 },
      60
    )
    const encryption = Object.keys(requiredHeaders)
      .map((name) => name.toLowerCase())
      .filter((name) => name.startsWith('x-amz-server-side-encryption'))

    expect(encryption.length).toBeGreaterThan(0)
    expect(onlyOptions()).toEqual({
      signable: ['content-length', 'content-type', 'if-none-match', ...encryption].sort(),
      unhoistable: [...encryption].sort()
    })
  })

  it('asks for the length of every part, and no other header', async () => {
    await presignParts(
      client,
      {
        bucket: 'bucket',
        key: 'tenants/t1/file',
        uploadId: 'u-1',
        sizeBytes: 5,
        partSizeBytes: 5,
        ttlSeconds: 60
      },
      [1]
    )

    expect(onlyOptions()).toEqual({ signable: ['content-length'], unhoistable: [] })
  })
})
