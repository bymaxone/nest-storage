/**
 * @fileoverview Pins the runtime surface of the `./shared` barrel, so a re-export that is dropped,
 * added or pointed at another value fails here and the barrel is measured like any other file.
 * @layer shared/barrel
 */
import * as barrel from './index'
import { STORAGE_ERROR_CODES } from './constants/error-codes.constants'
import {
  DEFAULT_DOC_MIME_WHITELIST,
  DEFAULT_IMAGE_MIME_WHITELIST,
  DEFAULT_VIDEO_MIME_WHITELIST
} from './constants/mime-types.constants'
import {
  DEFAULT_MULTIPART_PART_SIZE_BYTES,
  DEFAULT_MULTIPART_QUEUE_SIZE,
  DEFAULT_MULTIPART_THRESHOLD_BYTES,
  DEFAULT_SIGNED_URL_TTL_SECONDS,
  MAX_SIGNED_URL_TTL_SECONDS
} from './constants/default-ttls.constants'

describe('shared barrel', () => {
  it('exports exactly the published runtime names', () => {
    // Types vanish at runtime, so the barrel's value surface is the constants alone.
    expect(Object.keys(barrel).sort()).toStrictEqual([
      'DEFAULT_DOC_MIME_WHITELIST',
      'DEFAULT_IMAGE_MIME_WHITELIST',
      'DEFAULT_MULTIPART_PART_SIZE_BYTES',
      'DEFAULT_MULTIPART_QUEUE_SIZE',
      'DEFAULT_MULTIPART_THRESHOLD_BYTES',
      'DEFAULT_SIGNED_URL_TTL_SECONDS',
      'DEFAULT_VIDEO_MIME_WHITELIST',
      'MAX_SIGNED_URL_TTL_SECONDS',
      'STORAGE_ERROR_CODES'
    ])
  })

  it('re-exports each constant as the very value its module defines', () => {
    // A re-export of a copy would let the two drift apart without any test noticing.
    expect(barrel.STORAGE_ERROR_CODES).toBe(STORAGE_ERROR_CODES)
    expect(barrel.DEFAULT_IMAGE_MIME_WHITELIST).toBe(DEFAULT_IMAGE_MIME_WHITELIST)
    expect(barrel.DEFAULT_VIDEO_MIME_WHITELIST).toBe(DEFAULT_VIDEO_MIME_WHITELIST)
    expect(barrel.DEFAULT_DOC_MIME_WHITELIST).toBe(DEFAULT_DOC_MIME_WHITELIST)
    expect(barrel.DEFAULT_SIGNED_URL_TTL_SECONDS).toBe(DEFAULT_SIGNED_URL_TTL_SECONDS)
    expect(barrel.MAX_SIGNED_URL_TTL_SECONDS).toBe(MAX_SIGNED_URL_TTL_SECONDS)
    expect(barrel.DEFAULT_MULTIPART_THRESHOLD_BYTES).toBe(DEFAULT_MULTIPART_THRESHOLD_BYTES)
    expect(barrel.DEFAULT_MULTIPART_PART_SIZE_BYTES).toBe(DEFAULT_MULTIPART_PART_SIZE_BYTES)
    expect(barrel.DEFAULT_MULTIPART_QUEUE_SIZE).toBe(DEFAULT_MULTIPART_QUEUE_SIZE)
  })
})
