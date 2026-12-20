/**
 * @fileoverview Holds each exported DI token to the description its name gives it, as the module exposes it at run
 * time: a token described by nothing still resolves in the container, but a host's error message, a log line and a
 * debugger then name it by nothing. Every symbol a constants module exports is read, so a token added to one is held
 * to the rule without a new case. The source scan of every `toSymbol` declaration is
 * `token-descriptions.source.spec.ts`.
 * @layer docs
 */
import * as admin from './admin/admin.constants'
import * as server from './server/bymax-storage.constants'
import { SOURCE_LOST } from './server/utils/stream-utils'
import * as uploads from './uploads/uploads.constants'

const exported = Object.entries({ ...admin, ...server, ...uploads }).filter(
  (entry): entry is [string, symbol] => typeof entry[1] === 'symbol'
)

describe('exported DI tokens', () => {
  it('finds the tokens the constants modules export', () => {
    expect(exported.length).toBeGreaterThanOrEqual(8)
  })

  it.each(exported)('describes %s by its own name', (name, token) => {
    expect(token.description).toBe(name)
  })

  it('describes the stream source-lost marker by its own text', () => {
    expect(SOURCE_LOST.description).toBe('source-lost')
  })
})
