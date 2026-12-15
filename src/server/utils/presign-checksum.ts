/**
 * @fileoverview Keeps the SDK's checksum out of an upload URL. A URL is signed before the body exists, so
 * the SDK, when it computes request checksums, computes one for an empty body and signs it into the URL.
 * @layer server/utils
 * @see https://docs.aws.amazon.com/sdkref/latest/guide/feature-dataintegrity.html
 */
import type { PutObjectCommand, UploadPartCommand } from '@aws-sdk/client-s3'
import { objectEntries, reflectDeleteProperty } from './prototype-guard'

const CHECKSUM_HEADER = /^x-amz-(?:checksum-|sdk-checksum-)/i

/** The request the build step hands a middleware, once it is known to carry headers. */
interface WithHeaders {
  readonly headers: Record<string, string>
}

function hasHeaders(request: unknown): request is WithHeaders {
  return (
    typeof request === 'object' &&
    request !== null &&
    'headers' in request &&
    typeof request.headers === 'object' &&
    request.headers !== null
  )
}

/**
 * A build middleware that removes the checksum headers of the request, then signs on.
 *
 * @param next - The step that signs.
 * @returns The step that drops the headers first.
 */
export function dropChecksum<A extends { request?: unknown }, R>(
  next: (args: A) => Promise<R>
): (args: A) => Promise<R> {
  return (args) => {
    const { request } = args
    if (hasHeaders(request)) {
      for (const [name] of objectEntries(request.headers)) {
        if (CHECKSUM_HEADER.test(name)) reflectDeleteProperty(request.headers, name)
      }
    }
    return next(args)
  }
}

const OPTIONS = { step: 'build', priority: 'low', name: 'bymaxStorageDropPresignChecksum' } as const

/**
 * Makes an upload command promise nothing about a body it has not seen. Apply it to a command that
 * will be presigned, never to one that will be sent.
 *
 * @param command - A new `PutObjectCommand`.
 * @returns The same command.
 */
export function withoutPutChecksum(command: PutObjectCommand): PutObjectCommand {
  command.middlewareStack.add(dropChecksum, OPTIONS)
  return command
}

/**
 * Makes a part command promise nothing about a body it has not seen. Apply it to a command that will
 * be presigned, never to one that will be sent.
 *
 * @param command - A new `UploadPartCommand`.
 * @returns The same command.
 */
export function withoutPartChecksum(command: UploadPartCommand): UploadPartCommand {
  command.middlewareStack.add(dropChecksum, OPTIONS)
  return command
}
