/**
 * @fileoverview Specifies how a `HeadObject` answer becomes a stored object.
 * @layer uploads
 */
import { toStoredObject } from './upload-object'

const modified = new Date('2026-01-02T03:04:05.000Z')

describe('toStoredObject', () => {
  it('reads the size, the type, the tag and the time', () => {
    const answer = {
      ContentLength: 5,
      ContentType: 'text/plain',
      ETag: '"e"',
      LastModified: modified
    }
    expect(toStoredObject(answer, {})).toEqual({
      sizeBytes: 5,
      contentType: 'text/plain',
      etag: '"e"',
      storedAt: '2026-01-02T03:04:05.000Z'
    })
  })

  it('reads an answer without a content type as an empty one', () => {
    const answer = { ContentLength: 5, ETag: '"e"', LastModified: modified }
    expect(toStoredObject(answer, {}).contentType).toBe('')
  })
})
