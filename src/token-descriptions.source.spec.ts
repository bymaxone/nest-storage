/**
 * @fileoverview Holds every `toSymbol` token to the description its source names: a token whose description is
 * empty or drifts from its declaration still resolves in the container, but a host's error message, a log line and a
 * debugger then name it by nothing. The tokens are found by reading the source, so a token added anywhere in `src`
 * is held to the same rule without a new case, and each exported one is also read from its module as it runs. The
 * scan reads source text, which the mutation runner replaces with an instrumented copy, so it stays out of that
 * run; `token-descriptions.spec.ts` carries the run-time half there.
 * @layer docs
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import * as admin from './admin/admin.constants'
import * as server from './server/bymax-storage.constants'
import * as streamUtils from './server/utils/stream-utils'
import * as uploads from './uploads/uploads.constants'

const SRC = __dirname
const DECLARATION = /^(export )?const (\w+) = toSymbol\('([^']*)'\)$/gm

interface Token {
  file: string
  name: string
  description: string
  isExported: boolean
}

/** The `.ts` files of `src` that are not specs. */
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sources(path)
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts') ? [path] : []
  })
}

/** Every `const NAME = toSymbol('…')` declaration in the library's source. */
function tokens(): Token[] {
  return sources(SRC).flatMap((path) =>
    [...readFileSync(path, 'utf8').matchAll(DECLARATION)].map((match) => ({
      file: relative(SRC, path),
      name: match[2] ?? '',
      description: match[3] ?? '',
      isExported: match[1] !== undefined
    }))
  )
}

const declared = tokens()
const loaded: Record<string, unknown> = { ...admin, ...server, ...streamUtils, ...uploads }

describe('toSymbol tokens', () => {
  it('finds the tokens the library declares', () => {
    expect(declared.length).toBeGreaterThanOrEqual(11)
  })

  it.each(declared)('describes $name with text ($file)', ({ description }) => {
    expect(description).not.toBe('')
  })

  it.each(declared.filter((token) => token.name.startsWith('BYMAX_')))(
    'describes $name by its own name ($file)',
    ({ name, description }) => {
      expect(description).toBe(name)
    }
  )

  it('gives no two tokens one description', () => {
    const descriptions = declared.map((token) => token.description)
    expect(new Set(descriptions).size).toBe(descriptions.length)
  })

  it.each(declared.filter((token) => token.isExported))(
    'carries the described text on the exported $name at run time ($file)',
    ({ name, description }) => {
      const token = loaded[name]
      expect(typeof token).toBe('symbol')
      expect((token as symbol).description).toBe(description)
    }
  )
})
