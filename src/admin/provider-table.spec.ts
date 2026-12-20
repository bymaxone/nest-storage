/**
 * @fileoverview The closed table that names a provider by its endpoint host: one case per entry, and
 * `other` for every host it does not know.
 * @layer admin
 */
import { PROVIDER_NAMES, providerOfHost } from './provider-table'

describe('providerOfHost', () => {
  it.each([
    ['s3.us-east-1.amazonaws.com', 'aws-s3'],
    ['s3.cn-north-1.amazonaws.com.cn', 'aws-s3'],
    ['abc123.r2.cloudflarestorage.com', 'cloudflare-r2'],
    ['s3.us-west-004.backblazeb2.com', 'backblaze-b2'],
    ['nyc3.digitaloceanspaces.com', 'digitalocean-spaces'],
    ['s3.us-east-1.wasabisys.com', 'wasabi']
  ])('names %s as %s', (host, expected) => {
    expect(providerOfHost(host)).toBe(expected)
  })

  it.each(['localhost', 'minio.internal', 'storage.example.com', 'amazonaws.com.evil.test'])(
    'never guesses for %s',
    (host) => {
      expect(providerOfHost(host)).toBe('other')
    }
  )

  it('lists every provider the description can name, minio included', () => {
    expect([...PROVIDER_NAMES].sort()).toEqual(
      [
        'aws-s3',
        'backblaze-b2',
        'cloudflare-r2',
        'digitalocean-spaces',
        'minio',
        'other',
        'wasabi'
      ].sort()
    )
  })
})
