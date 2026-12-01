#!/usr/bin/env node
/**
 * @fileoverview Bundles a consumer that imports one constant from the built `./shared` entry and
 * fails when the minified bundle outgrows its budget. A module-level call a bundler cannot prove
 * pure (an unannotated `literal(...)`) keeps its table in every consumer bundle, and the bundle
 * grows from a few bytes to the whole constants file.
 * @layer scripts
 */
import { createRequire } from 'node:module'
import { resolve } from 'node:path'

// esbuild is the bundler tsup builds the package with; it is resolved through tsup, so this check
// uses the exact version the build uses and adds no dependency of its own.
const requireFromTsup = createRequire(createRequire(import.meta.url).resolve('tsup'))
const { build } = requireFromTsup('esbuild')

/** Measured 26 B with every module-level `literal()` call annotated; budget = measured + 30 B. */
const BUDGET = 56

const entry = resolve('dist/shared/index.mjs')
const result = await build({
  stdin: {
    contents: `import { DEFAULT_SIGNED_URL_TTL_SECONDS } from ${JSON.stringify(entry)}\nconsole.log(DEFAULT_SIGNED_URL_TTL_SECONDS)\n`,
    resolveDir: process.cwd(),
    loader: 'js'
  },
  bundle: true,
  minify: true,
  format: 'esm',
  write: false,
  logLevel: 'error'
})

const size = result.outputFiles[0].contents.length
const ok = size <= BUDGET
console.log(
  `${ok ? '✔' : '✖'} single-constant consumer of ./shared — ${size} B minified / ${BUDGET} B budget (${ok ? 'tree-shaken' : 'a module-level call kept unread code'})`
)
if (!ok) process.exit(1)
