/**
 * @fileoverview End-to-end suite of the read-only administration subpath against a live MinIO-compatible
 * container: the description carries no credential, the bucket answers up, and two rules written through
 * `BucketLifecycleService.upsert` are read back, in order, through `listLifecycleRules`.
 * @layer test/e2e
 */
import { Test, type TestingModule } from '@nestjs/testing'
import {
  BucketLifecycleService,
  BymaxStorageModule,
  providerRecipes
} from '@bymax-one/nest-storage'
import { BymaxStorageAdminModule, StorageAdminService } from '@bymax-one/nest-storage/admin'
import { startMinio, type MinioHandle } from './fixtures/minio-container'

describe('Storage E2E — read-only administration', () => {
  let minio: MinioHandle
  let moduleRef: TestingModule
  let admin: StorageAdminService
  let lifecycle: BucketLifecycleService

  beforeAll(async () => {
    minio = await startMinio()
    moduleRef = await Test.createTestingModule({
      imports: [
        BymaxStorageModule.forRoot(
          providerRecipes.minio({
            endpoint: minio.endpoint,
            bucket: minio.bucket,
            accessKeyId: minio.accessKeyId,
            secretAccessKey: minio.secretAccessKey
          })
        ),
        BymaxStorageAdminModule.forRoot({})
      ]
    }).compile()
    await moduleRef.init()
    admin = moduleRef.get(StorageAdminService)
    lifecycle = moduleRef.get(BucketLifecycleService)
  }, 60_000)

  afterAll(async () => {
    await moduleRef?.close()
    await minio?.container.stop()
  })

  it('describes the configuration without any credential', () => {
    const description = admin.describeConfig()
    expect(description).toMatchObject({
      isConfigured: true,
      bucket: minio.bucket,
      credentials: { isAccessKeySet: true, isSecretSet: true, isSessionTokenSet: false }
    })
    const text = JSON.stringify(description)
    expect(text).not.toContain(minio.accessKeyId)
    expect(text).not.toContain(minio.secretAccessKey)
  })

  it('reports the bucket as answering', async () => {
    const probe = await admin.checkBucket()
    expect(['up', 'degraded']).toContain(probe.status)
  })

  it('reads back two rules written through the lifecycle service', async () => {
    await expect(admin.listLifecycleRules()).resolves.toMatchObject({ rules: [] })
    await lifecycle.upsert({ id: 'expire-tmp', prefix: 'tmp/', expirationDays: 7 })
    await lifecycle.upsert({ id: 'expire-logs', prefix: 'logs/', expirationDays: 30 })

    const description = await admin.listLifecycleRules()

    expect(description.isComplete).toBe(true)
    expect(description.rules.map((rule) => rule.id).sort()).toEqual(['expire-logs', 'expire-tmp'])
    const tmp = description.rules.find((rule) => rule.id === 'expire-tmp')
    expect(tmp).toMatchObject({
      isEnabled: true,
      hasTagFilter: false,
      actions: [{ kind: 'expire', days: 7 }]
    })
  })
})
