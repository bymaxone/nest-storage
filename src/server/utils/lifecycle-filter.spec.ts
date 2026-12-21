/**
 * @fileoverview Specifies the shape of the filter that selects objects by a tag.
 * @layer server/utils
 */
import { taggedFilter } from './lifecycle-filter'

const tag = { Key: 'bymax-upload', Value: 'pending' }

describe('taggedFilter', () => {
  it('pairs a prefix and a tag under And, which S3 reads as two predicates', () => {
    expect(taggedFilter('uploads/', tag)).toEqual({ And: { Prefix: 'uploads/', Tags: [tag] } })
  })

  it('is a plain Tag filter when there is no prefix, since And needs two predicates', () => {
    expect(taggedFilter('', tag)).toEqual({ Tag: tag })
  })
})
