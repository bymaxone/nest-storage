/**
 * @fileoverview The module boots inside a Nest GraphQL application. The GraphQL and Apollo
 * explorers read `instance.constructor` off every provider value, so a value without one stops
 * the application at startup.
 * @layer server/module
 */
import 'reflect-metadata'
import { ApolloDriver, type ApolloDriverConfig } from '@nestjs/apollo'
import { Module, type DynamicModule } from '@nestjs/common'
import { GraphQLModule, Query, Resolver } from '@nestjs/graphql'
import { Test } from '@nestjs/testing'
import { BymaxStorageModule } from './bymax-storage.module'
import { BYMAX_STORAGE_OPTIONS } from './bymax-storage.constants'
import type { ResolvedBymaxStorageOptions } from './config/resolved-options'
import type { BymaxStorageModuleOptions } from './interfaces/storage-module-options.interface'

const base: BymaxStorageModuleOptions = {
  endpoint: 'http://localhost',
  region: 'us-east-1',
  bucket: 'b',
  credentials: { accessKeyId: 'k', secretAccessKey: 's' }
}

@Resolver()
class PingResolver {
  @Query(() => String)
  ping(): string {
    return 'pong'
  }
}

// A key the module does not know is not copied, so a host's own `constructor` never replaces the hidden one.
const withHostKey: BymaxStorageModuleOptions = Object.assign({}, base, { constructor: 'host' })

const registrations: [string, () => DynamicModule][] = [
  ['forRoot', () => BymaxStorageModule.forRoot(base)],
  ['forRootAsync', () => BymaxStorageModule.forRootAsync({ useFactory: () => base })],
  ['forRoot (host constructor key)', () => BymaxStorageModule.forRoot(withHostKey)],
  [
    'forRootAsync (host constructor key)',
    () => BymaxStorageModule.forRootAsync({ useFactory: () => withHostKey })
  ]
]

describe.each(registrations)('BymaxStorageModule.%s in a code-first GraphQL app', (_, storage) => {
  it('boots, and the options still inherit nothing', async () => {
    // A real application init: the explorers run over every provider of every module.
    @Module({
      imports: [
        storage(),
        GraphQLModule.forRoot<ApolloDriverConfig>({ driver: ApolloDriver, autoSchemaFile: true })
      ],
      providers: [PingResolver]
    })
    class AppModule {}

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile()
    const app = moduleRef.createNestApplication()
    app.useLogger(false)
    await app.init()
    try {
      const options = app.get<ResolvedBymaxStorageOptions>(BYMAX_STORAGE_OPTIONS)
      // The prototype stays null; `constructor` is an own key that no enumeration shows.
      expect(Object.getPrototypeOf(options)).toBeNull()
      expect('toString' in options).toBe(false)
      expect(Object.keys(options)).not.toContain('constructor')
      expect(Object.getOwnPropertyDescriptor(options, 'constructor')).toEqual({
        value: Object,
        enumerable: false,
        writable: false,
        configurable: false
      })
    } finally {
      await app.close()
    }
  })
})
