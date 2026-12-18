/**
 * @fileoverview Specifies what a refusal of an upload's declared content type and expected object says.
 * @layer uploads
 */
import type { ResolvedBymaxStorageOptions } from '../server/config/resolved-options'
import { StorageException } from '../server/errors/storage-exception'
import {
  readContentType,
  readExpected,
  readPartNumbers,
  readParts,
  readSizeBytes
} from './upload-inputs'

const core = {
  multipart: { thresholdBytes: 5 * 1024 * 1024, partSizeBytes: 5 * 1024 * 1024 }
} as ResolvedBymaxStorageOptions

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

  it('refuses a size that cannot be read under the same name, without repeating the getter', () => {
    const value = {
      contentType: 'text/plain',
      get sizeBytes(): number {
        throw new Error('caller detail')
      }
    }
    const error = refusalOf(() => readExpected(value, core))
    expect(detailsOf(error)).toEqual({ field: 'expected', reason: 'expected must be readable' })
  })
})

describe('readExpected on a valid declaration', () => {
  it('returns the content type and the size it was given', () => {
    expect(readExpected({ contentType: 'text/plain', sizeBytes: 5 }, core)).toEqual({
      contentType: 'text/plain',
      sizeBytes: 5
    })
  })
})

describe('readSizeBytes', () => {
  it.each([[0], [-1], [1.5], ['5'], [undefined]])('refuses %p and names the rule', (value) => {
    const error = refusalOf(() => readSizeBytes(value, core))
    expect(detailsOf(error)).toEqual({
      field: 'sizeBytes',
      reason: 'sizeBytes must be a whole number of 1 or more'
    })
  })
})

describe('readPartNumbers', () => {
  it('refuses an empty list, naming the bound', () => {
    const error = refusalOf(() => readPartNumbers([], 3, 2))
    expect(error.code).toBe('STORAGE_INVALID_PART_COUNT')
    expect(detailsOf(error)).toEqual({
      field: 'partNumbers',
      reason: 'partNumbers must be a list of 1 to 2 entries'
    })
  })

  it.each([[[4]], [[1, 1]], [[0]]])('refuses %j, naming the range', (given) => {
    const error = refusalOf(() => readPartNumbers(given, 3, 5))
    expect(error.code).toBe('STORAGE_INVALID_PART_COUNT')
    expect(detailsOf(error)).toEqual({
      field: 'partNumbers',
      reason: 'partNumbers must be distinct whole numbers from 1 to 3'
    })
  })

  it('returns the numbers it was given', () => {
    expect(readPartNumbers([3, 1], 3, 5)).toEqual([3, 1])
  })
})

describe('readParts', () => {
  it('reads the part number and the ETag of each entry', () => {
    expect(readParts([{ partNumber: 1, etag: '"a"' }])).toEqual([{ partNumber: 1, etag: '"a"' }])
  })

  it('refuses a list that is empty, naming the bound', () => {
    expect(detailsOf(refusalOf(() => readParts([])))).toEqual({
      field: 'parts',
      reason: 'parts must be a list of 1 to 10000 entries'
    })
  })

  it('refuses a part number that is not a number from 1', () => {
    const error = refusalOf(() => readParts([{ partNumber: 0, etag: 'a' }]))
    expect(detailsOf(error)).toEqual({ field: 'parts', reason: 'parts must be numbered from 1' })
  })

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['1025 characters', 'a'.repeat(1025)]
  ])('refuses an ETag that is %s', (_what, etag) => {
    const error = refusalOf(() => readParts([{ partNumber: 1, etag }]))
    expect(detailsOf(error)).toEqual({
      field: 'parts',
      reason: 'parts must be each given with the ETag its upload answered'
    })
  })

  it('refuses an ETag that cannot be read under the parts name, without repeating the getter', () => {
    const entry = {
      partNumber: 1,
      get etag(): string {
        throw new Error('caller detail')
      }
    }
    const error = refusalOf(() => readParts([entry]))
    expect(detailsOf(error)).toEqual({ field: 'parts', reason: 'parts must be readable' })
  })

  it('accepts an ETag of 1024 characters', () => {
    const etag = 'a'.repeat(1024)
    expect(readParts([{ partNumber: 1, etag }])).toEqual([{ partNumber: 1, etag }])
  })
})
