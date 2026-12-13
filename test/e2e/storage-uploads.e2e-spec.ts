/**
 * @fileoverview End-to-end suite of the scoped upload reads against a live MinIO container: the
 * download link and the header it signs, the parts of an unfinished upload and the bytes in use.
 * @layer test/e2e
 */
import {
  AbortMultipartUploadCommand,
  CreateMultipartUploadCommand,
  type S3Client,
  UploadPartCommand
} from '@aws-sdk/client-s3'
import { Test, type TestingModule } from '@nestjs/testing'
import {
  BYMAX_STORAGE_S3_CLIENT,
  BymaxStorageModule,
  providerRecipes,
  STORAGE_ERROR_CODES,
  StorageService
} from '@bymax-one/nest-storage'
import { BymaxStorageUploadsModule, UploadSessionService } from '@bymax-one/nest-storage/uploads'
import { startMinio, type MinioHandle } from './fixtures/minio-container'

/** The module's key prefix, so that the suite proves callers' keys are relative to it. */
const KEY_PREFIX = 'app/'
const SCOPE = { prefix: 'tenants/acme' }

describe('Storage E2E — scoped upload reads', () => {
  let minio: MinioHandle
  let moduleRef: TestingModule
  let storage: StorageService
  let uploads: UploadSessionService
  let client: S3Client

  const put = (key: string, body: string): Promise<unknown> =>
    storage.upload({ key, body: Buffer.from(body), contentType: 'text/plain' })

  beforeAll(async () => {
    minio = await startMinio()
    moduleRef = await Test.createTestingModule({
      imports: [
        BymaxStorageModule.forRoot({
          ...providerRecipes.minio({
            endpoint: minio.endpoint,
            bucket: minio.bucket,
            accessKeyId: minio.accessKeyId,
            secretAccessKey: minio.secretAccessKey
          }),
          keyPrefix: KEY_PREFIX
        }),
        BymaxStorageUploadsModule.forRoot()
      ]
    }).compile()
    await moduleRef.init()
    storage = moduleRef.get(StorageService)
    uploads = moduleRef.get(UploadSessionService)
    client = moduleRef.get<S3Client>(BYMAX_STORAGE_S3_CLIENT)
  }, 60_000)

  afterAll(async () => {
    await moduleRef?.close()
    await minio?.container.stop()
  })

  it('issues a download link that offers the file under the given name', async () => {
    await put('tenants/acme/report', 'hello')
    const { url } = await uploads.getDownloadUrl({
      scope: SCOPE,
      key: 'tenants/acme/report',
      fileName: 'résumé "final".txt'
    })
    const response = await fetch(url)
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('hello')
    expect(response.headers.get('content-disposition')).toBe(
      `attachment; filename="r_sum_ _final_.txt"; filename*=UTF-8''r%C3%A9sum%C3%A9%20%22final%22.txt`
    )
  })

  it('lists the parts already sent, and reports an upload that has ended', async () => {
    const key = 'tenants/acme/video'
    const target = { Bucket: minio.bucket, Key: `${KEY_PREFIX}${key}` }
    const { UploadId } = await client.send(new CreateMultipartUploadCommand(target))
    const uploadId = UploadId ?? ''
    const sent = await client.send(
      new UploadPartCommand({ ...target, UploadId: uploadId, PartNumber: 1, Body: 'first' })
    )

    expect(await uploads.listParts({ scope: SCOPE, key, uploadId })).toEqual({
      items: [{ partNumber: 1, etag: sent.ETag, sizeBytes: 5 }],
      nextCursor: null
    })

    await client.send(new AbortMultipartUploadCommand({ ...target, UploadId: uploadId }))
    await expect(uploads.listParts({ scope: SCOPE, key, uploadId })).rejects.toMatchObject({
      code: STORAGE_ERROR_CODES.STORAGE_UPLOAD_NOT_FOUND
    })
  })

  it('does not list an upload through a key of another scope', async () => {
    const target = { Bucket: minio.bucket, Key: `${KEY_PREFIX}tenants/acme/draft` }
    const { UploadId } = await client.send(new CreateMultipartUploadCommand(target))
    const uploadId = UploadId ?? ''
    await client.send(
      new UploadPartCommand({ ...target, UploadId: uploadId, PartNumber: 1, Body: 'first' })
    )

    await expect(
      uploads.listParts({
        scope: { prefix: 'tenants/other' },
        key: 'tenants/other/draft',
        uploadId
      })
    ).rejects.toMatchObject({ code: STORAGE_ERROR_CODES.STORAGE_UPLOAD_NOT_FOUND })
    await client.send(new AbortMultipartUploadCommand({ ...target, UploadId: uploadId }))
  })

  it('counts the objects of one scope and none of a neighbour', async () => {
    await put('tenants/usage/a', 'abc')
    await put('tenants/usage/nested/b', 'defgh')
    await put('tenants/usage-other/c', 'not counted')

    expect(await uploads.measureUsage({ scope: { prefix: 'tenants/usage' } })).toEqual({
      bytes: 8,
      objectCount: 2,
      isComplete: true,
      cursor: null
    })
  })
})
