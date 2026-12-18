/**
 * @fileoverview The scope rule: which prefixes are accepted, and which keys are inside one.
 * @layer uploads
 */
import { STORAGE_ERROR_CODES } from '../shared/constants/error-codes.constants'
import type { StorageException } from '../server/errors/storage-exception'
import { assertKeyInScope, readScope } from './scope'

/** The exception a call throws; fails the test when it throws nothing. */
function refusal(run: () => unknown): StorageException {
  try {
    run()
  } catch (error) {
    return error as StorageException
  }
  throw new Error('expected a refusal')
}

const SEGMENT = 'a'.repeat(128)

describe('readScope', () => {
  it.each([
    ['tenants'],
    ['tenants/t_1/workspaces/w-2'],
    [SEGMENT],
    [`${SEGMENT}/${SEGMENT}/${SEGMENT}/${'a'.repeat(125)}`]
  ])('accepts the prefix %s', (prefix) => {
    expect(readScope({ prefix })).toBe(prefix)
  })

  it.each([
    ['an empty string', ''],
    ['513 characters', `${SEGMENT}/${SEGMENT}/${SEGMENT}/${'a'.repeat(126)}`],
    ['a segment of 129 characters', `${SEGMENT}a`],
    ['a leading slash', '/a'],
    ['a trailing slash', 'a/'],
    ['an empty segment', 'a//b'],
    ['a dot segment', 'a/./b'],
    ['a parent segment', 'a/../b'],
    ['a space', 'a b'],
    ['a percent sign', 'a%2Fb'],
    ['a backslash', 'a\\b'],
    ['a trailing line break', 'a\n'],
    ['a number', 7],
    ['nothing', undefined]
  ])('refuses %s', (_what, prefix) => {
    const error = refusal(() => readScope({ prefix }))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_SCOPE_INVALID)
    expect(error.getStatus()).toBe(400)
    expect(error.getResponse()).toEqual({
      error: {
        code: STORAGE_ERROR_CODES.STORAGE_SCOPE_INVALID,
        message: 'The upload scope is invalid',
        details: { field: 'scope' }
      }
    })
  })

  it.each([[undefined], [null], ['a']])('refuses a scope that is %s', (scope) => {
    expect(refusal(() => readScope(scope as never)).code).toBe(
      STORAGE_ERROR_CODES.STORAGE_SCOPE_INVALID
    )
  })

  it('refuses a scope whose prefix throws on read, keeping the error as the cause only', () => {
    const cause = new Error('host text')
    const scope = {
      get prefix(): string {
        throw cause
      }
    }
    const error = refusal(() => readScope(scope))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_SCOPE_INVALID)
    expect(error.cause).toBe(cause)
    expect(JSON.stringify(error.getResponse())).not.toContain('host text')
  })

  it('reads the prefix once', () => {
    let reads = 0
    const scope = {
      get prefix(): string {
        reads += 1
        return 'a'
      }
    }
    expect(readScope(scope)).toBe('a')
    expect(reads).toBe(1)
  })
})

describe('assertKeyInScope', () => {
  it.each([
    ['a/b/file'],
    ['a/b/deeper/file.png'],
    ['a/b/%2e%2e/file'],
    ['a/b/..%2Ffile'],
    ['a/b/x\\y'],
    ['a/b/.hidden'],
    ['a/b/...'],
    ['a/b/é 😀'],
    ['a/b/\ufffd']
  ])('accepts %s under a/b', (key) => {
    expect(assertKeyInScope('a/b', key, '')).toBe(key)
  })

  it.each([
    ['another prefix', 'x/y/file'],
    ['a sibling that shares the string prefix', 'a/bc/file'],
    ['the prefix itself', 'a/b'],
    ['the prefix with a slash', 'a/b/'],
    ['a parent segment', 'a/b/../c'],
    ['a current segment', 'a/b/./c'],
    ['an empty segment', 'a/b//c'],
    ['a trailing slash', 'a/b/c/'],
    ['a parent segment behind backslashes', 'a/b/..\\..\\c'],
    ['a current segment behind a backslash', 'a/b/c\\.'],
    ['an encoded separator after the prefix', 'a/b%2Ffile'],
    ['a backslash after the prefix', 'a/b\\file'],
    ['a leading slash', '/a/b/file'],
    ['a null byte', 'a/b/\0'],
    ['a line break', 'a/b/c\n'],
    ['a C1 control character', 'a/b/c\u0085'],
    ['a lone surrogate', 'a/b/\ud800'],
    ['an empty key', ''],
    ['a number', 7],
    ['nothing', undefined]
  ])('refuses %s', (_what, key) => {
    const error = refusal(() => assertKeyInScope('a/b', key, ''))
    expect(error.code).toBe(STORAGE_ERROR_CODES.STORAGE_KEY_OUTSIDE_SCOPE)
    expect(error.getStatus()).toBe(404)
  })

  it('counts the module key prefix in the 1024 bytes a key may take', () => {
    const room = 1024 - Buffer.byteLength('app/a/b/')
    expect(assertKeyInScope('a/b', `a/b/${'k'.repeat(room)}`, 'app/')).toHaveLength(room + 4)
    expect(refusal(() => assertKeyInScope('a/b', `a/b/${'k'.repeat(room + 1)}`, 'app/')).code).toBe(
      STORAGE_ERROR_CODES.STORAGE_KEY_OUTSIDE_SCOPE
    )
    expect(refusal(() => assertKeyInScope('a/b', `a/b/${'é'.repeat(512)}`, '')).code).toBe(
      STORAGE_ERROR_CODES.STORAGE_KEY_OUTSIDE_SCOPE
    )
  })
})
