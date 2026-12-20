/**
 * @fileoverview The admin module: its options and bounds, the wiring of both configuration paths, and
 * the rule that the server entry never imports the admin subpath.
 * @layer admin
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { type DynamicModule, Module } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { BymaxStorageModule } from '../server/bymax-storage.module'
import { STORAGE_ERROR_CODES } from '../shared/constants/error-codes.constants'
import { BYMAX_STORAGE_ADMIN_OPTIONS } from './admin.constants'
import { BymaxStorageAdminModule } from './admin.module'
import * as barrel from './index'
import type {
  BymaxStorageAdminModuleOptions,
  BymaxStorageAdminOptionsFactory,
  ResolvedAdminOptions
} from './interfaces/admin-options.interface'
import { StorageAdminService } from './storage-admin.service'

const core = (): DynamicModule =>
  BymaxStorageModule.forRoot({
    endpoint: 'https://s3.example.com',
    region: 'us-east-1',
    bucket: 'bucket',
    credentials: { accessKeyId: 'AK', secretAccessKey: 'SK' }
  })

async function resolved(admin: DynamicModule): Promise<ResolvedAdminOptions> {
  const moduleRef = await Test.createTestingModule({ imports: [core(), admin] }).compile()
  const options = moduleRef.get<ResolvedAdminOptions>(BYMAX_STORAGE_ADMIN_OPTIONS)
  await moduleRef.close()
  return options
}

const boot = async (options: unknown): Promise<ResolvedAdminOptions> =>
  resolved(BymaxStorageAdminModule.forRoot(options as BymaxStorageAdminModuleOptions))

const matching = (shape: object): unknown => expect.objectContaining(shape)

const invalid = (reason: unknown): unknown =>
  matching({
    code: STORAGE_ERROR_CODES.STORAGE_INVALID_CONFIG,
    response: matching({ error: matching({ details: matching({ reason }) }) })
  })

describe('BymaxStorageAdminModule', () => {
  it('registers the service on the storage module', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [core(), BymaxStorageAdminModule.forRoot()]
    }).compile()
    expect(moduleRef.get(StorageAdminService).describeConfig().bucket).toBe('bucket')
    await moduleRef.close()
  })

  it('has the documented defaults', async () => {
    expect(await boot(undefined)).toEqual({
      probeTimeoutMs: 2000,
      degradedAboveMs: 500,
      maxRules: 1000,
      providerLabel: undefined
    })
  })

  it('takes each option given, at its bounds', async () => {
    const options = {
      probeTimeoutMs: 2_147_483_647,
      degradedAboveMs: 1,
      maxRules: 1,
      providerLabel: 'minio'
    }
    expect(await boot(options)).toEqual(options)
  })

  it.each([
    [{ probeTimeoutMs: 0 }, 'probeTimeoutMs'],
    [{ probeTimeoutMs: Number.NaN }, 'probeTimeoutMs'],
    [{ probeTimeoutMs: 1.5 }, 'probeTimeoutMs'],
    [{ probeTimeoutMs: 2_147_483_648 }, 'probeTimeoutMs'],
    [{ probeTimeoutMs: Infinity }, 'probeTimeoutMs'],
    [{ probeTimeoutMs: '5' }, 'probeTimeoutMs'],
    [{ probeTimeoutMs: null }, 'probeTimeoutMs'],
    [{ degradedAboveMs: 0 }, 'degradedAboveMs'],
    [{ degradedAboveMs: Number.NaN }, 'degradedAboveMs'],
    [{ degradedAboveMs: 0.5 }, 'degradedAboveMs'],
    [{ degradedAboveMs: 2_147_483_648 }, 'degradedAboveMs'],
    [{ maxRules: 0 }, 'maxRules'],
    [{ maxRules: 1001 }, 'maxRules'],
    [{ maxRules: 2.5 }, 'maxRules'],
    [{ providerLabel: 'gcs' }, 'providerLabel'],
    [{ providerLabel: 7 }, 'providerLabel']
  ])('refuses %j at wiring', (options, name) => {
    expect(() =>
      BymaxStorageAdminModule.forRoot(options as BymaxStorageAdminModuleOptions)
    ).toThrow(invalid(expect.stringContaining(name)) as Error)
  })

  it.each([
    [null, 'the admin options must be an object'],
    ['x', 'the admin options must be an object'],
    [{ isGlobal: 'yes' }, 'isGlobal must be a boolean']
  ])('refuses %j at once', (options, reason) => {
    expect(() => {
      Reflect.apply(BymaxStorageAdminModule.forRoot, BymaxStorageAdminModule, [options])
    }).toThrow(invalid(reason) as Error)
  })

  it('refuses options that throw on read, without their text', () => {
    const options = {
      get maxRules(): number {
        throw new Error('host text')
      }
    }
    expect(() => BymaxStorageAdminModule.forRoot(options)).toThrow(
      invalid('the options could not be read') as Error
    )
  })

  it.each([
    [undefined, undefined],
    [false, undefined],
    [true, true]
  ])('is global only when asked (isGlobal %s)', (isGlobal, global) => {
    const options = isGlobal === undefined ? {} : { isGlobal }
    expect(BymaxStorageAdminModule.forRoot(options).global).toBe(global)
    expect(
      BymaxStorageAdminModule.forRootAsync({ ...options, useFactory: () => ({}) }).global
    ).toBe(global)
  })

  it('exports the service to the module that imports it', async () => {
    class Consumer {
      constructor(readonly admin: StorageAdminService) {}
    }
    const moduleRef = await Test.createTestingModule({
      imports: [core(), BymaxStorageAdminModule.forRoot()],
      providers: [
        {
          provide: Consumer,
          useFactory: (admin: StorageAdminService) => new Consumer(admin),
          inject: [StorageAdminService]
        }
      ]
    }).compile()
    expect(moduleRef.get(Consumer).admin).toBeInstanceOf(StorageAdminService)
    await moduleRef.close()
  })

  it('names its tokens', () => {
    const [given] = BymaxStorageAdminModule.forRoot().providers ?? []
    expect((given as { provide: symbol }).provide.description).toBe('BYMAX_STORAGE_ADMIN_GIVEN')
    expect(BYMAX_STORAGE_ADMIN_OPTIONS.description).toBe('BYMAX_STORAGE_ADMIN_OPTIONS')
  })

  it('resolves options from a factory with its injections', async () => {
    @Module({ providers: [{ provide: 'RULES', useValue: 7 }], exports: ['RULES'] })
    class ConfigModule {}
    const options = await resolved(
      BymaxStorageAdminModule.forRootAsync({
        imports: [ConfigModule],
        inject: ['RULES'],
        useFactory: (rules: unknown) => Promise.resolve({ maxRules: rules as number })
      })
    )
    expect(options.maxRules).toBe(7)
  })

  class Factory implements BymaxStorageAdminOptionsFactory {
    private readonly rules = 9
    createStorageAdminOptions(): { maxRules: number } {
      return { maxRules: this.rules }
    }
  }

  it('resolves options from a class', async () => {
    const options = await resolved(BymaxStorageAdminModule.forRootAsync({ useClass: Factory }))
    expect(options.maxRules).toBe(9)
  })

  it('resolves options from an existing provider', async () => {
    @Module({ providers: [Factory], exports: [Factory] })
    class FactoryModule {}
    const options = await resolved(
      BymaxStorageAdminModule.forRootAsync({ imports: [FactoryModule], useExisting: Factory })
    )
    expect(options.maxRules).toBe(9)
  })

  it('refuses a factory that fails, and isGlobal returned by one', async () => {
    await expect(
      resolved(
        BymaxStorageAdminModule.forRootAsync({
          useFactory: () => Promise.reject(new Error('host text'))
        })
      )
    ).rejects.toEqual(invalid('the options could not be read'))
    await expect(
      resolved(
        BymaxStorageAdminModule.forRootAsync({ useFactory: () => ({ isGlobal: true }) as never })
      )
    ).rejects.toEqual(invalid(expect.stringContaining('isGlobal')))
  })

  it('refuses a factory that returns a value out of bounds', async () => {
    await expect(
      resolved(BymaxStorageAdminModule.forRootAsync({ useFactory: () => ({ maxRules: 0 }) }))
    ).rejects.toEqual(invalid(expect.stringContaining('maxRules')))
  })

  it('refuses an async descriptor without a source', () => {
    expect(() => BymaxStorageAdminModule.forRootAsync({})).toThrow(
      'BymaxStorageAdminModule.forRootAsync requires useFactory, useClass, or useExisting'
    )
  })
})

describe('the admin barrel', () => {
  it('exports the module, the service and the options token', () => {
    expect({ ...barrel }).toEqual({
      BymaxStorageAdminModule,
      StorageAdminService,
      BYMAX_STORAGE_ADMIN_OPTIONS
    })
  })
})

describe('the server entry', () => {
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory()
        ? walk(join(dir, entry.name))
        : entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts')
          ? [join(dir, entry.name)]
          : []
    )

  it('never imports the admin subpath, so a host that does not use it does not load it', () => {
    const files = [
      ...walk(join(__dirname, '..', 'server')),
      ...walk(join(__dirname, '..', 'shared'))
    ]
    expect(files.length).toBeGreaterThan(0)
    const importing = files.filter((file) =>
      /(?:from|import)\s*\(?\s*['"][^'"]*(?:\/admin(?:\/|['"])|nest-storage\/admin)/.test(
        readFileSync(file, 'utf8')
      )
    )
    expect(importing).toEqual([])
  })
})
