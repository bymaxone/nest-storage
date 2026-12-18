/**
 * @fileoverview The upload URLs `SignedUrlService` hands out carry no checksum of a body they have not seen,
 * read from URLs the SDK's own presigner builds on a client with the SDK's default checksum behaviour.
 * @layer server/services
 */
import { S3Client } from '@aws-sdk/client-s3'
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
  const options = {
    bucket: 'bucket',
    signedUrls: { defaultGetTtlSeconds: 300, defaultPutTtlSeconds: 300, maxTtlSeconds: 604800 },
    keyPrefix: '',
    hasCredentials: true,
    region: 'us-east-1'
  } as unknown as ResolvedBymaxStorageOptions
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
    jest.spyOn(client, 'send').mockImplementation(() => Promise.resolve({ UploadId: 'upload-1' }) as never)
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
