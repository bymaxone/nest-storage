/**
 * @fileoverview A download whose body is a web `ReadableStream`, the answer of the SDK's fetch
 * handler: it reads whole through `download` and `downloadBuffer`, and the idle guard cancels it
 * when it stalls. The S3 client is a `send` spy that returns the body.
 * @layer server/services
 */
import { ReadableStream } from 'node:stream/web'
import type { S3Client } from '@aws-sdk/client-s3'
import { StorageService } from './storage.service'
import type { StorageException } from '../errors/storage-exception'
import type { S3ClientProvider } from '../providers/s3-client.provider'
import { KeyResolverService } from './key-resolver.service'
import { IdempotencyCache } from '../utils/idempotency-cache'
import { applyDefaults } from '../config/apply-defaults'
import type { ValidationService } from './validation.service'
import type { FileScannerService } from './file-scanner.service'

const IDLE_MS = 100

/** A service whose client answers every `send` with `{ Body: body() }`. */
function serviceAnswering(body: () => unknown): StorageService {
  const resolved = applyDefaults({
    endpoint: 'https://s3.example.com',
    region: 'us-east-1',
    bucket: 'test-bucket',
    credentials: { accessKeyId: 'k', secretAccessKey: 's' },
    bodyIdleTimeoutMs: IDLE_MS
  })
  const client = { send: () => Promise.resolve({ Body: body() }) } as unknown as S3Client
  const s3Provider = {
    isConfigured: (): boolean => true,
    getClient: (): S3Client => client
  } as unknown as S3ClientProvider
  return new StorageService(
    resolved,
    s3Provider,
    new KeyResolverService(resolved),
    new IdempotencyCache(100, 60_000, () => 0),
    { validate: jest.fn() } as unknown as ValidationService,
    { isEnabled: () => false } as unknown as FileScannerService
  )
}

/** A web stream that hands out `chunks`, then ends. */
function webOf(chunks: Buffer[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new Uint8Array(chunk))
      controller.close()
    }
  })
}

/** Drains a stream to one buffer. */
async function collect(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of stream as AsyncIterable<Buffer>) chunks.push(chunk)
  return Buffer.concat(chunks)
}

const BYTES = [Buffer.from('web '), Buffer.from('stream '), Buffer.alloc(64 * 1024, 7)]
const WHOLE = Buffer.concat(BYTES)

describe('StorageService — a web stream download body', () => {
  it('download reads it whole as a Node stream', async () => {
    const service = serviceAnswering(() => webOf(BYTES))
    const { stream } = await service.download({ key: 'a.bin' })
    expect((await collect(stream)).equals(WHOLE)).toBe(true)
  })

  it('downloadBuffer returns it whole', async () => {
    const service = serviceAnswering(() => webOf(BYTES))
    const { buffer } = await service.downloadBuffer({ key: 'a.bin' })
    expect(buffer.equals(WHOLE)).toBe(true)
  })

  it('cancels a stalled body under a pending read and fails it with STORAGE_TIMEOUT body-idle', async () => {
    // One chunk, then silence: the pending read for the second one is what the guard cuts.
    let cancelled = false
    const service = serviceAnswering(
      () =>
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(Buffer.from('first')))
          },
          cancel() {
            cancelled = true
          }
        })
    )
    const { stream } = await service.download({ key: 'a.bin' })
    const err = await collect(stream).catch((e: unknown) => e)
    const response = (err as StorageException).getResponse() as {
      error: { code: string; details: Record<string, unknown> }
    }
    expect(response.error.code).toBe('STORAGE_TIMEOUT')
    expect(response.error.details.phase).toBe('body-idle')
    expect({ cancelled }).toEqual({ cancelled: true })
  })
})
