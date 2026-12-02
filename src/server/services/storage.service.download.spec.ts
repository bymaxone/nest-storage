/**
 * @fileoverview Unit tests for the download paths: the streaming `download()` and
 * the buffer-materializing `downloadBuffer()`. The S3 client is a `send` spy that
 * returns mock GetObject responses.
 * @layer server/services
 */
import { createServer, get, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Readable } from 'node:stream'
import type { S3Client } from '@aws-sdk/client-s3'
import { StorageService } from './storage.service'
import type { StorageException } from '../errors/storage-exception'
import type { S3ClientProvider } from '../providers/s3-client.provider'
import { KeyResolverService } from './key-resolver.service'
import { IdempotencyCache } from '../utils/idempotency-cache'
import { applyDefaults } from '../config/apply-defaults'
import type { ValidationService } from './validation.service'
import type { FileScannerService } from './file-scanner.service'
import { ok } from 'node:assert/strict'

function makePassthroughValidation(): ValidationService {
  return {
    validate: jest
      .fn()
      .mockImplementation((input: { body: unknown }) => Promise.resolve({ body: input.body }))
  } as unknown as ValidationService
}

function makeDisabledScanner(): FileScannerService {
  return {
    isEnabled: jest.fn().mockReturnValue(false),
    getMode: jest.fn().mockReturnValue(null),
    scan: jest.fn()
  } as unknown as FileScannerService
}

const SERVER_ERROR = { name: 'InternalError', message: 'boom', $metadata: { httpStatusCode: 500 } }

interface Harness {
  service: StorageService
  send: jest.Mock
}

function makeService(): Harness {
  const resolved = applyDefaults({
    endpoint: 'https://s3.example.com',
    region: 'us-east-1',
    bucket: 'test-bucket',
    credentials: { accessKeyId: 'k', secretAccessKey: 's' },
    publicBaseUrl: 'https://cdn.example.com'
  })
  const send = jest.fn()
  const client = { send } as unknown as S3Client
  const s3Provider = {
    isConfigured: (): boolean => true,
    getClient: (): S3Client => client
  } as unknown as S3ClientProvider
  const keyResolver = new KeyResolverService(resolved)
  const cache = new IdempotencyCache(100, 60_000, () => 0)
  const service = new StorageService(
    resolved,
    s3Provider,
    keyResolver,
    cache,
    makePassthroughValidation(),
    makeDisabledScanner()
  )
  return { service, send }
}

/** Returns the command input of the first `send` call. */
function firstInput(send: jest.Mock): Record<string, unknown> {
  const calls = send.mock.calls as [{ input: Record<string, unknown> }][]
  const [call] = calls
  ok(call, 'the client was called')
  return call[0].input
}

/** Extracts the `error.details` map from a rejected StorageException promise. */
function detailsOf(err: unknown): Record<string, unknown> {
  return (
    ((err as StorageException).getResponse() as { error: { details?: Record<string, unknown> } })
      .error.details ?? {}
  )
}

/** Drains a stream to a string. */
async function collect(stream: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString()
}

describe('StorageService — download', () => {
  it('returns a consumable stream and the object metadata', async () => {
    // The GetObject body is returned as a Node Readable alongside metadata.
    const { service, send } = makeService()
    const lastModified = new Date('2026-01-01T00:00:00Z')
    send.mockResolvedValue({
      Body: Readable.from([Buffer.from('hello')]),
      ContentLength: 5,
      ContentType: 'text/plain',
      ETag: '"e"',
      LastModified: lastModified
    })
    const { stream, metadata } = await service.download({ key: 'a.txt' })
    expect(await collect(stream)).toBe('hello')
    expect(metadata).toMatchObject({
      key: 'a.txt',
      bucket: 'test-bucket',
      size: 5,
      contentType: 'text/plain',
      etag: '"e"',
      lastModified
    })
  })

  it('forwards Range, IfNoneMatch, and IfMatch to GetObject', async () => {
    // Conditional/partial GET headers are propagated.
    const { service, send } = makeService()
    send.mockResolvedValue({ Body: Readable.from([Buffer.from('x')]) })
    await service.download({ key: 'a.txt', range: 'bytes=0-1', ifNoneMatch: '"a"', ifMatch: '"b"' })
    expect(firstInput(send)).toMatchObject({
      Range: 'bytes=0-1',
      IfNoneMatch: '"a"',
      IfMatch: '"b"'
    })
  })

  it('throws STORAGE_OBJECT_NOT_FOUND when the response has no body', async () => {
    // An empty body is treated as a missing object, carrying key/bucket in details.
    const { service, send } = makeService()
    send.mockResolvedValue({})
    const err = await service.download({ key: 'missing' }).catch((e: unknown) => e)
    expect((err as StorageException).code).toBe('STORAGE_OBJECT_NOT_FOUND')
    const details = detailsOf(err)
    expect(details.key).toBe('missing')
    expect(details).not.toHaveProperty('bucket')
  })

  it('refuses a body that is not a stream with STORAGE_PROVIDER_ERROR', async () => {
    // A request handler that answers with a Blob is refused before the caller sees the body.
    const { service, send } = makeService()
    send.mockResolvedValue({ Body: new Blob(['abc']) })
    const err = await service.download({ key: 'a.txt' }).catch((e: unknown) => e)
    expect((err as StorageException).code).toBe('STORAGE_PROVIDER_ERROR')
    expect(detailsOf(err)).toMatchObject({
      key: 'a.txt',
      reason: 'GetObject returned a body that is not a stream'
    })
  })

  it('hands back the IncomingMessage the SDK answers with in Node', async () => {
    // The SDK's Node handler answers with an http.IncomingMessage; it passes as the Node stream it is.
    const server = createServer((_req, res) => res.end('served'))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const { port } = server.address() as AddressInfo
      const message = await new Promise<IncomingMessage>((resolve) =>
        get({ port, host: '127.0.0.1' }, resolve)
      )
      const { service, send } = makeService()
      send.mockResolvedValue({ Body: message })
      const { stream } = await service.download({ key: 'a.txt' })
      expect(await collect(stream)).toBe('served')
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
  })

  it('maps a provider failure through mapAwsError with the download op context', async () => {
    // A send rejection is mapped to a typed provider error carrying the download context.
    const { service, send } = makeService()
    send.mockRejectedValue(SERVER_ERROR)
    const err = await service.download({ key: 'a.txt' }).catch((e: unknown) => e)
    expect((err as StorageException).code).toBe('STORAGE_PROVIDER_ERROR')
    const details = detailsOf(err)
    expect(details.op).toBe('download')
    expect(details.key).toBe('a.txt')
    expect(details).not.toHaveProperty('bucket')
  })

  it('materializes the object into a Buffer via downloadBuffer', async () => {
    // downloadBuffer reads the same guarded stream as download(), so the body is a stream.
    const { service, send } = makeService()
    send.mockResolvedValue({
      Body: Readable.from([Buffer.from('h'), Buffer.from('i')]),
      ContentLength: 2,
      ContentType: 'application/octet-stream'
    })
    const { buffer, metadata } = await service.downloadBuffer({ key: 'a.bin' })
    expect(buffer.toString()).toBe('hi')
    expect(metadata.size).toBe(2)
  })

  it('maps a source failure as a provider failure, without calling it a stall', async () => {
    // Only silence is mapped to STORAGE_TIMEOUT; a body that errors is a failure of the provider.
    const { service, send } = makeService()
    send.mockResolvedValue({
      Body: new Readable({
        read() {
          this.destroy(new Error('connection reset'))
        }
      }),
      ContentLength: 2
    })

    const error: unknown = await service
      .downloadBuffer({ key: 'a.bin' })
      .catch((err: unknown) => err)

    expect(error).toMatchObject({ code: 'STORAGE_PROVIDER_ERROR' })
    expect(JSON.stringify((error as { getResponse(): unknown }).getResponse())).not.toContain(
      'connection reset'
    )
  })
})
