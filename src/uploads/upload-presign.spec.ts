/**
 * @fileoverview What an upload URL signs, read from URLs the SDK's own presigner builds.
 * @layer uploads
 */
import { S3Client } from '@aws-sdk/client-s3'
import type { ResolvedBymaxStorageOptions } from '../server/config/resolved-options'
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
