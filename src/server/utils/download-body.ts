/**
 * @fileoverview The idle guard for a download body: a body that stops delivering bytes fails the
 * caller's read with `STORAGE_TIMEOUT` and releases the connection, while one the caller is merely
 * slow to read is left alone.
 * @layer server/utils
 */
import { Readable } from 'node:stream'
import { ReadableStream } from 'node:stream/web'
import type { GetObjectCommandOutput } from '@aws-sdk/client-s3'
import { mapAwsError } from '../errors/aws-error-mapper'
import { StorageException } from '../errors/storage-exception'
import { STORAGE_ERROR_CODES } from '../../shared/constants/error-codes.constants'
import { requestAborted } from './abort-support'
import { SourceIdleError, withIdleTimeout } from './idle-timeout'
import { hearErrors } from './stream-utils'

/**
 * Brings the body the SDK answered with to the Node stream a download hands its caller. The SDK's
 * Node handler answers with an `IncomingMessage`, a Node `Readable`, which is returned as it is; a
 * web `ReadableStream` (the fetch handler's answer) becomes a Node `Readable` over it, which cancels
 * it when destroyed. Any other body (a `Blob`) is refused.
 *
 * @param body - The `Body` of the SDK's answer.
 * @param context - Non-sensitive details to carry on the error (key, bucket).
 * @returns The body as a Node stream.
 * @throws StorageException `STORAGE_PROVIDER_ERROR` for a body that is neither a Node `Readable` nor a web `ReadableStream`.
 */
export function nodeBodyOf(
  body: NonNullable<GetObjectCommandOutput['Body']>,
  context: Record<string, unknown>
): NodeJS.ReadableStream {
  if (body instanceof Readable) {
    return body
  }
  if (body instanceof ReadableStream) {
    // The adapter takes the web stream's error as soon as it is made, before the caller reads; heard, it stays on
    // the adapter and fails the first read instead of being raised on the process.
    const adapter = Readable.fromWeb(body)
    hearErrors(adapter)
    return adapter
  }
  throw new StorageException(STORAGE_ERROR_CODES.STORAGE_PROVIDER_ERROR, undefined, {
    ...context,
    reason: 'GetObject returned a body that is not a stream'
  })
}

/**
 * Wraps a download body so silence of `idleMs` while a read is pending fails it with
 * `STORAGE_TIMEOUT` (`details.phase: 'body-idle'`). The clock never runs while the caller is not
 * reading, so backpressure from a slow consumer is not a stall.
 *
 * @param body - The body the SDK returned.
 * @param idleMs - Longest silence allowed; `0` returns `body` unchanged.
 * @param context - Non-sensitive details to carry on the error (key, bucket).
 * @param signal - The caller's `abortSignal`: a body that ends because it aborted ends as the typed abort error.
 * @returns The guarded stream, or `body` unchanged when the guard is off.
 */
export function guardDownloadBody(
  body: NodeJS.ReadableStream,
  idleMs: number,
  context: Record<string, unknown>,
  signal?: AbortSignal
): NodeJS.ReadableStream {
  if (idleMs === 0) {
    return body
  }
  return withIdleTimeout(body, idleMs, (error) => {
    if (error instanceof SourceIdleError) {
      return new StorageException(STORAGE_ERROR_CODES.STORAGE_TIMEOUT, undefined, {
        ...context,
        phase: 'body-idle',
        idleMs: error.idleMs
      })
    }
    // The SDK ends a body it is reading with an AbortError when the caller's signal aborts; any
    // other failure of the body (a reset connection) is mapped as one of the request itself.
    return signal?.aborted ? requestAborted(signal, context) : mapAwsError(error, context)
  })
}

/**
 * The failure a caller gets when reading a download body fails: the typed abort when its signal
 * aborted, a `StorageException` as it is, and anything else (the SDK's own error, when the idle guard
 * is off) mapped as a failure of the provider.
 *
 * @param err - What reading the body threw.
 * @param signal - The caller's `abortSignal`.
 * @param context - Non-sensitive details to carry on the error (key, bucket, op).
 * @returns The error to throw.
 */
export function mapBodyReadFailure(
  err: unknown,
  signal: AbortSignal | undefined,
  context: Record<string, unknown>
): unknown {
  if (err instanceof StorageException) {
    return err
  }
  // The signal is read first: mapping logs the failure, and a request the caller cancelled is not one.
  return signal?.aborted ? requestAborted(signal, context) : mapAwsError(err, context)
}
