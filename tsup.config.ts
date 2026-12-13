import { defineConfig, type Options } from 'tsup'

/**
 * Bundling configuration for the three published subpaths. Every `@nestjs/*`
 * package, every `@aws-sdk/*` package, and `reflect-metadata` stay external so
 * they are never bundled — the library declares them as peer dependencies and
 * resolves them from the host application at runtime. The `shared` entry has no
 * externals because it carries zero dependencies (pure types and constants).
 */
const server: Options = {
  entry: { 'server/index': 'src/server/index.ts' },
  format: ['esm'],
  dts: true,
  tsconfig: 'tsconfig.build.json',
  outDir: 'dist',
  outExtension: () => ({ js: '.mjs' }),
  // `@opentelemetry/api` is loaded with a dynamic import at start-up and is optional: the bundle must never inline it.
  external: [/^@nestjs\//, /^@aws-sdk\//, 'reflect-metadata', '@opentelemetry/api'],
  target: 'node26',
  clean: false,
  splitting: false,
  treeshake: true,
  sourcemap: false
}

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

export default defineConfig([server, observability, shared])
