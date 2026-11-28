/**
 * @fileoverview Unit tests for the Provider Recipes: endpoint/region/addressing
 * per provider, the R2 custom-domain requirement, the DO CDN host, the non-AWS
 * checksum opt-out (present on all five non-AWS recipes, absent on AWS), session
 * token forwarding, and determinism (same input → deep-equal output).
 * @layer server/config
 */
import { providerRecipes } from './provider-recipes'

const CREDS = { accessKeyId: 'AKIA', secretAccessKey: 'secret' }

describe('providerRecipes.awsS3', () => {
  it('builds the regional endpoint and keeps the SDK default checksum behaviour', () => {
    // AWS keeps 'WHEN_SUPPORTED' — no checksum overrides in the recipe.
    const config = providerRecipes.awsS3({ region: 'us-east-1', bucket: 'b', ...CREDS })
    expect(config.endpoint).toBe('https://s3.us-east-1.amazonaws.com')
    expect(config.forcePathStyle).toBe(false)
    expect(config.publicBaseUrl).toBe('https://b.s3.us-east-1.amazonaws.com')
    expect(config.serverSideEncryption).toBe('AES256')
    expect(config.requestChecksumCalculation).toBeUndefined()
    expect(config.responseChecksumValidation).toBeUndefined()
  })

  it('forwards a session token only when provided', () => {
    // Present → forwarded; absent → omitted.
    const withToken = providerRecipes.awsS3({
      region: 'us-east-1',
      bucket: 'b',
      ...CREDS,
      sessionToken: 'tok',
    })
    expect(withToken.credentials.sessionToken).toBe('tok')
    const without = providerRecipes.awsS3({ region: 'us-east-1', bucket: 'b', ...CREDS })
    expect(without.credentials.sessionToken).toBeUndefined()
    // The conditional spread must OMIT the key when absent, not set it to undefined.
    expect('sessionToken' in without.credentials).toBe(false)
  })
})

describe('providerRecipes.digitalOceanSpaces', () => {
  it('builds the Spaces endpoint, a CDN host, and opts out of checksums', () => {
    // DO Spaces sets `defaultPublicRead` and needs the checksum opt-out.
    const config = providerRecipes.digitalOceanSpaces({ region: 'nyc3', bucket: 'b', ...CREDS })
    expect(config.endpoint).toBe('https://nyc3.digitaloceanspaces.com')
    expect(config.publicBaseUrl).toBe('https://b.nyc3.digitaloceanspaces.com')
    expect(config.cdnBaseUrl).toBe('https://b.nyc3.cdn.digitaloceanspaces.com')
    expect(config.forcePathStyle).toBe(false)
    expect(config.defaultPublicRead).toBe(true)
    expect(config.requestChecksumCalculation).toBe('WHEN_REQUIRED')
    expect(config.responseChecksumValidation).toBe('WHEN_REQUIRED')
  })
})

describe('providerRecipes.cloudflareR2', () => {
  it('sets region auto, the account endpoint, and the custom domain as publicBaseUrl', () => {
    // R2 has no working default public host — customDomain drives publicBaseUrl.
    const config = providerRecipes.cloudflareR2({
      accountId: 'abc',
      bucket: 'b',
      customDomain: 'https://cdn.example.com',
      ...CREDS,
    })
    expect(config.region).toBe('auto')
    expect(config.endpoint).toBe('https://abc.r2.cloudflarestorage.com')
    expect(config.publicBaseUrl).toBe('https://cdn.example.com')
    expect(config.forcePathStyle).toBe(false)
    expect(config.requestChecksumCalculation).toBe('WHEN_REQUIRED')
  })
})

describe('providerRecipes.backblazeB2', () => {
  it('uses virtual-hosted addressing and opts out of checksums', () => {
    // B2 supports both styles; virtual-hosted matches publicBaseUrl.
    const config = providerRecipes.backblazeB2({
      region: 'us-west-002',
      bucket: 'b',
      endpointHost: 's3.us-west-002.backblazeb2.com',
      ...CREDS,
    })
    expect(config.endpoint).toBe('https://s3.us-west-002.backblazeb2.com')
    expect(config.forcePathStyle).toBe(false)
    expect(config.publicBaseUrl).toBe('https://b.s3.us-west-002.backblazeb2.com')
    expect(config.responseChecksumValidation).toBe('WHEN_REQUIRED')
  })
})

describe('providerRecipes.minio', () => {
  it('uses path-style addressing and defaults the region', () => {
    // Absent region → 'us-east-1'; a trailing slash is trimmed from publicBaseUrl.
    const config = providerRecipes.minio({
      endpoint: 'http://localhost:9000/',
      bucket: 'b',
      ...CREDS,
    })
    expect(config.forcePathStyle).toBe(true)
    expect(config.region).toBe('us-east-1')
    expect(config.publicBaseUrl).toBe('http://localhost:9000/b')
    expect(config.requestChecksumCalculation).toBe('WHEN_REQUIRED')
  })

  it('honors an explicit region', () => {
    // A provided region overrides the default.
    const config = providerRecipes.minio({
      endpoint: 'http://localhost:9000',
      bucket: 'b',
      region: 'eu-1',
      ...CREDS,
    })
    expect(config.region).toBe('eu-1')
    expect(config.publicBaseUrl).toBe('http://localhost:9000/b')
  })
})

describe('providerRecipes.wasabi', () => {
  it('builds the Wasabi endpoint and opts out of checksums', () => {
    // Wasabi rejects the SDK's default integrity headers.
    const config = providerRecipes.wasabi({ region: 'us-east-1', bucket: 'b', ...CREDS })
    expect(config.endpoint).toBe('https://s3.us-east-1.wasabisys.com')
    expect(config.forcePathStyle).toBe(false)
    expect(config.publicBaseUrl).toBe('https://b.s3.us-east-1.wasabisys.com')
    expect(config.requestChecksumCalculation).toBe('WHEN_REQUIRED')
  })
})

describe('providerRecipes table', () => {
  it('holds exactly the six published recipes', () => {
    // The table is `as const`, which Stryker does not mutate: a recipe added or dropped shows here.
    expect(Object.keys(providerRecipes).sort()).toStrictEqual(
      ['awsS3', 'backblazeB2', 'cloudflareR2', 'digitalOceanSpaces', 'minio', 'wasabi'].sort(),
    )
  })

  it('gives every non-AWS recipe exactly the checksum opt-out pair, and AWS none', () => {
    // The shared opt-out table is `as const` too; compare the checksum keys whole, not one at a time.
    const checksumKeys = (config: object): Record<string, unknown> =>
      Object.fromEntries(
        Object.entries(config).filter(([key]) => key.toLowerCase().includes('checksum')),
      )
    const optOut = {
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    }
    const base = { region: 'r', bucket: 'b', ...CREDS }
    const r2 = { accountId: 'a', bucket: 'b', customDomain: 'https://c.example', ...CREDS }
    const mi = { endpoint: 'http://m:9000', bucket: 'b', ...CREDS }
    expect(checksumKeys(providerRecipes.awsS3(base))).toStrictEqual({})
    expect(checksumKeys(providerRecipes.digitalOceanSpaces(base))).toStrictEqual(optOut)
    expect(checksumKeys(providerRecipes.wasabi(base))).toStrictEqual(optOut)
    expect(checksumKeys(providerRecipes.cloudflareR2(r2))).toStrictEqual(optOut)
    expect(checksumKeys(providerRecipes.backblazeB2({ ...base, endpointHost: 'h' }))).toStrictEqual(
      optOut,
    )
    expect(checksumKeys(providerRecipes.minio(mi))).toStrictEqual(optOut)
  })
})

describe('providerRecipes determinism', () => {
  it('returns deep-equal output for the same input across every recipe', () => {
    // Recipes are pure references — no hidden state between calls.
    const base = { region: 'us-east-1', bucket: 'b', ...CREDS }
    expect(providerRecipes.awsS3(base)).toEqual(providerRecipes.awsS3(base))
    expect(providerRecipes.digitalOceanSpaces(base)).toEqual(
      providerRecipes.digitalOceanSpaces(base),
    )
    expect(providerRecipes.wasabi(base)).toEqual(providerRecipes.wasabi(base))
    const r2 = { accountId: 'abc', bucket: 'b', customDomain: 'https://cdn.example.com', ...CREDS }
    expect(providerRecipes.cloudflareR2(r2)).toEqual(providerRecipes.cloudflareR2(r2))
    const b2 = { region: 'r', bucket: 'b', endpointHost: 'h', ...CREDS }
    expect(providerRecipes.backblazeB2(b2)).toEqual(providerRecipes.backblazeB2(b2))
    const mi = { endpoint: 'http://localhost:9000', bucket: 'b', ...CREDS }
    expect(providerRecipes.minio(mi)).toEqual(providerRecipes.minio(mi))
  })
})
