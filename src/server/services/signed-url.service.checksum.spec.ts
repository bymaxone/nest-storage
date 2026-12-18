/**
 * @fileoverview The upload URLs `SignedUrlService` hands out carry no checksum of a body they have not seen,
 * read from URLs the SDK's own presigner builds on a client with the SDK's default checksum behaviour.
 * @layer server/services
 */
import { S3Client, type CreateMultipartUploadCommandOutput } from '@aws-sdk/client-s3'
import { Test } from '@nestjs/testing'
import { SignedUrlService } from './signed-url.service'
import { KeyResolverService } from './key-resolver.service'
import { S3ClientProvider } from '../providers/s3-client.provider'
import { BYMAX_STORAGE_OPTIONS } from '../bymax-storage.constants'
import type { ResolvedBymaxStorageOptions } from '../config/resolved-options'

/** A client that signs an empty body's CRC32 into a URL unless told not to. */
const client = new S3Client({
  region: 'us-east-1',
  credentials: { accessKeyId: 'test', secretAccessKey: 'test' }
})

async function service(): Promise<SignedUrlService> {
  const options: ResolvedBymaxStorageOptions = {
    endpoint: 'https://s3.amazonaws.com',
    region: 'us-east-1',
    bucket: 'bucket',
    credentials: { accessKeyId: 'AK', secretAccessKey: 'SK' },
    forcePathStyle: false,
    publicBaseUrl: 'https://s3.amazonaws.com',
    defaultPublicRead: false,
    keyPrefix: '',
    defaultCacheControl: 'no-cache',
    defaultContentDisposition: 'inline',
    signedUrls: { defaultGetTtlSeconds: 300, defaultPutTtlSeconds: 300, maxTtlSeconds: 604800 },
    multipart: { thresholdBytes: 5242880, partSizeBytes: 5242880, queueSize: 4 },
    requestChecksumCalculation: 'WHEN_SUPPORTED',
    responseChecksumValidation: 'WHEN_SUPPORTED',
    maxAttempts: 3,
    requestTimeoutMs: 30000,
    uploadIdleTimeoutMs: 30000,
    bodyIdleTimeoutMs: 30000,
    hasCredentials: true
  }
  const module = await Test.createTestingModule({
    providers: [
      SignedUrlService,
      { provide: BYMAX_STORAGE_OPTIONS, useValue: options },
      {
        provide: S3ClientProvider,
        useValue: { isConfigured: () => true, getClient: () => client }
      },
      { provide: KeyResolverService, useValue: { normalize: (key: string) => key } }
    ]
  }).compile()
  return module.get(SignedUrlService)
}

afterAll(() => {
  client.destroy()
})

describe('SignedUrlService upload URLs on the SDK default checksum settings', () => {
  it('getUploadUrl signs no checksum', async () => {
    const subject = await service()

    const { url } = await subject.getUploadUrl({ key: 'a/b.txt', contentType: 'text/plain' })

    expect(url).not.toMatch(/checksum/i)
  })

  it('getMultipartUploadUrls signs no checksum in a part URL or the complete URL', async () => {
    const created: CreateMultipartUploadCommandOutput = { UploadId: 'upload-1', $metadata: {} }
    Object.defineProperty(client, 'send', {
      value: jest.fn().mockResolvedValue(created),
      configurable: true
    })
    const subject = await service()

    const { partUrls, completeUrl } = await subject.getMultipartUploadUrls({
      key: 'a/b.bin',
      contentType: 'application/octet-stream',
      parts: 2
    })

    expect(partUrls).toHaveLength(2)
    for (const { url } of partUrls) expect(url).not.toMatch(/checksum/i)
    expect(completeUrl).not.toMatch(/checksum/i)
  })
})
