import { defineConfig, type Options } from 'tsup'

import manifest from './package.json' with { type: 'json' }

/**
 * Bundling configuration for the four published subpaths. Every `@nestjs/*`
 * package, every `@aws-sdk/*` package, and `reflect-metadata` stay external so
 * they are never bundled — the library declares them as peer dependencies and
 * resolves them from the host application at runtime. The `shared` entry has no
 * externals because it carries zero dependencies (pure types and constants).
 */
const server: Options = {
  entry: {
    'server/index': 'src/server/index.ts',
    'uploads/index': 'src/uploads/index.ts',
    'admin/index': 'src/admin/index.ts'
  },
  format: ['esm'],
  // The package's own version, written in at build time: the contributor never reads a file at run time.
  define: { __PACKAGE_VERSION__: JSON.stringify(manifest.version) },
  dts: false,
  tsconfig: 'tsconfig.build.json',
  outDir: 'dist',
  outExtension: () => ({ js: '.mjs' }),
  // `@opentelemetry/api` is loaded with a dynamic import at start-up and is optional: the bundle must never inline it.
  external: [/^@nestjs\//, /^@aws-sdk\//, 'reflect-metadata', '@opentelemetry/api'],
  target: 'node26',
  clean: false,
  // One build with shared chunks: bundled apart, `/uploads` would carry its own copies of the DI tokens
  // and of `StorageException`, and the storage module's providers would not be found.
  splitting: true,
  treeshake: true,
  sourcemap: false
}

/**
 * The declarations of one of the two entries above, built alone, so that each declaration file is complete
 * by itself and no hashed declaration chunk is published.
 */
const declarationsOf = (output: string, source: string): Options => ({
  ...server,
  entry: { [output]: source },
  dts: { only: true }
})

/**
 * The optional observability entry: the metrics contributor and the readiness indicator. It reads the main entry,
 * which therefore stays external: bundled in, the tally class would be a second one and the module would inject
 * a different instance from the one the services count into.
 */
const observability: Options = {
  entry: { 'observability/index': 'src/observability/index.ts' },
  format: ['esm'],
  dts: true,
  tsconfig: 'tsconfig.build.json',
  outDir: 'dist',
  outExtension: () => ({ js: '.mjs' }),
  external: [/^@nestjs\//, 'reflect-metadata', '@bymax-one/nest-storage', '@prometheus-io/client'],
  target: 'node26',
  clean: false,
  splitting: false,
  treeshake: true,
  sourcemap: false
}

const shared: Options = {
  entry: { 'shared/index': 'src/shared/index.ts' },
  format: ['esm'],
  dts: true,
  tsconfig: 'tsconfig.build.json',
  outDir: 'dist',
  outExtension: () => ({ js: '.mjs' }),
  target: 'node26',
  clean: false,
  splitting: false,
  treeshake: true,
  sourcemap: false
}

export default defineConfig([
  server,
  declarationsOf('server/index', 'src/server/index.ts'),
  declarationsOf('uploads/index', 'src/uploads/index.ts'),
  declarationsOf('admin/index', 'src/admin/index.ts'),
  observability,
  shared
])
