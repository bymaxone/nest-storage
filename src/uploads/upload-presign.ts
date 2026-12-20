/**
 * @fileoverview Signs the URLs a client uploads through. Each URL pins the number of bytes it takes,
 * and a single upload its content type, access rule and encryption as well. A single upload also
 * carries `If-None-Match: *`, so that a provider that honours it writes the key once.
 * @layer uploads
 */
import {
  CreateMultipartUploadCommand,
  PutObjectCommand,
  UploadPartCommand,
  type S3Client
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import type { ResolvedBymaxStorageOptions } from '../server/config/resolved-options'
import { buildACL, buildSSE } from '../server/utils/header-utils'
import { withoutPartChecksum, withoutPutChecksum } from '../server/utils/presign-checksum'
import { BuiltinSet, objectEntries, toText } from '../server/utils/prototype-guard'
import { allOf, verdictOf } from '../server/utils/settle-or-cut'
import type { SignedPart } from './interfaces/upload-write.interface'
import { partSizeOf } from './upload-inputs'
import { PENDING_TAG } from './uploads.constants'

/** The object being written. */
export interface UploadTarget {
  readonly bucket: string
  /** The key as the provider holds it. */
  readonly key: string
}

/** Signing of the parts of one multipart upload. */
export interface PartSigning extends UploadTarget {
  readonly uploadId: string
  readonly sizeBytes: number
  readonly partSizeBytes: number
  readonly ttlSeconds: number
}

/** The `x-amz-*` headers the module's options ask of every new object. */
function objectHeaders(
  core: ResolvedBymaxStorageOptions,
  pending: boolean
): Record<string, string> {
  const acl = buildACL(undefined, core.defaultPublicRead)
  const { ServerSideEncryption, SSEKMSKeyId } = buildSSE(undefined, undefined, core)
  return {
    ...(acl !== undefined && { 'x-amz-acl': acl }),
    ...(ServerSideEncryption !== undefined && {
      'x-amz-server-side-encryption': ServerSideEncryption
    }),
    ...(SSEKMSKeyId !== undefined && {
      'x-amz-server-side-encryption-aws-kms-key-id': SSEKMSKeyId
    }),
    ...(pending && { 'x-amz-tagging': PENDING_TAG })
  }
}

/** The same settings as command input. */
function objectInput(
  core: ResolvedBymaxStorageOptions,
  target: UploadTarget,
  contentType: string
): { Bucket: string; Key: string; ContentType: string } {
  return {
    Bucket: target.bucket,
    Key: target.key,
    ContentType: contentType,
    ...(core.defaultPublicRead && { ACL: 'public-read' as const }),
    ...buildSSE(undefined, undefined, core)
  }
}

/**
 * Signs the upload of a whole file in one request.
 *
 * @param pending - Whether the object is tagged as unconfirmed; the tag is signed with the URL, so the
 * client must send it and cannot send another.
 * @returns The URL and the headers the client sends with it, each of them signed.
 */
export async function presignPut(
  client: S3Client,
  core: ResolvedBymaxStorageOptions,
  target: UploadTarget,
  file: { contentType: string; sizeBytes: number },
  ttlSeconds: number,
  pending = false
): Promise<{ url: string; requiredHeaders: Record<string, string> }> {
  const extra = objectHeaders(core, pending)
  const kept: string[] = []
  for (const [name] of objectEntries(extra)) kept[kept.length] = name
  const command = withoutPutChecksum(
    new PutObjectCommand({
      ...objectInput(core, target, file.contentType),
      ContentLength: file.sizeBytes,
      IfNoneMatch: '*',
      ...(pending && { Tagging: PENDING_TAG })
    })
  )
  const url = await verdictOf(
    getSignedUrl(client, command, {
      expiresIn: ttlSeconds,
      signableHeaders: new BuiltinSet(['content-type', 'content-length', 'if-none-match', ...kept]),
      unhoistableHeaders: new BuiltinSet(kept)
    })
  )
  const requiredHeaders = {
    'Content-Type': file.contentType,
    'Content-Length': toText(file.sizeBytes),
    'If-None-Match': '*',
    ...extra
  }
  return { url, requiredHeaders }
}

/** The command that opens a multipart upload for this target. */
export function createMultipartCommand(
  core: ResolvedBymaxStorageOptions,
  target: UploadTarget,
  contentType: string
): CreateMultipartUploadCommand {
  return new CreateMultipartUploadCommand(objectInput(core, target, contentType))
}

async function presignPart(
  client: S3Client,
  signing: PartSigning,
  partNumber: number
): Promise<SignedPart> {
  const sizeBytes = partSizeOf(partNumber, signing.sizeBytes, signing.partSizeBytes)
  const command = withoutPartChecksum(
    new UploadPartCommand({
      Bucket: signing.bucket,
      Key: signing.key,
      UploadId: signing.uploadId,
      PartNumber: partNumber,
      ContentLength: sizeBytes
    })
  )
  const url = await verdictOf(
    getSignedUrl(client, command, {
      expiresIn: signing.ttlSeconds,
      signableHeaders: new BuiltinSet(['content-length'])
    })
  )
  return { partNumber, url, sizeBytes }
}

/**
 * Signs one URL per part number, in the order given.
 *
 * @param partNumbers - Numbers already checked against the file's size.
 */
export async function presignParts(
  client: S3Client,
  signing: PartSigning,
  partNumbers: readonly number[]
): Promise<SignedPart[]> {
  const work: Promise<SignedPart>[] = []
  for (const partNumber of partNumbers) {
    work[work.length] = presignPart(client, signing, partNumber)
  }
  return await verdictOf(allOf(work))
}
