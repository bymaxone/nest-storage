/**
 * @fileoverview What an upload URL signs, read from URLs the SDK's own presigner builds.
 * @layer uploads
 */
import { PutObjectCommand, S3Client, UploadPartCommand } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import type { ResolvedBymaxStorageOptions } from '../server/config/resolved-options'
import { withoutPartChecksum, withoutPutChecksum } from '../server/utils/presign-checksum'
import { createMultipartCommand, presignParts, presignPut } from './upload-presign'

/** A client with the SDK's default checksum behaviour, the one that signs an empty body's checksum. */
const client = new S3Client({
  region: 'us-east-1',
  credentials: { accessKeyId: 'test', secretAccessKey: 'test' }
})
const target = { bucket: 'bucket', key: 'tenants/t1/file' }
const file = { contentType: 'text/plain', sizeBytes: 5 }
const plain = { defaultPublicRead: false } as ResolvedBymaxStorageOptions
const strict = {
  defaultPublicRead: true,
  serverSideEncryption: 'aws:kms',
  kmsKeyId: 'key-1'
} as ResolvedBymaxStorageOptions

const signedHeaders = (url: string): string =>
  new URL(url).searchParams.get('X-Amz-SignedHeaders') ?? ''

afterAll(() => {
  client.destroy()
})

describe('presignPut', () => {
  it('signs the type, the length and the condition, and no checksum', async () => {
    const { url, requiredHeaders } = await presignPut(client, plain, target, file, 60)

    expect(signedHeaders(url)).toBe('content-length;content-type;host;if-none-match')
    expect(url).not.toMatch(/checksum/i)
    expect(new URL(url).searchParams.get('X-Amz-Expires')).toBe('60')
    expect(requiredHeaders).toEqual({
      'Content-Type': 'text/plain',
      'Content-Length': '5',
      'If-None-Match': '*'
    })
  })

  it('signs the access rule and the encryption the module asks for', async () => {
    const { url, requiredHeaders } = await presignPut(client, strict, target, file, 60)

    expect(signedHeaders(url).split(';')).toEqual([
      'content-length',
      'content-type',
      'host',
      'if-none-match',
      'x-amz-acl',
      'x-amz-server-side-encryption',
      'x-amz-server-side-encryption-aws-kms-key-id'
    ])
    expect(requiredHeaders).toMatchObject({
      'x-amz-acl': 'public-read',
      'x-amz-server-side-encryption': 'aws:kms',
      'x-amz-server-side-encryption-aws-kms-key-id': 'key-1'
    })
  })
})

describe('presignParts', () => {
  it('signs the exact length of each part, and no checksum', async () => {
    const signing = {
      ...target,
      uploadId: 'u-1',
      sizeBytes: 12,
      partSizeBytes: 5,
      ttlSeconds: 60
    }
    const parts = await presignParts(client, signing, [1, 3])

    expect(parts.map(({ partNumber, sizeBytes }) => [partNumber, sizeBytes])).toEqual([
      [1, 5],
      [3, 2]
    ])
    for (const { url } of parts) {
      expect(signedHeaders(url)).toBe('content-length;host')
      expect(url).not.toMatch(/checksum/i)
    }
  })
})

describe('createMultipartCommand', () => {
  it('opens the upload with the type, the access rule and the encryption', () => {
    expect(createMultipartCommand(strict, target, 'text/plain').input).toEqual({
      Bucket: 'bucket',
      Key: 'tenants/t1/file',
      ContentType: 'text/plain',
      ACL: 'public-read',
      ServerSideEncryption: 'aws:kms',
      SSEKMSKeyId: 'key-1'
    })
    expect(createMultipartCommand(plain, target, 'text/plain').input).toEqual({
      Bucket: 'bucket',
      Key: 'tenants/t1/file',
      ContentType: 'text/plain'
    })
  })
})

describe('the URLs are the ones the SDK signs for the same command at the same instant', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-01-02T03:04:05Z'), doNotFake: ['nextTick'] })
  })
  afterEach(() => {
    jest.useRealTimers()
  })

  it('signs a single upload over the type, the length and the condition', async () => {
    const command = withoutPutChecksum(
      new PutObjectCommand({
        Bucket: 'bucket',
        Key: 'tenants/t1/file',
        ContentType: 'text/plain',
        ContentLength: 5,
        IfNoneMatch: '*'
      })
    )
    const expected = await getSignedUrl(client, command, {
      expiresIn: 60,
      signableHeaders: new Set(['content-type', 'content-length', 'if-none-match'])
    })

    const { url } = await presignPut(client, plain, target, file, 60)

    expect(url).toBe(expected)
  })

  it('signs a part over its length and the lifetime it was given', async () => {
    const command = withoutPartChecksum(
      new UploadPartCommand({
        Bucket: 'bucket',
        Key: 'tenants/t1/file',
        UploadId: 'u-1',
        PartNumber: 1,
        ContentLength: 5
      })
    )
    const expected = await getSignedUrl(client, command, {
      expiresIn: 77,
      signableHeaders: new Set(['content-length'])
    })

    const [part] = await presignParts(
      client,
      { ...target, uploadId: 'u-1', sizeBytes: 12, partSizeBytes: 5, ttlSeconds: 77 },
      [1]
    )

    expect(part?.url).toBe(expected)
  })
})
