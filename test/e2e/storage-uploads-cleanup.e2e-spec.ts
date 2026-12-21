/**
 * @fileoverview End-to-end suite of the cleanup of unconfirmed uploads against a live MinIO
 * container: the tag a single upload URL signs, what the store does with a request that drops or
 * changes it, and that `confirm` removes the tag.
 * @layer test/e2e
 */
import {
  GetObjectTaggingCommand,
  PutBucketLifecycleConfigurationCommand,
  PutObjectTaggingCommand,
  type S3Client,
  type Tag
} from '@aws-sdk/client-s3'
import { Global, Module } from '@nestjs/common'
import { Test, type TestingModule } from '@nestjs/testing'
import {
  BYMAX_STORAGE_S3_CLIENT,
  BucketLifecycleService,
  BymaxStorageModule,
  providerRecipes,
  STORAGE_ERROR_CODES
} from '@bymax-one/nest-storage'
import {
  abandonedUploadRule,
  abandonedUploadRuleInput,
  BYMAX_STORAGE_UPLOADS_AUDIT_SINK,
  BymaxStorageUploadsModule,
  UploadSessionService,
  type UploadPlan
} from '@bymax-one/nest-storage/uploads'
import { startMinio, type MinioHandle } from './fixtures/minio-container'

const SCOPE = { prefix: 'tenants/acme' }
const ACTOR = { id: 'user-1' }
const KEY_PREFIX = 'app/'
@Global()
@Module({
  providers: [{ provide: BYMAX_STORAGE_UPLOADS_AUDIT_SINK, useValue: { record: () => undefined } }],
  exports: [BYMAX_STORAGE_UPLOADS_AUDIT_SINK]
})
class AuditModule {}

const CLEANUP = { provider: 'minio', expireAfterDays: 3 } as const

function single(plan: UploadPlan): Extract<UploadPlan, { kind: 'single' }> {
  expect(plan.kind).toBe('single')
  return plan as Extract<UploadPlan, { kind: 'single' }>
}

/** `PUT` to a signed URL. `fetch` sets the length of the body it is given itself. */
function send(url: string, body: string, headers: Record<string, string>): Promise<Response> {
  const sent = Object.fromEntries(
    Object.entries(headers).filter(([name]) => name !== 'Content-Length')
  )
  return fetch(url, { method: 'PUT', body, headers: sent })
}

describe('Storage E2E — cleanup of unconfirmed uploads', () => {
  let minio: MinioHandle
  let moduleRef: TestingModule
  let uploads: UploadSessionService
  let client: S3Client

  const begin = async (): Promise<Extract<UploadPlan, { kind: 'single' }>> =>
    single(
      await uploads.begin({ scope: SCOPE, actor: ACTOR, contentType: 'text/plain', sizeBytes: 5 })
    )

  const tagsOf = async (key: string): Promise<Record<string, string | undefined>> => {
    const { TagSet } = await client.send(
      new GetObjectTaggingCommand({ Bucket: minio.bucket, Key: `${KEY_PREFIX}${key}` })
    )
    return Object.fromEntries((TagSet ?? []).map(({ Key, Value }) => [Key, Value]))
  }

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
        AuditModule,
        BymaxStorageUploadsModule.forRoot({ abandonedCleanup: CLEANUP })
      ]
    }).compile()
    await moduleRef.init()
    uploads = moduleRef.get(UploadSessionService)
    client = moduleRef.get<S3Client>(BYMAX_STORAGE_S3_CLIENT)
  }, 60_000)

  afterAll(async () => {
    await moduleRef?.close()
    await minio?.container.stop()
  })

  it('signs the tag into the upload and stores it with the object', async () => {
    const plan = await begin()
    expect(plan.requiredHeaders['x-amz-tagging']).toBe('bymax-upload=pending')
    expect((await send(plan.url, 'first', plan.requiredHeaders)).status).toBe(200)
    expect(await tagsOf(plan.key)).toEqual({ 'bymax-upload': 'pending' })
  })

  it('refuses a request that leaves the tag out, and one that changes it', async () => {
    const plan = await begin()
    const { 'x-amz-tagging': _tag, ...without } = plan.requiredHeaders
    expect((await send(plan.url, 'first', without)).status).toBe(400)
    const other = { ...plan.requiredHeaders, 'x-amz-tagging': 'bymax-upload=done' }
    expect((await send(plan.url, 'first', other)).status).toBe(403)
  })

  it('removes the tag when the object is confirmed', async () => {
    const plan = await begin()
    await send(plan.url, 'first', plan.requiredHeaders)
    await uploads.confirm({
      scope: SCOPE,
      actor: ACTOR,
      key: plan.key,
      expected: { contentType: 'text/plain', sizeBytes: 5 }
    })
    expect(await tagsOf(plan.key)).toEqual({})
  })

  it('keeps the tags a host added, in their order, and confirms again without touching them', async () => {
    const plan = await begin()
    await send(plan.url, 'first', plan.requiredHeaders)
    const Key = `${KEY_PREFIX}${plan.key}`
    const host = [
      { Key: 'team', Value: 'a b' },
      { Key: 'zone', Value: '' }
    ]
    await client.send(
      new PutObjectTaggingCommand({
        Bucket: minio.bucket,
        Key,
        Tagging: {
          TagSet: [host[0] as Tag, { Key: 'bymax-upload', Value: 'pending' }, host[1] as Tag]
        }
      })
    )
    const request = {
      scope: SCOPE,
      actor: ACTOR,
      key: plan.key,
      expected: { contentType: 'text/plain', sizeBytes: 5 }
    }
    await uploads.confirm(request)
    const read = async (): Promise<Tag[]> =>
      (await client.send(new GetObjectTaggingCommand({ Bucket: minio.bucket, Key }))).TagSet ?? []
    expect(await read()).toEqual(host)
    await uploads.confirm(request)
    expect(await read()).toEqual(host)
  })

  it('leaves nothing behind when the confirm refuses the object', async () => {
    const plan = await begin()
    await send(plan.url, 'first', plan.requiredHeaders)
    await expect(
      uploads.confirm({
        scope: SCOPE,
        actor: ACTOR,
        key: plan.key,
        expected: { contentType: 'text/plain', sizeBytes: 6 }
      })
    ).rejects.toMatchObject({ code: STORAGE_ERROR_CODES.STORAGE_UPLOAD_MISMATCH })
    await expect(tagsOf(plan.key)).rejects.toMatchObject({ name: 'NoSuchKey' })
  })

  it('has the store accept the rule the module builds', async () => {
    const rule = abandonedUploadRule(CLEANUP, { id: 'abandoned-uploads', prefix: KEY_PREFIX })
    await expect(
      client.send(
        new PutBucketLifecycleConfigurationCommand({
          Bucket: minio.bucket,
          LifecycleConfiguration: { Rules: [rule] }
        })
      )
    ).resolves.toBeDefined()
  })

  it('installs the rule through upsert and keeps the rules already in the bucket', async () => {
    const lifecycle = moduleRef.get(BucketLifecycleService)
    await lifecycle.upsert({ id: 'keep-me', prefix: 'scratch/', expirationDays: 30 })
    await lifecycle.upsert(
      abandonedUploadRuleInput(CLEANUP, { id: 'abandoned-uploads', prefix: '' })
    )
    const rules = await lifecycle.get()
    expect(rules.map((rule) => rule.ID).sort()).toEqual(['abandoned-uploads', 'keep-me'])
    const installed = rules.find((rule) => rule.ID === 'abandoned-uploads')
    expect(installed).not.toHaveProperty('isOutsideKeyPrefix')
    expect(installed?.Filter?.And?.Tags).toEqual([{ Key: 'bymax-upload', Value: 'pending' }])
    expect(installed?.Expiration?.Days).toBe(3)
  })

  it('stores a tag with no prefix, on a module with no keyPrefix, as a plain Tag filter', async () => {
    const bare = await Test.createTestingModule({
      imports: [
        BymaxStorageModule.forRoot(
          providerRecipes.minio({
            endpoint: minio.endpoint,
            bucket: minio.bucket,
            accessKeyId: minio.accessKeyId,
            secretAccessKey: minio.secretAccessKey
          })
        )
      ]
    }).compile()
    await bare.init()
    try {
      const lifecycle = bare.get(BucketLifecycleService)
      await lifecycle.upsert(
        abandonedUploadRuleInput(CLEANUP, { id: 'abandoned-everywhere', prefix: '' })
      )
      const installed = (await lifecycle.get()).find((rule) => rule.ID === 'abandoned-everywhere')
      expect(installed?.Filter).toEqual({ Tag: { Key: 'bymax-upload', Value: 'pending' } })
      await lifecycle.remove('abandoned-everywhere')
    } finally {
      await bare.close()
    }
  })
})
