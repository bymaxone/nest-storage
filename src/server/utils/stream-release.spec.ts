/**
 * @fileoverview What the stream helpers release when a body is given up or fails: the stream is
 * destroyed, its later errors are heard, its clock is stopped, and a pending head is answered.
 * @layer server/utils
 */
import { ok } from 'node:assert/strict'
import { PassThrough, Readable } from 'node:stream'
import { ReadableStream } from 'node:stream/web'
import type { ObjectMetadata } from '../../shared/types/storage-types'
import type { ResolvedBymaxStorageOptions } from '../config/resolved-options'
import { nodeBodyOf } from './download-body'
import { readDownloadBody } from './download-buffer'
import { withIdleTimeout } from './idle-timeout'
import { holdSource, peekFirstBytes, readStreamUpTo } from './stream-utils'
import { bufferStreamForScan } from './upload-body'

/** A stream that delivers nothing until the test makes it. */
function silentSource(): Readable {
  return new Readable({ read() {} })
}

/** The answer of `pending`, or `'pending'` when it has none shortly after: a head nobody ends stays so. */
async function answerOf<T>(pending: Promise<T>): Promise<T | 'pending'> {
  let timer: NodeJS.Timeout | undefined
  const waited = new Promise<'pending'>((resolve) => {
    timer = setTimeout(resolve, 100, 'pending')
  })
  try {
    return await Promise.race([pending, waited])
  } finally {
    clearTimeout(timer)
  }
}

describe('a stream given up before it is read', () => {
  /*
   * The size is refused from the metadata alone, so nothing else ever touches the body.
   */
  it('is destroyed when the object is larger than maxBytes by its own metadata', async () => {
    const body = silentSource()
    const metadata = { size: 10 } as ObjectMetadata

    await expect(readDownloadBody(body, metadata, 5, undefined, {})).rejects.toMatchObject({
      code: 'STORAGE_SIZE_EXCEEDED'
    })

    expect(body.destroyed).toBe(true)
  })

  /*
   * The refusal comes before the first read, so the caller's stream is released here or never.
   */
  it('is destroyed when a pre-upload scan has no maximum to bound it', async () => {
    const body = silentSource()
    const options = { multipart: { thresholdBytes: 1000 } } as ResolvedBymaxStorageOptions

    await expect(bufferStreamForScan(body, {}, undefined, options)).rejects.toMatchObject({
      code: 'STORAGE_VALIDATION_FAILED'
    })

    expect(body.destroyed).toBe(true)
  })
})

describe('an error of a stream nobody reads yet', () => {
  /*
   * An 'error' emitted with no listener is thrown by emit itself.
   */
  it('is heard on the adapter of a web download body', () => {
    const adapter = nodeBodyOf(new ReadableStream<Uint8Array>() as never, {})
    ok(adapter instanceof Readable, 'a web body is handed on as a Node stream')

    expect(() => adapter.emit('error', new Error('reset'))).not.toThrow()
    adapter.destroy()
  })

  /*
   * The source's iterator listens only from the first read, and nothing has read yet.
   */
  it('is heard on a source as soon as the idle guard wraps it', () => {
    const source = new PassThrough()
    const guarded = withIdleTimeout(source, 1000)

    expect(() => source.emit('error', new Error('reset'))).not.toThrow()
    guarded.destroy()
  })

  /*
   * Such a source gets no destroy-on-error listener, so the hearing one is all it has.
   */
  it('is heard on a held source that has no once()', () => {
    const source = new PassThrough()
    Object.defineProperty(source, 'once', { value: undefined, configurable: true })

    holdSource(source)

    expect(() => source.emit('error', new Error('reset'))).not.toThrow()
  })
})

describe('the clock of a read', () => {
  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] })
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  /*
   * A timer left running would hold the process for the whole idle limit after the failure.
   */
  it('is stopped when the guarded source fails', async () => {
    const source = silentSource()
    const guarded = withIdleTimeout(source, 1000)
    const failed = new Promise<unknown>((resolve) => guarded.once('error', resolve))
    guarded.resume()

    source.destroy(new Error('reset'))

    await expect(failed).resolves.toMatchObject({ message: 'reset' })
    expect(jest.getTimerCount()).toBe(0)
  })

  /*
   * A timer left running would later destroy a source that was read to its end.
   */
  it('is stopped when a bounded read reaches the end of its source', async () => {
    const source = Readable.from([Buffer.from('ab')])
    const idle = { ms: 1000, error: new Error('silent') }

    await expect(readStreamUpTo(source, 10, idle)).resolves.toEqual(Buffer.from('ab'))

    expect(jest.getTimerCount()).toBe(0)
  })
})

describe('a source given up for silence', () => {
  /*
   * The rejection alone would leave the silent source open.
   */
  it('is destroyed, and the read rejects with the error it was given', async () => {
    const source = silentSource()
    const error = new Error('silent')

    await expect(readStreamUpTo(source, 10, { ms: 20, error })).rejects.toBe(error)

    expect(source.destroyed).toBe(true)
  })
})

describe('the head of a source that is lost while it is peeked', () => {
  const EMPTY_HEAD = { head: Buffer.alloc(0) }

  /*
   * Only the 'close' reports this loss; a peek it does not end stays pending.
   */
  it('is answered when the source is destroyed with no error', async () => {
    const source = silentSource()
    const peeking = peekFirstBytes(source, 8)

    source.destroy()

    await expect(answerOf(peeking)).resolves.toMatchObject(EMPTY_HEAD)
  })

  /*
   * With no 'close', the 'error' is the only thing that can end the peek.
   */
  it('is answered when the source fails and never reports a close', async () => {
    const source = new Readable({ emitClose: false, read() {} })
    const peeking = peekFirstBytes(source, 8)

    source.destroy(new Error('reset'))

    await expect(answerOf(peeking)).resolves.toMatchObject(EMPTY_HEAD)
  })
})
