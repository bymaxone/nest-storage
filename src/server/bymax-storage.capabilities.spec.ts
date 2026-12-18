/**
 * @fileoverview Unit tests for the capability contribution of this package, and its drift against the
 * real contract of `@bymax-one/nest-core`, which only the tests depend on.
 * @layer server
 */
import 'reflect-metadata'

import { BymaxCoreModule } from '@bymax-one/nest-core'
import {
  BYMAX_CAPABILITY_CONTRACT_VERSION,
  BymaxCapabilityContributor
} from '@bymax-one/nest-core/capabilities'
import type {
  CapabilityContribution,
  ICapabilityContributor
} from '@bymax-one/nest-core/capabilities'
import { Inject, Injectable, Module } from '@nestjs/common'
import type { DynamicModule, INestApplicationContext, Type } from '@nestjs/common'
import { ModulesContainer } from '@nestjs/core'
import { Test } from '@nestjs/testing'

import { version } from '../../package.json'
import { BYMAX_STORAGE_OPTIONS } from './bymax-storage.constants'
import {
  BYMAX_STORAGE_CAPABILITIES,
  StorageCapabilitiesContributor
} from './bymax-storage.capabilities'
import type {
  StorageCapabilityContribution,
  StorageCapabilityContributor
} from './bymax-storage.capabilities'
import { BymaxStorageModule } from './bymax-storage.module'
import { applyDefaults } from './config/apply-defaults'
import type { IFileScanner } from './interfaces/file-scanner.interface'
import type { BymaxStorageModuleOptions } from './interfaces/storage-module-options.interface'

/** `true` when each type is assignable to the other and both list the same members. */
type SameShape<A, B> = [A] extends [B]
  ? [B] extends [A]
    ? [keyof A] extends [keyof B]
      ? [keyof B] extends [keyof A]
        ? true
        : false
      : false
    : false
  : false

/** Compiles only while the local types and the real ones describe the same shapes. */
const SAME_SHAPES: [
  SameShape<StorageCapabilityContribution, CapabilityContribution>,
  SameShape<
    StorageCapabilityContribution['capabilities'][number],
    CapabilityContribution['capabilities'][number]
  >,
  SameShape<StorageCapabilityContributor, ICapabilityContributor>
] = [true, true, true]

const base: BymaxStorageModuleOptions = {
  endpoint: 'http://localhost',
  region: 'us-east-1',
  bucket: 'b',
  credentials: { accessKeyId: 'k', secretAccessKey: 's' }
}

const scanner: IFileScanner = {
  scan: () => Promise.resolve({ status: 'clean', engine: 'test' })
}

/** Every metadata entry a class carries, by key. */
function metadataOf(target: object): Map<unknown, unknown> {
  return new Map(
    Reflect.getMetadataKeys(target).map((key) => [key, Reflect.getMetadata(key, target)])
  )
}

/** A contributor built from the options the module would resolve. */
function contributorFor(options: BymaxStorageModuleOptions): StorageCapabilitiesContributor {
  return new StorageCapabilitiesContributor(applyDefaults(options))
}

/** The enabled flag of each name the contribution reports. */
function flagsOf(options: BymaxStorageModuleOptions): Record<string, boolean> {
  return Object.fromEntries(
    contributorFor(options)
      .contributeCapabilities()
      .capabilities.map(({ name, isEnabled }) => [name, isEnabled])
  )
}

describe('the capability contract', () => {
  it('marks the contributor with the metadata the real decorator writes', () => {
    class Twin {}
    Injectable()(Twin)
    BymaxCapabilityContributor(BYMAX_STORAGE_CAPABILITIES)(Twin)

    const own = metadataOf(StorageCapabilitiesContributor)
    const real = metadataOf(Twin)
    // The constructor parameter metadata exists only on the contributor, which injects the options.
    own.delete('design:paramtypes')
    own.delete('self:paramtypes')
    real.delete('design:paramtypes')

    expect(own).toEqual(real)
  })

  it('is written against the contract version of the real package', () => {
    expect(contributorFor(base).contributeCapabilities().contractVersion).toBe(
      BYMAX_CAPABILITY_CONTRACT_VERSION
    )
  })

  it('has the types of the real package', () => {
    expect(SAME_SHAPES).toEqual([true, true, true])
  })
})

describe('the contribution', () => {
  it('lists exactly the closed list of names, never public', () => {
    const contribution = contributorFor(base).contributeCapabilities()

    expect(BYMAX_STORAGE_CAPABILITIES).toEqual([
      'storage',
      'storage.cdn',
      'storage.encryption',
      'storage.validation',
      'storage.scanning'
    ])
    expect(contribution).toEqual({
      contractVersion: 1,
      package: '@bymax-one/nest-storage',
      version,
      capabilities: [
        { name: 'storage', isEnabled: true, isPublic: false },
        { name: 'storage.cdn', isEnabled: false, isPublic: false },
        { name: 'storage.encryption', isEnabled: false, isPublic: false },
        { name: 'storage.validation', isEnabled: false, isPublic: false },
        { name: 'storage.scanning', isEnabled: false, isPublic: false }
      ]
    })
  })

  it.each([
    [
      'the defaults',
      base,
      {
        storage: true,
        'storage.cdn': false,
        'storage.encryption': false,
        'storage.validation': false,
        'storage.scanning': false
      }
    ],
    [
      'no credentials',
      { endpoint: base.endpoint, region: base.region, bucket: base.bucket },
      {
        storage: false,
        'storage.cdn': false,
        'storage.encryption': false,
        'storage.validation': false,
        'storage.scanning': false
      }
    ],
    [
      'a cdn',
      { ...base, cdnBaseUrl: 'https://cdn.example.test' },
      {
        storage: true,
        'storage.cdn': true,
        'storage.encryption': false,
        'storage.validation': false,
        'storage.scanning': false
      }
    ],
    [
      'encryption',
      { ...base, serverSideEncryption: 'AES256' },
      {
        storage: true,
        'storage.cdn': false,
        'storage.encryption': true,
        'storage.validation': false,
        'storage.scanning': false
      }
    ],
    [
      'validation',
      { ...base, validation: { maxSizeBytes: 10 } },
      {
        storage: true,
        'storage.cdn': false,
        'storage.encryption': false,
        'storage.validation': true,
        'storage.scanning': false
      }
    ],
    [
      'a scanner',
      { ...base, scanner: { impl: scanner } },
      {
        storage: true,
        'storage.cdn': false,
        'storage.encryption': false,
        'storage.validation': false,
        'storage.scanning': true
      }
    ]
  ] as [string, BymaxStorageModuleOptions, Record<string, boolean>][])(
    'reports every name, enabled per the options: %s',
    (_name, options, expected) => {
      expect(flagsOf(options)).toEqual(expected)
    }
  )

  it('is frozen at every level, as the tuple is', () => {
    const contribution = contributorFor(base).contributeCapabilities()

    expect(
      [
        BYMAX_STORAGE_CAPABILITIES,
        contribution,
        contribution.capabilities,
        ...contribution.capabilities
      ].map((part) => Object.isFrozen(part))
    ).toEqual([true, true, true, true, true, true, true, true])
  })

  it('answers with the same contribution on every call', () => {
    const contributor = contributorFor(base)

    expect(contributor.contributeCapabilities()).toBe(contributor.contributeCapabilities())
  })

  it('carries no endpoint, bucket, credential, key prefix or key id of the options', () => {
    const text = JSON.stringify(
      contributorFor({
        endpoint: 'https://endpoint-7f3a.example.test',
        region: 'region-7f3a',
        bucket: 'bucket-7f3a',
        credentials: {
          accessKeyId: 'access-7f3a',
          secretAccessKey: 'secret-7f3a',
          sessionToken: 'token-7f3a'
        },
        keyPrefix: 'prefix-7f3a',
        serverSideEncryption: 'aws:kms',
        kmsKeyId: 'kms-7f3a',
        cdnBaseUrl: 'https://cdn-7f3a.example.test'
      }).contributeCapabilities()
    )

    expect(text).toContain('"storage.encryption"')
    expect(text).not.toMatch(/7f3a/)
  })
})

describe('the registration', () => {
  it('is a provider of the module, through forRoot and forRootAsync', () => {
    const sync = BymaxStorageModule.forRoot(base)
    const async = BymaxStorageModule.forRootAsync({ useFactory: () => base })

    expect(sync.providers).toContain(StorageCapabilitiesContributor)
    expect(async.providers).toContain(StorageCapabilitiesContributor)
  })

  /** A module that provides the contributor beside the resolved options it injects. */
  function hostOf(options: BymaxStorageModuleOptions): Type {
    @Module({
      providers: [
        { provide: BYMAX_STORAGE_OPTIONS, useValue: applyDefaults(options) },
        StorageCapabilitiesContributor
      ]
    })
    class Host {}
    return Host
  }

  const core = (): DynamicModule => BymaxCoreModule.forRoot({ capabilities: { enabled: true } })

  /** Boot an application from the given imports, run the check, and close it. */
  async function withApp(
    imports: (DynamicModule | Type)[],
    check: (app: INestApplicationContext) => void = () => {}
  ): Promise<void> {
    const app = await Test.createTestingModule({ imports }).compile()
    try {
      await app.init()
      check(app)
    } finally {
      await app.close()
    }
  }

  it('is collected by the real core, which refuses a second claim of its name', async () => {
    @BymaxCapabilityContributor(['storage'])
    @Injectable()
    class Rival implements ICapabilityContributor {
      public contributeCapabilities(): CapabilityContribution {
        return {
          contractVersion: BYMAX_CAPABILITY_CONTRACT_VERSION,
          package: 'rival',
          version: '1.0.0',
          capabilities: [{ name: 'storage', isEnabled: true }]
        }
      }
    }
    @Module({ providers: [Rival] })
    class RivalModule {}

    await withApp([hostOf(base), core()], (app) => {
      const providers = [...app.get(ModulesContainer).values()].flatMap((module) => [
        ...module.providers.values()
      ])
      expect(
        providers.some(({ instance }) => instance instanceof StorageCapabilitiesContributor)
      ).toBe(true)
    })
    await expect(withApp([hostOf(base), RivalModule, core()])).rejects.toThrow(
      'two capability contributors claim'
    )
  })

  it('can be injected by a module that imports BymaxStorageModule, through forRoot and forRootAsync', async () => {
    @Injectable()
    class Consumer {
      public constructor(
        @Inject(StorageCapabilitiesContributor)
        public readonly contributor: StorageCapabilitiesContributor
      ) {}
    }
    @Module({ providers: [Consumer] })
    class ConsumerModule {}

    const sync = BymaxStorageModule.forRoot(base)
    const async = BymaxStorageModule.forRootAsync({ useFactory: () => base })
    for (const storage of [sync, async]) {
      const moduleRef = await Test.createTestingModule({
        imports: [storage, ConsumerModule]
      }).compile()
      try {
        expect(moduleRef.get(Consumer).contributor).toBeInstanceOf(StorageCapabilitiesContributor)
      } finally {
        await moduleRef.close()
      }
    }
  })
})
