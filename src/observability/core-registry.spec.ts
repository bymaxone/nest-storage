/**
 * @fileoverview The documented metrics setup, booted with the real `BymaxCoreModule`: the collectors
 * of `StorageMetrics` land on the registry the application's scrape endpoint serves.
 * @layer observability
 */
import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { BymaxCoreModule } from '@bymax-one/nest-core'
import { BymaxStorageModule } from '../server/bymax-storage.module'
import { StorageMetrics } from './storage-metrics'

describe('StorageMetrics under BymaxCoreModule', () => {
  let app: INestApplication | undefined

  afterEach(async () => {
    await app?.close()
    app = undefined
  })

  /*
   * A registry of another client package would take the registration and never serve these series.
   */
  it('serves the storage series on the scrape endpoint of the core module', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        BymaxCoreModule.forRoot({ metrics: { enabled: true } }),
        BymaxStorageModule.forRoot({
          endpoint: 'http://127.0.0.1:1',
          region: 'us-east-1',
          bucket: 'b',
          credentials: { accessKeyId: 'k', secretAccessKey: 's' }
        })
      ],
      providers: [StorageMetrics]
    }).compile()
    app = moduleRef.createNestApplication()
    await app.listen(0, '127.0.0.1')

    const response = await fetch(`${await app.getUrl()}/metrics`)
    const body = await response.text()

    expect(response.status).toBe(200)
    expect(body).toContain('# TYPE bymax_storage_operations_total counter')
    expect(body).toContain('# TYPE bymax_storage_operation_duration_seconds histogram')
  })
})
