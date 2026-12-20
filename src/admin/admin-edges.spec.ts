/**
 * @fileoverview The edges the module-level specs cannot reach through a real client: an endpoint that
 * is not a URL, the failure mapping taken case by case, and a probe that fails with a non-storage error.
 * @layer admin
 */
import { applyDefaults } from '../server/config/apply-defaults'
import { StorageException } from '../server/errors/storage-exception'
import type { BucketLifecycleService } from '../server/services/bucket-lifecycle.service'
import type { StorageService } from '../server/services/storage.service'
import { STORAGE_ERROR_CODES } from '../shared/constants/error-codes.constants'
import { probeFailureOf } from './bucket-probe'
import { describeStorageConfig } from './config-description'
import type { ResolvedAdminOptions } from './interfaces/admin-options.interface'
import { StorageAdminService } from './storage-admin.service'

const admin: ResolvedAdminOptions = {
  probeTimeoutMs: 50,
  degradedAboveMs: 500,
  maxRules: 10,
  providerLabel: undefined
}

const core = applyDefaults({
  endpoint: 'https://s3.example.com',
  region: 'us-east-1',
  bucket: 'bucket',
  credentials: { accessKeyId: 'AK', secretAccessKey: 'SK' }
})

describe('describeStorageConfig', () => {
  it('names an endpoint that is not a URL as other, with no host and no TLS', () => {
    expect(
      describeStorageConfig(
        applyDefaults({
          endpoint: 'not a url',
          region: 'us-east-1',
          bucket: 'bucket',
          credentials: { accessKeyId: 'AK', secretAccessKey: 'SK' }
        }),
        admin
      )
    ).toMatchObject({
      provider: 'other',
      endpointHost: '',
      isTls: false
    })
  })
})

describe('probeFailureOf', () => {
  const failure = (code: string, details?: Record<string, unknown>): StorageException =>
    new StorageException(code as never, undefined, details)

  it.each([
    [STORAGE_ERROR_CODES.STORAGE_NOT_CONFIGURED, undefined, 'not_configured'],
    [STORAGE_ERROR_CODES.STORAGE_BUCKET_NOT_FOUND, undefined, 'not_found'],
    [STORAGE_ERROR_CODES.STORAGE_BUCKET_ACCESS_DENIED, undefined, 'access_denied'],
    [STORAGE_ERROR_CODES.STORAGE_BUCKET_REGION_MISMATCH, undefined, 'region_mismatch'],
    [STORAGE_ERROR_CODES.STORAGE_TIMEOUT, undefined, 'timeout'],
    [STORAGE_ERROR_CODES.STORAGE_PROVIDER_ERROR, undefined, 'unreachable'],
    [STORAGE_ERROR_CODES.STORAGE_PROVIDER_ERROR, { httpStatus: 503 }, 'error'],
    [STORAGE_ERROR_CODES.STORAGE_VALIDATION_FAILED, undefined, 'error']
  ])('maps %s %j to %s', (code, details, reason) => {
    expect(probeFailureOf(failure(code, details))).toBe(reason)
  })
})

describe('StorageAdminService.checkBucket on a probe that fails with a plain error', () => {
  it('rethrows it, since it is not an answer of the provider', async () => {
    const storage = Object.assign(Object.create(null) as StorageService, {
      checkBucket: () => Promise.reject(new Error('internal'))
    })
    const lifecycleStub = Object.create(null) as BucketLifecycleService
    const service = new StorageAdminService(core, admin, storage, lifecycleStub)
    await expect(service.checkBucket()).rejects.toThrow('internal')
    await expect(service.checkBucket()).rejects.toThrow('internal')
  })
})
