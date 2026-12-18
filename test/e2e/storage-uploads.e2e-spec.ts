/**
 * @fileoverview End-to-end suite of the scoped uploads against a live MinIO container: what a signed
 * upload URL accepts and refuses, the upload from `begin` to `confirm`, the download link, the parts
 * of an unfinished upload and the bytes in use.
 * @layer test/e2e
 */
import {
  AbortMultipartUploadCommand,
  CreateMultipartUploadCommand,
  type S3Client,
  UploadPartCommand
} from '@aws-sdk/client-s3'
import { Global, Module } from '@nestjs/common'
import { Test, type TestingModule } from '@nestjs/testing'
import {
  BYMAX_STORAGE_S3_CLIENT,
  BymaxStorageModule,
  providerRecipes,
  STORAGE_ERROR_CODES,
  StorageService
} from '@bymax-one/nest-storage'
import {
  BYMAX_STORAGE_UPLOADS_AUDIT_SINK,
  BymaxStorageUploadsModule,
  UploadSessionService,
  type UploadAuditEvent,
  type UploadPlan
} from '@bymax-one/nest-storage/uploads'
import { startMinio, type MinioHandle } from './fixtures/minio-container'

/** The module's key prefix, so that the suite proves callers' keys are relative to it. */
const KEY_PREFIX = 'app/'
const SCOPE = { prefix: 'tenants/acme' }
const ACTOR = { id: 'user-1' }
const MIB = 1024 * 1024

/** Every record the module wrote, in order. */
const audit: UploadAuditEvent[] = []

@Global()
@Module({
  providers: [
    {
      provide: BYMAX_STORAGE_UPLOADS_AUDIT_SINK,
      useValue: { record: (event: UploadAuditEvent) => void audit.push(event) }
    }
  ],
  exports: [BYMAX_STORAGE_UPLOADS_AUDIT_SINK]
})
class AuditModule {}

/** A plan of one kind; fails the test when the service answered the other. */
function planOf<K extends UploadPlan['kind']>(
  plan: UploadPlan,
  kind: K
): Extract<UploadPlan, { kind: K }> {
  expect(plan.kind).toBe(kind)
  return plan as Extract<UploadPlan, { kind: K }>
}

/** `PUT` to a signed URL. `fetch` sets the length of the body it is given itself. */
function send(
  url: string,
  body: string | Buffer,
  headers: Record<string, string>
): Promise<Response> {
  const sent = Object.fromEntries(
    Object.entries(headers).filter(([name]) => name !== 'Content-Length')
  )
  return fetch(url, { method: 'PUT', body, headers: sent })
}

describe('Storage E2E — scoped uploads', () => {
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
          keyPrefix: KEY_PREFIX,
          multipart: { thresholdBytes: 5 * MIB, partSizeBytes: 5 * MIB }
        }),
        AuditModule,
        BymaxStorageUploadsModule.forRoot({ maxPartsPerRequest: 1 })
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

  const begin = (contentType: string, sizeBytes: number): Promise<UploadPlan> =>
    uploads.begin({ scope: SCOPE, actor: ACTOR, contentType, sizeBytes })

  const confirm = (key: string, contentType: string, sizeBytes: number): Promise<unknown> =>
    uploads.confirm({ scope: SCOPE, actor: ACTOR, key, expected: { contentType, sizeBytes } })

  it('writes the key once through a single upload URL, and confirms what was written', async () => {
    audit.length = 0
    const plan = planOf(await begin('text/plain', 5), 'single')
    expect((await send(plan.url, 'first', plan.requiredHeaders)).status).toBe(200)

    const again = await send(plan.url, 'other', plan.requiredHeaders)
    expect(again.status).toBe(412)

    const stored = await confirm(plan.key, 'text/plain', 5)
    expect(stored).toMatchObject({ key: plan.key, sizeBytes: 5, contentType: 'text/plain' })
    expect(await confirm(plan.key, 'text/plain', 5)).toEqual(stored)
    const { url } = await uploads.getDownloadUrl({ scope: SCOPE, key: plan.key })
    expect(await (await fetch(url)).text()).toBe('first')
    expect(audit.map(({ action, outcome }) => `${action} ${outcome}`).slice(0, 4)).toEqual([
      'storage.upload.begin requested',
      'storage.upload.begin succeeded',
      'storage.upload.confirm requested',
      'storage.upload.confirm succeeded'
    ])
  })

  it.each([
    ['a longer body', 'longer', {}, 403],
    ['a shorter body', 'shor', {}, 403],
    ['another content type', 'right', { 'Content-Type': 'text/html' }, 403],
    ['no If-None-Match', 'right', { 'If-None-Match': undefined }, 400]
  ])('refuses %s on a single upload URL, and stores nothing', async (_, body, changed, status) => {
    const plan = planOf(await begin('text/plain', 5), 'single')
    const headers = JSON.parse(JSON.stringify({ ...plan.requiredHeaders, ...changed })) as Record<
      string,
      string
    >
    expect((await send(plan.url, body, headers)).status).toBe(status)
    await expect(confirm(plan.key, 'text/plain', 5)).rejects.toMatchObject({
      code: STORAGE_ERROR_CODES.STORAGE_OBJECT_NOT_FOUND
    })
  })

  it('deletes an object that is not what was declared', async () => {
    const plan = planOf(await begin('text/plain', 5), 'single')
    await send(plan.url, 'first', plan.requiredHeaders)

    await expect(confirm(plan.key, 'text/plain', 6)).rejects.toMatchObject({
      code: STORAGE_ERROR_CODES.STORAGE_UPLOAD_MISMATCH
    })
    await expect(confirm(plan.key, 'text/plain', 5)).rejects.toMatchObject({
      code: STORAGE_ERROR_CODES.STORAGE_OBJECT_NOT_FOUND
    })
  })

  it('puts a multipart upload together from URLs that take exactly their part', async () => {
    const file = Buffer.alloc(5 * MIB + 7, 'a')
    const plan = planOf(await begin('application/pdf', file.length), 'multipart')
    expect(plan.partCount).toBe(2)
    const [first] = plan.parts
    const { parts } = await uploads.signParts({
      scope: SCOPE,
      key: plan.key,
      uploadId: plan.uploadId,
      sizeBytes: file.length,
      partNumbers: [2]
    })
    const [second] = parts

    expect((await send(second!.url, Buffer.alloc(8), {})).status).toBe(403)
    const sent = await Promise.all([
      send(first!.url, file.subarray(0, first!.sizeBytes), {}),
      send(second!.url, file.subarray(first!.sizeBytes), {})
    ])
    expect(sent.map((response) => response.status)).toEqual([200, 200])

    const stored = await uploads.complete({
      scope: SCOPE,
      actor: ACTOR,
      key: plan.key,
      uploadId: plan.uploadId,
      parts: sent.map((response, at) => ({
        partNumber: at + 1,
        etag: response.headers.get('etag') ?? ''
      })),
      expected: { contentType: 'application/pdf', sizeBytes: file.length }
    })
    expect(stored).toMatchObject({ sizeBytes: file.length, contentType: 'application/pdf' })
  }, 30_000)

  it('drops an unfinished upload, and removes an object once', async () => {
    const plan = planOf(await begin('application/pdf', 6 * MIB), 'multipart')
    const ended = { scope: SCOPE, actor: ACTOR, key: plan.key, uploadId: plan.uploadId }
    await uploads.abort(ended)
    await uploads.abort(ended)
    await expect(
      uploads.listParts({ scope: SCOPE, key: plan.key, uploadId: plan.uploadId })
    ).rejects.toMatchObject({ code: STORAGE_ERROR_CODES.STORAGE_UPLOAD_NOT_FOUND })

    await put('tenants/acme/old', 'x')
    const target = { scope: SCOPE, actor: ACTOR, key: 'tenants/acme/old' }
    expect(await uploads.remove(target)).toEqual({ status: 'removed' })
    expect(await uploads.remove(target)).toEqual({ status: 'missing' })
  })
})
