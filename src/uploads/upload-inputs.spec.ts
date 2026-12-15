/**
 * @fileoverview Specifies what a refusal of an upload's declared content type and expected object says.
 * @layer uploads
 */
import type { ResolvedBymaxStorageOptions } from '../server/config/resolved-options'
import { StorageException } from '../server/errors/storage-exception'
import { readContentType, readExpected } from './upload-inputs'

const core = {} as ResolvedBymaxStorageOptions

function refusalOf(run: () => unknown): StorageException {
  try {
    run()
  } catch (error) {
    if (error instanceof StorageException) return error
  }
  throw new Error('expected a refusal')
}

const detailsOf = (error: StorageException): unknown =>
  (error.getResponse() as { error: { details: unknown } }).error.details

describe('readContentType', () => {
  it.each([
    ['one character', 'a'],
    ['254 characters', 'a'.repeat(254)],
    ['255 characters', 'a'.repeat(255)]
  ])('accepts %s', (_what, value) => {
    expect(readContentType(value, core)).toBe(value)
  })

  it.each([
    ['256 characters', 'a'.repeat(256)],
    ['an empty string', ''],
    ['a value that is not text', 7]
  ])('refuses %s and names the field and the rule, not the value', (_what, value) => {
    const error = refusalOf(() => readContentType(value, core))
    expect(error.code).toBe('STORAGE_VALIDATION_FAILED')
    expect(detailsOf(error)).toEqual({
      field: 'contentType',
      reason: 'contentType must be a header value of 1 to 255 characters'
    })
  })
})

describe('readExpected', () => {
  it('refuses a value that is not an object, naming what it must be', () => {
    const error = refusalOf(() => readExpected('text', core))
    expect(detailsOf(error)).toEqual({ field: 'expected', reason: 'expected must be an object' })
  })

  it('refuses an object that cannot be read, without repeating what the getter threw', () => {
    const value = {
      get contentType(): string {
        throw new Error('caller detail')
      },
      sizeBytes: 5
    }
    const error = refusalOf(() => readExpected(value, core))
    expect(detailsOf(error)).toEqual({ field: 'expected', reason: 'expected must be readable' })
  })
})
