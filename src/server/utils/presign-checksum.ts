/**
 * @fileoverview Keeps the SDK's checksum out of an upload URL. A URL is signed before the body exists, so
 * the SDK, when it computes request checksums, computes one for an empty body and signs it into the URL.
 * @layer server/utils
 * @see https://docs.aws.amazon.com/sdkref/latest/guide/feature-dataintegrity.html
 */
import { objectEntries, reflectDeleteProperty } from './prototype-guard'

const CHECKSUM_HEADER = /^x-amz-(?:checksum-|sdk-checksum-)/i

/** What the build step hands a middleware: the request about to be signed. */
interface BuiltArgs {
  readonly request: { headers: Record<string, string> }
}

type Next = (args: BuiltArgs) => Promise<unknown>

/** The part of an SDK command this module uses. */
interface Presignable {
  readonly middlewareStack: {
    add(
      middleware: (next: Next) => Next,
      options: { step: 'build'; priority: 'low'; name: string }
    ): void
  }
}

/** Removes the checksum headers of the request, then signs on. */
function dropChecksum(next: Next): Next {
  return (args) => {
    const { headers } = args.request
    for (const [name] of objectEntries(headers)) {
      if (CHECKSUM_HEADER.test(name)) reflectDeleteProperty(headers, name)
    }
    return next(args)
  }
}

/**
 * Makes a command promise nothing about a body it has not seen. Apply it to a command that will be
 * presigned, never to one that will be sent.
 *
 * @param command - A new command.
 * @returns The same command.
 */
export function withoutPresignChecksum<T>(command: T): T {
  ;(command as unknown as Presignable).middlewareStack.add(dropChecksum, {
    step: 'build',
    priority: 'low',
    name: 'bymaxStorageDropPresignChecksum'
  })
  return command
}
