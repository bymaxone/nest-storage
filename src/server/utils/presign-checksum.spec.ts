/**
 * @fileoverview Specifies the middleware that keeps the SDK's checksum out of a presigned upload URL.
 * @layer server/utils
 */
import { PutObjectCommand, UploadPartCommand } from '@aws-sdk/client-s3'
import { dropChecksum, withoutPartChecksum, withoutPutChecksum } from './presign-checksum'

describe('dropChecksum', () => {
  it('removes the checksum headers and keeps the others, whatever their case', async () => {
    const headers: Record<string, string> = {
      'x-amz-checksum-crc32': 'a',
      'X-Amz-Sdk-Checksum-Algorithm': 'CRC32',
      'content-type': 'text/plain'
    }
    const next = jest.fn(() => Promise.resolve('signed'))
    await expect(dropChecksum(next)({ request: { headers } })).resolves.toBe('signed')
    expect(headers).toEqual({ 'content-type': 'text/plain' })
    expect(next).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['no request', {}],
    ['a request that is not an object', { request: 'text' }],
    ['a request without headers', { request: {} }],
    ['a request whose headers are not an object', { request: { headers: 'x' } }],
    ['a request whose headers are null', { request: { headers: null } }]
  ])('signs on when it is given %s', async (_what, args) => {
    const next = jest.fn(() => Promise.resolve('signed'))
    await expect(dropChecksum(next)(args)).resolves.toBe('signed')
  })
})

describe('the command wrappers', () => {
  it('return the command they were given, with the middleware added', () => {
    const put = new PutObjectCommand({ Bucket: 'b', Key: 'k' })
    const part = new UploadPartCommand({ Bucket: 'b', Key: 'k', UploadId: 'u', PartNumber: 1 })
    expect(withoutPutChecksum(put)).toBe(put)
    expect(withoutPartChecksum(part)).toBe(part)
    expect(put.middlewareStack.identify()).toEqual(
      expect.arrayContaining([expect.stringContaining('bymaxStorageDropPresignChecksum')])
    )
  })
})
