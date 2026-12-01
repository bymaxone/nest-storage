/**
 * @fileoverview Helpers for the polymorphic upload body (`Buffer`,
 * `NodeJS.ReadableStream`, or `Uint8Array`): type guards, best-effort sizing,
 * a non-consuming first-bytes peek for content validators, and a buffer-to-
 * stream adapter. Hand-rolled with `node:stream` to keep zero runtime deps.
 * @layer server/utils
 */
import { PassThrough, Readable } from 'node:stream'
import { StorageException } from '../errors/storage-exception'
import { STORAGE_ERROR_CODES } from '../../shared/constants/error-codes.constants'
import { absorb } from './absorb'
import { stepOf, verdictOf } from './settle-or-cut'
import {
  BuiltinArrayBuffer,
  BuiltinError,
  BuiltinUint8Array,
  INTRINSIC_PROMISE,
  arrayBufferIsView,
  assertCleanRoot,
  asyncIteratorSymbol,
  bufferAlloc,
  bufferConcat,
  bufferFrom,
  bufferIsBuffer,
  follow,
  objectAssign,
  settles,
  toSymbol
} from './prototype-guard'

/** Every shape accepted as an upload body. */
export type UploadBody = Buffer | NodeJS.ReadableStream | Uint8Array

/**
 * Narrows a body to a `Buffer` or `Uint8Array` (a `Buffer` is a `Uint8Array`).
 *
 * @param body - The polymorphic upload body.
 * @returns `true` for buffer-like bodies.
 */
export function isBufferLike(body: UploadBody): body is Buffer | Uint8Array {
  return body instanceof BuiltinUint8Array
}

/**
 * Narrows a body to a Node readable stream. Within {@link UploadBody}, anything
 * that is not buffer-like is a stream, so the check is the exact complement of
 * {@link isBufferLike}.
 *
 * @param body - The polymorphic upload body.
 * @returns `true` for stream bodies.
 */
export function isReadable(body: UploadBody): body is NodeJS.ReadableStream {
  return !isBufferLike(body)
}

/**
 * Best-effort body size: the byte length for buffer-like bodies, `undefined`
 * for streams whose length is not known up front.
 *
 * @param body - The polymorphic upload body.
 * @returns The size in bytes, or `undefined` for streams.
 */
export function getBodySize(body: UploadBody): number | undefined {
  return isBufferLike(body) ? body.byteLength : undefined
}

/**
 * Reads the first `maxBytes` of a body without consuming it for the actual
 * upload. Buffer-like bodies are sliced zero-copy. Streams are teed through two
 * `PassThrough`s — one feeds the peek, the other becomes the `replacementBody`.
 *
 * The caller MUST upload using the returned `replacementBody`; if it is dropped,
 * the source stream stalls on backpressure once the peek side fills.
 *
 * @param body - The polymorphic upload body.
 * @param maxBytes - The maximum number of leading bytes to read.
 * @param idleMs - Longest silence of a stream while its head is read; `0` waits without limit.
 * @returns The peeked head and the body to use for the upload.
 * @throws StorageException `STORAGE_TIMEOUT` (`details.phase: 'source-idle'`) for a silent source.
 */
export async function peekFirstBytes(
  body: UploadBody,
  maxBytes: number,
  idleMs = 0
): Promise<{ head: Buffer; replacementBody: UploadBody }> {
  if (isBufferLike(body)) {
    const buf = bufferIsBuffer(body) ? body : bufferFrom(body)
    return { head: buf.subarray(0, maxBytes), replacementBody: buf }
  }
  // The tee attaches a data listener to the caller's stream, which starts it flowing, so the root is checked first.
  assertCleanRoot()
  const failed = failedInPlaceOf(body)
  return failed
    ? settles({ head: bufferAlloc(0), replacementBody: failed })
    : await verdictOf(teeAndPeek(body, maxBytes, idleMs))
}

/** The engine's `Promise` constructor, captured at load, so a replaced global is not read. */
const NativePromise: PromiseConstructor = INTRINSIC_PROMISE

/** The streams whose later errors are already heard. */
const HEARD = new WeakSet()

/** The live streams already set to be destroyed on their first error. */
const HELD = new WeakSet()

/** Whether `stream` is new to `seen`, which it joins: so a listener is added once for each stream. */
function firstTime(seen: WeakSet<object>, stream: object): boolean {
  const first = !seen.has(stream)
  seen.add(stream)
  return first
}

/**
 * Hears every later error of a stream for as long as it lives, since one raised with nothing
 * listening is uncaught. One listener for each stream, however often this is asked. Anything
 * without `on` is left alone.
 */
export function hearErrors(stream: Partial<Readable>): void {
  if (typeof stream.on !== 'function' || !firstTime(HEARD, stream)) return
  stream.on('error', () => undefined)
}

/**
 * Takes hold of a stream as an upload is handed it. One that already ended, failed or was destroyed
 * is replaced by a stream that has already failed. A live one is destroyed as soon as it reports an
 * error, so that a read which subscribes afterwards finds it failed instead of waiting for events
 * that are past.
 *
 * @param source - The caller's stream.
 * @returns The stream to upload: `source` itself, or the failed one in its place.
 */
export function holdSource(source: NodeJS.ReadableStream): NodeJS.ReadableStream {
  hearErrors(source as Partial<Readable>)
  const failed = failedInPlaceOf(source)
  if (failed) {
    return failed
  }
  // Destroyed without an error, as `destroyStream` explains.
  if (firstTime(HELD, source)) {
    ;(source as Partial<Readable>).once?.('error', () => {
      destroyStream(source)
    })
  }
  return source
}

/**
 * Brings an old-style stream, one with no boolean `destroyed` property, to a Node `Readable`, so that
 * its end, error and close are heard from the call on. An `'error'` is a loss, and a `'close'` one
 * only before the end; Node's `Readable.prototype.wrap` destroys on every one, dropping the bytes it still holds. The
 * source is resumed, since one such as `form-data` delivers nothing until then.
 *
 * @param source - The caller's stream.
 * @returns `source` itself when it has the flag, otherwise the `Readable` that reads it.
 */
export function asReadable(source: NodeJS.ReadableStream): NodeJS.ReadableStream {
  if (typeof (source as Partial<Readable>).destroyed === 'boolean') {
    return source
  }
  let ended = false
  let paused = false
  const adapter = new Readable({
    read: () => {
      if (paused) {
        paused = false
        source.resume()
      }
    },
    // An upload that gives the adapter up before the end releases the source too.
    destroy: (error, done) => {
      if (!ended) destroyStream(source)
      done(error)
    }
  })
  source.on('data', (chunk) => {
    if (!adapter.push(chunk)) {
      paused = true
      source.pause()
    }
  })
  source.on('end', () => {
    ended = true
    adapter.push(null)
  })
  // Both give the adapter up with no error: releasing the source can raise either, and an error then
  // reaches a request body nothing listens to.
  source.on('error', () => adapter.destroy())
  source.on('close', () => {
    if (!ended) adapter.destroy()
  })
  source.resume()
  return adapter
}

/**
 * Emitted by a stream that stands for a source, when that source closed before its end with no error
 * to report, so that whoever sends it stops waiting. An event of its own: an `'error'` on a request
 * body reaches the SDK's wrappers of it.
 */
export const SOURCE_LOST = toSymbol('source-lost')

/**
 * Calls `lost` when a source is destroyed before its end, which with no error to report only its
 * `'close'` says. Node marks a stream destroyed before it closes it, so a `'close'` emitted by hand on
 * a live source is not a loss. Every `'close'` is heard, since a real one may follow such a one.
 * `lost` may be called again, and after an error the caller already handled.
 *
 * @param source - The caller's stream.
 * @param ended - Whether the source reached its end.
 * @param lost - What to do about the loss.
 */
export function onSourceLost(
  source: NodeJS.ReadableStream,
  ended: () => boolean,
  lost: () => void
): void {
  source.on('close', () => {
    if ((source as Partial<Readable>).destroyed === true && !ended()) lost()
  })
}

/** The error Node reports for a stream that closed before its end. */
export function prematureClose(): Error {
  return objectAssign(new BuiltinError('Premature close'), { code: 'ERR_STREAM_PREMATURE_CLOSE' })
}

/**
 * A stream that has already failed, to stand for a source whose bytes are past: one that ended (they
 * went to whoever read it), failed or was destroyed. A wait for its events may never end.
 * It carries the source's own error when there is one. `undefined` for any other
 * source, one without these Node properties included.
 */
function failedInPlaceOf(source: NodeJS.ReadableStream): PassThrough | undefined {
  const { errored, destroyed, readableEnded } = source as Partial<Readable>
  if (!errored && !destroyed && !readableEnded) {
    return undefined
  }
  const replacement = new PassThrough()
  // No consumer may be attached yet (a validator can reject first); an unheard error would crash.
  replacement.once('error', () => undefined)
  replacement.destroy(errored ?? prematureClose())
  // Also hears a cleanup of the source that fails later.
  destroyStream(source)
  return replacement
}

/**
 * Destroys a stream when it can be destroyed. `NodeJS.ReadableStream` does not declare
 * `destroy()`, so a stream without it (a `Buffer`, for one) is left alone instead of throwing.
 *
 * The stream is destroyed without an error on purpose. The AWS SDK wraps a stream body in its own
 * Readable and forwards the source's `'error'` to it; once a request has failed nothing listens to
 * that wrapper, so an error given here would crash the process from a stream this library cannot
 * reach. A close carries no error to forward. Destroying can still emit `'error'` when the stream's
 * own cleanup fails, so its errors are heard first (see `hearErrors`); the caller is already being
 * rejected, or has already been answered.
 *
 * @param stream - The stream to release.
 */
export function destroyStream(stream: NodeJS.ReadableStream): void {
  // Untyped callers can pass an absent body; there is nothing to release then.
  const target = stream as Partial<Readable> | null | undefined
  if (!target) {
    return
  }
  hearErrors(target)
  const answered: unknown = target.destroy?.()
  // A host's own stream may answer with a promise. A Node stream answers with itself.
  if (answered !== target) {
    absorb(() => answered)
  }
}

/**
 * Destroys `source` when the consumer closes `replacement` before the source ended. A consumer
 * that gives up on the replacement (a size limit, a failed upload) must also release the original,
 * which would otherwise stay paused and open.
 */
function releaseSourceOnEarlyClose(
  source: NodeJS.ReadableStream,
  replacement: PassThrough,
  sourceEnded: () => boolean
): void {
  replacement.once('close', () => {
    if (!sourceEnded()) {
      destroyStream(source)
    }
  })
}

/**
 * What a tee does about a lost source: both sides end, and quietly, since an `'error'` on the upload
 * side would reach whatever wraps the request body.
 */
function endQuietly(closePeek: () => void, replacement: PassThrough): () => void {
  return () => {
    closePeek()
    replacement.destroy()
  }
}

/** Longest silence of a read, and what it rejects with. */
interface SilenceBound {
  ms: number
  error: Error
}

/** No bound: with `ms` at `0` no clock starts, so the error is never used. */
// Stryker disable next-line ObjectLiteral: with no `ms` no clock starts either.
const UNBOUNDED: SilenceBound = { ms: 0, error: new BuiltinError() }

interface Silence {
  heard: () => void
  stop: () => void
}

/**
 * The clock of a source read ahead of any request, restarted by `heard()`: after `idleMs` of silence it
 * calls `silent`. `0` starts none.
 */
function watchSilence(idleMs: number, silent: () => void): Silence {
  const timer = idleMs > 0 ? setTimeout(silent, idleMs) : undefined
  return {
    heard: () => {
      timer?.refresh()
    },
    stop: () => {
      clearTimeout(timer)
    }
  }
}

/** Gives up the head of a silent source: the read of it rejects `STORAGE_TIMEOUT`, and nothing is sent. */
function cutSilentPeek(peek: PassThrough, upload: PassThrough, idleMs: number): void {
  const details = { op: 'upload', phase: 'source-idle', idleMs }
  peek.destroy(new StorageException(STORAGE_ERROR_CODES.STORAGE_TIMEOUT, undefined, details))
  upload.destroy()
}

/**
 * The source's `'error'`: the peek side ends, so the head resolves with whatever arrived, and the
 * failure is surfaced on the upload side for the consumer to handle.
 */
function failBothSides(closePeek: () => void, upload: PassThrough): (error: Error) => void {
  return (error) => {
    closePeek()
    // No consumer may be attached yet (a validator can reject first); an unheard error would crash.
    upload.once('error', () => undefined)
    upload.destroy(error)
  }
}

/**
 * Tees a source stream: the peek side receives at most `maxBytes`, the upload
 * side receives the full stream.
 *
 * The upload consumer only attaches after the peek resolves, so once the peek
 * side is closed the source's flowing output would have nowhere to drain. To
 * keep memory bounded — rather than buffering the entire body — the source is
 * paused whenever the upload transform signals backpressure and resumed on its
 * `drain`; before the peek closes, buffering is inherently capped near
 * `maxBytes`.
 */
async function teeAndPeek(
  source: NodeJS.ReadableStream,
  maxBytes: number,
  idleMs: number
): Promise<{ head: Buffer; replacementBody: UploadBody }> {
  const peekPT = new PassThrough()
  const uploadPT = new PassThrough()
  let peeked = 0
  let isPeekClosed = false
  // Runs only while the head is awaited: the send that follows has clocks of its own.
  const silence = watchSilence(idleMs, () => {
    cutSilentPeek(peekPT, uploadPT, idleMs)
  })
  const closePeek = (): void => {
    // Reached more than once; ending an ended PassThrough does nothing.
    isPeekClosed = true
    silence.stop()
    peekPT.end()
  }
  source.on('data', (chunk: Buffer | string) => {
    const buf = typeof chunk === 'string' ? bufferFrom(chunk) : chunk
    silence.heard()
    if (peeked < maxBytes) {
      const slice = buf.subarray(0, maxBytes - peeked)
      peekPT.write(slice)
      peeked += slice.byteLength
      if (peeked >= maxBytes) {
        closePeek()
      }
    }
    const hasCapacity = uploadPT.write(buf)
    if (!hasCapacity && isPeekClosed) {
      source.pause()
      uploadPT.once('drain', () => source.resume())
    }
  })
  let sourceEnded = false
  source.on('end', () => {
    sourceEnded = true
    closePeek()
    uploadPT.end()
  })
  releaseSourceOnEarlyClose(source, uploadPT, () => sourceEnded)
  onSourceLost(source, () => sourceEnded, endQuietly(closePeek, uploadPT))
  source.on('error', failBothSides(closePeek, uploadPT))
  // A `'data'` listener does not restart a source its caller had paused.
  source.resume()
  const head = await verdictOf(collectStream(peekPT))
  return { head, replacementBody: uploadPT }
}

/**
 * Reads a stream chunk by chunk without `for await`, whose awaits read `constructor` and `then` of every promise
 * the iterator returns: each `next()` goes through {@link stepOf} instead, which follows it with the captured
 * `then` and leaves the root scan to the {@link verdictOf} every caller wraps the whole read in. The stream is
 * released when `take` stops the read, and not when the stream itself failed or ended.
 *
 * @param source - The stream to read.
 * @param take - Receives each chunk; answers `false` to stop reading.
 */
async function eachChunk(
  source: NodeJS.ReadableStream,
  take: (chunk: unknown) => boolean
): Promise<void> {
  // `stepOf` does not scan the root, so the source is opened, and asked for its first chunk, only on a clean one.
  assertCleanRoot()
  const iterator = (source as AsyncIterable<unknown>)[asyncIteratorSymbol]()
  let more = true
  while (more) {
    const step = await stepOf(iterator.next())
    more = step.done !== true && take(step.value)
    if (step.done !== true && !more) {
      await verdictOf(iterator.return?.())
    }
  }
}

/** Concatenates every chunk a (size-bounded) stream emits into one Buffer. */
async function collectStream(stream: PassThrough): Promise<Buffer> {
  const chunks: Buffer[] = []
  await verdictOf(
    eachChunk(stream, (chunk) => {
      chunks.push(chunk as Buffer)
      return true
    })
  )
  return settles(bufferConcat(chunks))
}

/**
 * Wraps a buffer-like value as a `Readable` for APIs that require a stream.
 *
 * @param buf - The buffer or byte array to wrap.
 * @returns A readable stream emitting the buffer's bytes.
 */
export function bufferToReadable(buf: Buffer | Uint8Array): Readable {
  return Readable.from(bufferIsBuffer(buf) ? buf : bufferFrom(buf))
}

/**
 * Reads `source` through `take`, and gives it up after `idle.ms` with no chunk: it is destroyed and the
 * read rejects with `idle.error`, without waiting for a `destroy()` that may never finish. `0` waits.
 */
function readUnlessSilent(
  source: NodeJS.ReadableStream,
  idle: SilenceBound,
  take: (chunk: unknown) => boolean
): Promise<undefined> {
  return new NativePromise<undefined>((resolve, reject) => {
    const silence = watchSilence(idle.ms, () => {
      reject(idle.error)
      destroyStream(source)
    })
    const read = eachChunk(source, (chunk) => {
      silence.heard()
      return take(chunk)
    })
    // The clock is stopped first, however the read ends.
    follow(read, silence.stop, silence.stop)
    follow(
      read,
      () => {
        resolve(undefined)
      },
      reject
    )
  })
}

/**
 * Reads a stream into one `Buffer`, counting bytes as they arrive and stopping at
 * the first chunk that takes the total past `maxBytes`, so an oversized or endless
 * stream is never held in memory.
 *
 * @param source - The stream to drain.
 * @param maxBytes - The most bytes accepted.
 * @param idle - Gives a source silent for `ms` up: it is destroyed and the read rejects with `error`.
 * @returns The whole body, or `undefined` when it is longer than `maxBytes` (the
 *   stream is destroyed in that case).
 */
export async function readStreamUpTo(
  source: NodeJS.ReadableStream,
  maxBytes: number,
  idle: SilenceBound = UNBOUNDED
): Promise<Buffer | undefined> {
  const chunks: Buffer[] = []
  let total = 0
  let within = true as boolean
  await verdictOf(
    readUnlessSilent(source, idle, (chunk) => {
      const buf = typeof chunk === 'string' ? bufferFrom(chunk) : (chunk as Buffer)
      total += buf.byteLength
      within = total <= maxBytes
      chunks.push(buf)
      return within
    })
  )
  return within ? settles(bufferConcat(chunks)) : undefined
}

/**
 * Reads a stream to its end into one `Buffer`.
 *
 * @param source - The stream to drain.
 * @returns Every byte the stream delivered.
 */
export async function readStream(source: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = []
  await verdictOf(
    eachChunk(source, (chunk) => {
      chunks.push(typeof chunk === 'string' ? bufferFrom(chunk) : (chunk as Buffer))
      return true
    })
  )
  return settles(bufferConcat(chunks))
}

/**
 * Brings a body that arrived untyped to one of the accepted shapes: a string becomes its UTF-8
 * bytes and an `ArrayBuffer` or other view becomes a `Buffer`, so the size that is checked and
 * the size that is sent are both a count of bytes. Accepted shapes pass through unchanged.
 *
 * @param body - The body as the caller passed it.
 * @returns The same body, or its `Buffer` form.
 * @throws StorageException `STORAGE_VALIDATION_FAILED` naming `body` for anything else (a `Blob`, an array).
 */
export function toUploadBody(body: unknown): UploadBody {
  if (typeof body === 'string') {
    return bufferFrom(body, 'utf8')
  }
  if (body instanceof BuiltinArrayBuffer) {
    return bufferFrom(body)
  }
  if (arrayBufferIsView(body) && !(body instanceof BuiltinUint8Array)) {
    return bufferFrom(body.buffer, body.byteOffset, body.byteLength)
  }
  const stream = body as
    | { pipe?: unknown; on?: unknown; once?: unknown; pause?: unknown; resume?: unknown }
    | null
    | undefined
  // The surface this library drives: `pipe`, the event methods, and `pause`/`resume` for backpressure. An
  // object without them is not a stream, and one that merely looks like it would be waited on until the timeout.
  const readable =
    typeof stream?.pipe === 'function' &&
    typeof stream.on === 'function' &&
    typeof stream.once === 'function' &&
    typeof stream.pause === 'function' &&
    typeof stream.resume === 'function'
  if (!(body instanceof BuiltinUint8Array) && !readable) {
    // A Blob, an array of chunks or any other object is not a body the SDK can send; refusing it here gives
    // the caller a validation error instead of a failure that blames the multipart upload.
    throw new StorageException(STORAGE_ERROR_CODES.STORAGE_VALIDATION_FAILED, undefined, {
      field: 'body',
      reason: 'body must be a Buffer, Uint8Array, ArrayBuffer, string or readable stream'
    })
  }
  return body as UploadBody
}
