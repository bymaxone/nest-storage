/**
 * @fileoverview Unit tests for `BymaxStorageModule.forRoot` — provider wiring,
 * the public DI surface, validator/scanner tokens, and credential tolerance.
 * @layer server/module
 */
import { Logger } from '@nestjs/common'
import type { Type } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { S3Client } from '@aws-sdk/client-s3'
import { BymaxStorageModule } from './bymax-storage.module'
import {
  BYMAX_STORAGE_FILE_SCANNER,
  BYMAX_STORAGE_IDEMPOTENCY_CACHE,
  BYMAX_STORAGE_OPTIONS,
  BYMAX_STORAGE_S3_CLIENT,
  BYMAX_STORAGE_UPLOAD_VALIDATORS
} from './bymax-storage.constants'
import { S3ClientProvider } from './providers/s3-client.provider'
import { KeyResolverService } from './services/key-resolver.service'
import { StorageService } from './services/storage.service'
import { SignedUrlService } from './services/signed-url.service'
import { StorageObserver } from './observability/storage-observer'
import { IdempotencyCache } from './utils/idempotency-cache'
import { StorageException } from './errors/storage-exception'
import type { ResolvedBymaxStorageOptions } from './config/resolved-options'
import type { IFileScanner } from './interfaces/file-scanner.interface'
import type { IUploadValidator } from './interfaces/upload-validator.interface'
import type { BymaxStorageModuleOptions } from './interfaces/storage-module-options.interface'

const base: BymaxStorageModuleOptions = {
  endpoint: 'http://localhost',
  region: 'us-east-1',
  bucket: 'b',
  credentials: { accessKeyId: 'k', secretAccessKey: 's' }
}

describe('BymaxStorageModule', () => {
  it('should wire the internal providers and the public DI surface when configured', async () => {
    // Configured module — every provider resolves, raw client is live.
    const moduleRef = await Test.createTestingModule({
      imports: [BymaxStorageModule.forRoot(base)]
    }).compile()

    expect(moduleRef.get<ResolvedBymaxStorageOptions>(BYMAX_STORAGE_OPTIONS).bucket).toBe('b')
    expect(moduleRef.get(S3ClientProvider)).toBeInstanceOf(S3ClientProvider)
    expect(moduleRef.get(KeyResolverService)).toBeInstanceOf(KeyResolverService)
    expect(moduleRef.get(BYMAX_STORAGE_S3_CLIENT)).toBeInstanceOf(S3Client)
    expect(moduleRef.get(BYMAX_STORAGE_UPLOAD_VALIDATORS)).toEqual([])
    expect(moduleRef.get(BYMAX_STORAGE_FILE_SCANNER)).toBeNull()
    // The idempotency-cache factory must produce a real IdempotencyCache instance,
    // not undefined — deduplicated uploads depend on it.
    expect(moduleRef.get(BYMAX_STORAGE_IDEMPOTENCY_CACHE)).toBeInstanceOf(IdempotencyCache)

    await moduleRef.close()
  })

  it('should export the public DI surface (facades, options, and consumer tokens)', () => {
    // buildExports must return the full public surface, not an empty array — a consumer
    // importing the module can only inject what is exported.
    const dynamicModule = BymaxStorageModule.forRoot(base)
    expect(dynamicModule.exports).toEqual(
      expect.arrayContaining([
        StorageService,
        SignedUrlService,
        BYMAX_STORAGE_OPTIONS,
        BYMAX_STORAGE_S3_CLIENT,
        BYMAX_STORAGE_UPLOAD_VALIDATORS,
        BYMAX_STORAGE_FILE_SCANNER,
        // What the `uploads` subpath injects.
        S3ClientProvider,
        KeyResolverService,
        StorageObserver
      ])
    )
  })

  it('should export every symbol token the package barrel re-exports', async () => {
    // The barrel and `buildExports()` are separate lists, and a symbol in the first but
    // absent from the second is a public name whose injection raises
    // `UnknownDependenciesException` at bootstrap: `@Global()` auto-imports the module, it
    // does not publish a provider the module withheld. No other check covers this, because
    // nothing internal injects through the barrel — a token can be missing from `exports`
    // while typecheck, lint, coverage and the published-surface script all pass.
    const barrel: Record<string, unknown> = await import('./index')
    const exported = new Set(BymaxStorageModule.forRoot(base).exports ?? [])
    const symbolTokens = Object.entries(barrel).filter(
      (entry): entry is [string, symbol] => typeof entry[1] === 'symbol'
    )

    expect(symbolTokens.length).toBeGreaterThan(0)
    expect(symbolTokens.filter(([, token]) => !exported.has(token)).map(([name]) => name)).toEqual(
      []
    )
  })

  it('should export every injectable class the package barrel re-exports', async () => {
    // The symbol-token check above cannot see a class token: a service the barrel publishes and
    // `buildExports()` withholds fails at the consumer's bootstrap, exactly like a missing symbol.
    // A class is injectable when Nest's `@Injectable()` marked it; one that is public but must
    // not be injected from the module goes on this list, with the reason.
    const notInjectedFromTheModule: Record<string, string> = {}
    const barrel: Record<string, unknown> = await import('./index')
    const exported = new Set(BymaxStorageModule.forRoot(base).exports ?? [])
    const injectables = Object.entries(barrel).filter(
      (entry): entry is [string, Type] =>
        typeof entry[1] === 'function' &&
        Reflect.getMetadata('__injectable__', entry[1]) === true &&
        !(entry[0] in notInjectedFromTheModule)
    )

    expect(injectables.length).toBeGreaterThan(0)
    expect(injectables.filter(([, cls]) => !exported.has(cls)).map(([name]) => name)).toEqual([])
  })

  it('should resolve the raw-client token to null when credentials are missing', async () => {
    // Unconfigured module — getClientOrNull null branch.
    const moduleRef = await Test.createTestingModule({
      imports: [
        BymaxStorageModule.forRoot({
          ...base,
          credentials: { accessKeyId: '', secretAccessKey: '' }
        })
      ]
    }).compile()

    expect(moduleRef.get(BYMAX_STORAGE_S3_CLIENT)).toBeNull()

    await moduleRef.close()
  })

  it('should expose configured validators and the scanner implementation', async () => {
    // Provided branch of the validator/scanner `??` fallbacks.
    const validator: IUploadValidator = { name: 'v', validate: () => Promise.resolve({ ok: true }) }
    const scanner: IFileScanner = {
      scan: () => Promise.resolve({ status: 'clean', engine: 'noop' })
    }
    const moduleRef = await Test.createTestingModule({
      imports: [
        BymaxStorageModule.forRoot({
          ...base,
          validation: { customValidators: [validator] },
          scanner: { impl: scanner }
        })
      ]
    }).compile()

    // The module hands out a copy of each validator: it keeps the name and runs the validator's own validate.
    const exposed = moduleRef.get<IUploadValidator[]>(BYMAX_STORAGE_UPLOAD_VALIDATORS)
    expect(exposed).toHaveLength(1)
    expect(exposed[0]?.name).toBe('v')
    expect(await exposed[0]?.validate({ key: 'k', contentType: 'text/plain' })).toStrictEqual({
      ok: true
    })
    // The module hands out a copy of the scanner implementation too: its `scan` is bound to the implementation.
    const exposedScanner = moduleRef.get<IFileScanner>(BYMAX_STORAGE_FILE_SCANNER)
    const scanInput = {
      mode: 'pre-upload',
      key: 'k',
      bucket: 'b',
      contentType: 'text/plain'
    } as const
    expect(await exposedScanner.scan(scanInput)).toStrictEqual(await scanner.scan(scanInput))

    await moduleRef.close()
  })

  it('should throw when the options are invalid', () => {
    // forRoot delegates to validateOptions.
    expect(() => BymaxStorageModule.forRoot({ ...base, endpoint: '' })).toThrow(StorageException)
  })

  const cleanScanner: IFileScanner = {
    scan: () => Promise.resolve({ status: 'clean', engine: 't' })
  }
  const refusedConfigurations: [string, unknown][] = [
    [
      'a size limit of NaN, which would switch the limit off',
      { validation: { maxSizeBytes: Number.NaN } }
    ],
    [
      'a multipart queue of Infinity, which would keep the process busy on the first upload',
      { multipart: { queueSize: Infinity } }
    ],
    [
      'a scanner mode that is a typo, which would leave every upload unscanned',
      { scanner: { impl: cleanScanner, mode: 'preupload' } }
    ],
    [
      'a scanner with no implementation, which would leave scanning off',
      { scanner: { impl: undefined } }
    ]
  ]
  it.each(refusedConfigurations)('refuses to boot with %s', (_what, extra) => {
    // `NaN` on a size limit would switch the limit off, and `Infinity` as a multipart queue would keep the
    // process busy from the first multipart upload; `forRoot` refuses both.
    let thrown: unknown
    try {
      BymaxStorageModule.forRoot({ ...base, ...(extra as Partial<BymaxStorageModuleOptions>) })
    } catch (error) {
      thrown = error
    }

    expect(thrown).toMatchObject({ code: 'STORAGE_INVALID_CONFIG' })
  })

  describe('signedUrls.maxTtlSeconds above the SigV4 limit', () => {
    let warn: jest.SpyInstance<void, [message: unknown, ...optionalParams: unknown[]]>

    beforeEach(() => {
      warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    })

    async function resolvedFor(maxTtlSeconds: number): Promise<ResolvedBymaxStorageOptions> {
      const moduleRef = await Test.createTestingModule({
        imports: [BymaxStorageModule.forRoot({ ...base, signedUrls: { maxTtlSeconds } })]
      }).compile()
      return moduleRef.get<ResolvedBymaxStorageOptions>(BYMAX_STORAGE_OPTIONS)
    }

    it('should not warn at exactly 604800', async () => {
      const resolved = await resolvedFor(604_800)
      expect(resolved.signedUrls.maxTtlSeconds).toBe(604_800)
      expect(warn).not.toHaveBeenCalled()
    })

    it('should clamp 604801 to 604800 and warn once, naming both values', async () => {
      const resolved = await resolvedFor(604_801)
      expect(resolved.signedUrls.maxTtlSeconds).toBe(604_800)
      expect(warn).toHaveBeenCalledTimes(1)
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'STORAGE_TTL_CLAMPED',
          message:
            'signedUrls.maxTtlSeconds exceeds the SigV4 presigned-URL limit; the limit is used instead',
          configuredSeconds: 604_801,
          appliedSeconds: 604_800
        })
      )
    })

    it('should warn once per init, not per resolved read', async () => {
      const moduleRef = await Test.createTestingModule({
        imports: [BymaxStorageModule.forRoot({ ...base, signedUrls: { maxTtlSeconds: 2_592_000 } })]
      }).compile()
      moduleRef.get(StorageService)
      moduleRef.get(SignedUrlService)
      moduleRef.get(StorageService)
      expect(warn).toHaveBeenCalledTimes(1)
    })

    it('should clamp and warn once through forRootAsync as well', async () => {
      const moduleRef = await Test.createTestingModule({
        imports: [
          BymaxStorageModule.forRootAsync({
            useFactory: () => ({ ...base, signedUrls: { maxTtlSeconds: 1_000_000 } })
          })
        ]
      }).compile()
      const resolved = moduleRef.get<ResolvedBymaxStorageOptions>(BYMAX_STORAGE_OPTIONS)
      expect(resolved.signedUrls.maxTtlSeconds).toBe(604_800)
      expect(warn).toHaveBeenCalledTimes(1)
    })
  })
})

describe('BymaxStorageModule: a group key that is set to undefined', () => {
  it('signs a URL with the default ceiling, not X-Amz-Expires=NaN', async () => {
    // A key set to undefined must not overwrite the default: it would resolve to NaN and put `X-Amz-Expires=NaN` in every URL.
    const moduleRef = await Test.createTestingModule({
      imports: [
        BymaxStorageModule.forRoot({
          ...base,
          // An explicit undefined is outside the exactOptionalPropertyTypes type, but a JavaScript caller can pass it.
          signedUrls: { maxTtlSeconds: undefined } as unknown as NonNullable<
            BymaxStorageModuleOptions['signedUrls']
          >
        })
      ]
    }).compile()
    await moduleRef.init()

    try {
      const url = await moduleRef.get(SignedUrlService).getDownloadUrl({ key: 'k' })
      const text = typeof url === 'string' ? url : url.url

      expect(new URL(text).searchParams.get('X-Amz-Expires')).toBe('300')
    } finally {
      await moduleRef.close()
    }
  })
})
