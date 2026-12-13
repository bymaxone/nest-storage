#!/usr/bin/env node
// @ts-check
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { brotliCompressSync, constants as zlibConstants } from 'node:zlib'

/**
 * Brotli-compressed bundle budgets in bytes (never gzip). The server entry
 * carries the full NestJS module surface; the AWS SDK is a peer dependency and
 * stays external, so the shipped bundle is library code only. The shared entry
 * is types and constants. The ESM build is measured, at maximum brotli quality. A ceiling is the measured size plus 30 B, and
 * the number is stated where it is changed. The server ceiling is the measured 39112 B plus 30 B, and the uploads ceiling the measured 19711 B plus 30 B; an entry is counted with every chunk it imports, each compressed by itself. Brotli size does not follow source length here, so a ceiling is measured again after any
 * source change, a shorter one included.
 */
const BUDGETS = [
  {
    name: 'server (NestJS module + AWS SDK externals)',
    path: 'dist/server/index.mjs',
    brotli: 39_142
  },
  {
    name: 'observability (metrics contributor + readiness indicator)',
    path: 'dist/observability/index.mjs',
    brotli: 2_300
  },
  {
    name: 'uploads (scoped upload session, with the chunks it shares with the server entry)',
    path: 'dist/uploads/index.mjs',
    brotli: 19_715
  },
  { name: 'shared (types + constants)', path: 'dist/shared/index.mjs', brotli: 3_500 }
]

/** A relative import or re-export of another emitted file. */
const LOCAL_IMPORT = /(?:\bfrom|\bimport)\s*\(?\s*['"](\.{1,2}\/[^'"]+\.mjs)['"]/g

/**
 * The entry and every chunk it reaches, each once.
 *
 * @param {string} entry
 * @returns {Buffer[]}
 */
function closureOf(entry) {
  const paths = [entry]
  const sources = []
  for (const path of paths) {
    const raw = readFileSync(path)
    sources.push(raw)
    for (const [, specifier] of raw.toString('utf8').matchAll(LOCAL_IMPORT)) {
      const next = join(dirname(path), specifier)
      if (!paths.includes(next)) paths.push(next)
    }
  }
  return sources
}

let failed = false

for (const { name, path, brotli: budget } of BUDGETS) {
  let sources
  try {
    sources = closureOf(path)
  } catch {
    console.error(`✖ ${name} — ${path} or a chunk of it is missing (run "pnpm build" first)`)
    failed = true
    continue
  }

  // Each file is compressed by itself, as it is stored and served.
  let size = 0
  for (const raw of sources) {
    size += brotliCompressSync(raw, {
      params: { [zlibConstants.BROTLI_PARAM_QUALITY]: zlibConstants.BROTLI_MAX_QUALITY }
    }).length
  }
  const ok = size <= budget
  console.log(
    `${ok ? '✔' : '✖'} ${name} — ${size} B brotli / ${budget} B budget (${ok ? 'within budget' : 'OVER BUDGET'})`
  )
  if (!ok) failed = true
}

if (failed) {
  console.error('Bundle size budget exceeded.')
  process.exit(1)
}

console.log('All bundles within budget.')
