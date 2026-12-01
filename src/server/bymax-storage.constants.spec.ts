/**
 * @fileoverview Each dependency-injection token is a unique symbol named after its export,
 * which is the name Nest prints when it cannot resolve the token.
 * @layer server/di-tokens
 */
import * as tokens from './bymax-storage.constants'

const NAMES = [
  'BYMAX_STORAGE_OPTIONS',
  'BYMAX_STORAGE_S3_CLIENT',
  'BYMAX_STORAGE_UPLOAD_VALIDATORS',
  'BYMAX_STORAGE_FILE_SCANNER',
  'BYMAX_STORAGE_IDEMPOTENCY_CACHE'
] as const

describe('dependency-injection tokens', () => {
  it('exports exactly the five tokens', () => {
    // A token added or removed without this list changing is a public surface change.
    expect(Object.keys(tokens).sort()).toEqual([...NAMES].sort())
  })

  it.each(NAMES)('%s is a symbol whose description is its export name', (name) => {
    // The description is what a missing-provider error names, so an empty one hides the token.
    const token: unknown = tokens[name]
    expect(typeof token).toBe('symbol')
    expect((token as symbol).description).toBe(name)
  })

  it.each(NAMES)('%s is not the registry symbol of the same name', (name) => {
    // A Symbol.for token would collide with another library that registers the same key.
    expect(tokens[name]).not.toBe(Symbol.for(name))
  })
})
