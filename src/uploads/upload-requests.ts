/**
 * @fileoverview The provider requests of an upload session on one object, each on the deadline of its
 * call: a failure is told apart from an abort and the deadline, and mapped to a library code.
 * @layer uploads
 */
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  DeleteObjectTaggingCommand,
  HeadObjectCommand,
  type S3Client
} from '@aws-sdk/client-s3'
import { STORAGE_ERROR_CODES } from '../shared/constants/error-codes.constants'
import type { ResolvedBymaxStorageOptions } from '../server/config/resolved-options'
import { mapAwsError } from '../server/errors/aws-error-mapper'
import { StorageException } from '../server/errors/storage-exception'
import { sendOptions } from '../server/utils/abort-support'
import { readField } from '../server/utils/read-once'
import { verdictOf } from '../server/utils/settle-or-cut'
import type { CallDeadline } from './call-deadline'
import type { GivenPart } from './upload-inputs'
import { mismatch, toStoredObject, type StoredObject } from './upload-object'
import { createMultipartCommand } from './upload-presign'

/** What the provider answers about parts it will not put together. */
const REFUSED_PARTS = ['InvalidPart', 'InvalidPartOrder', 'EntityTooSmall']

/** The bounds of the provider requests of one call. */
export interface Call {
  readonly bucket: string
  readonly details: Record<string, unknown>
  readonly deadline: CallDeadline
}

/** One object of a scope: the caller's key and the provider's. */
export interface ScopedObject {
  readonly prefix: string
  readonly key: string
  readonly finalKey: string
}

/** A request on one object, once checked. */
export type Checked = ScopedObject & Call

/** Whether the provider answered that there is no such unfinished upload. */
function isUnknownUpload(error: unknown, mapped: StorageException): boolean {
  const answered = error as { name?: unknown; Code?: unknown } | null | undefined
  return (
    answered?.name === 'NoSuchUpload' ||
    answered?.Code === 'NoSuchUpload' ||
    mapped.code === STORAGE_ERROR_CODES.STORAGE_OBJECT_NOT_FOUND
  )
}

/**
 * The error of a failed request on an unfinished upload: a missing upload is its own code.
 *
 * @param error - What the request threw.
 * @param details - The details of the call.
 * @returns The library's error.
 */
export function uploadFailure(error: unknown, details: Record<string, unknown>): StorageException {
  const mapped = mapAwsError(error, details)
  return isUnknownUpload(error, mapped)
    ? new StorageException(STORAGE_ERROR_CODES.STORAGE_UPLOAD_NOT_FOUND, undefined, details)
    : mapped
}

/** The error of a failed `CompleteMultipartUpload`: refused parts leave the upload open. */
function completeFailure(error: unknown, checked: Checked): StorageException {
  const name = (error as { name?: unknown } | null | undefined)?.name
  return typeof name === 'string' && REFUSED_PARTS.includes(name)
    ? mismatch(checked.key, 'parts')
    : uploadFailure(error, checked.details)
}

/**
 * Sends one request, its failure told apart from an abort and the deadline.
 *
 * @param send - Starts the request.
 * @param call - The bounds of the call.
 * @param failed - The error for a failure of the request itself.
 * @returns What the request answered.
 * @throws StorageException for the abort, the deadline or the failure.
 */
export async function ask(
  send: () => Promise<unknown>,
  call: Call,
  failed: (error: unknown) => StorageException = (error) => mapAwsError(error, call.details)
): Promise<unknown> {
  try {
    return await verdictOf(send())
  } catch (error) {
    throw call.deadline.failure(() => failed(error))
  }
}

/**
 * Opens a multipart upload.
 *
 * @param client - The module's client.
 * @param core - The module's options.
 * @param file - The object and its content type.
 * @returns The upload id.
 * @throws StorageException `STORAGE_PROVIDER_ERROR` for an answer with no upload id.
 */
export async function openUpload(
  client: S3Client,
  core: ResolvedBymaxStorageOptions,
  file: Checked & { contentType: string }
): Promise<string> {
  const target = { bucket: file.bucket, key: file.finalKey }
  const command = createMultipartCommand(core, target, file.contentType)
  const answer = await verdictOf(
    ask(() => client.send(command, sendOptions(file.deadline.signal)), file)
  )
  const uploadId = readField(answer as object, 'UploadId')
  if (typeof uploadId !== 'string' || uploadId === '') {
    throw new StorageException(STORAGE_ERROR_CODES.STORAGE_PROVIDER_ERROR, undefined, file.details)
  }
  return uploadId
}

/**
 * Puts the parts of a multipart upload together.
 *
 * @param client - The module's client.
 * @param upload - The object of the upload.
 * @param uploadId - The upload.
 * @param parts - Every part, in order.
 * @throws StorageException `STORAGE_UPLOAD_MISMATCH` for parts the provider will not put together.
 */
export async function assemble(
  client: S3Client,
  upload: Checked,
  uploadId: string,
  parts: readonly GivenPart[]
): Promise<void> {
  const command = new CompleteMultipartUploadCommand({
    Bucket: upload.bucket,
    Key: upload.finalKey,
    UploadId: uploadId,
    MultipartUpload: {
      Parts: parts.map((part) => ({ PartNumber: part.partNumber, ETag: part.etag }))
    }
  })
  await verdictOf(
    ask(
      () => client.send(command, sendOptions(upload.deadline.signal)),
      upload,
      (error) => completeFailure(error, upload)
    )
  )
}

/**
 * Ends an unfinished multipart upload. One that does not exist succeeds.
 *
 * @param client - The module's client.
 * @param upload - The object of the upload.
 * @param uploadId - The upload.
 */
export async function drop(client: S3Client, upload: Checked, uploadId: string): Promise<void> {
  const command = new AbortMultipartUploadCommand({
    Bucket: upload.bucket,
    Key: upload.finalKey,
    UploadId: uploadId
  })
  try {
    await verdictOf(
      ask(
        () => client.send(command, sendOptions(upload.deadline.signal)),
        upload,
        (error) => uploadFailure(error, upload.details)
      )
    )
  } catch (error) {
    const gone = STORAGE_ERROR_CODES.STORAGE_UPLOAD_NOT_FOUND
    if (!(error instanceof StorageException) || error.code !== gone) throw error
  }
}

/**
 * Looks up what the provider holds under the key.
 *
 * @param client - The module's client.
 * @param object - The object.
 * @returns The object, or `undefined` when there is none.
 * @throws StorageException for the abort, the deadline or a provider error.
 */
export async function lookUp(client: S3Client, object: Checked): Promise<StoredObject | undefined> {
  const command = new HeadObjectCommand({ Bucket: object.bucket, Key: object.finalKey })
  let answer: unknown
  try {
    answer = await verdictOf(
      ask(() => client.send(command, sendOptions(object.deadline.signal)), object)
    )
  } catch (error) {
    const gone = STORAGE_ERROR_CODES.STORAGE_OBJECT_NOT_FOUND
    if (error instanceof StorageException && error.code === gone) return undefined
    throw error
  }
  return toStoredObject(answer, object.details)
}

/**
 * Removes the tags of a confirmed object, which ends its eligibility for the cleanup of unconfirmed
 * uploads. An object with no tags answers the same.
 *
 * @param client - The module's client.
 * @param object - The confirmed object.
 * @throws StorageException for the abort, the deadline or the failure; the object keeps its tag, so
 * it can still expire and the call can be repeated.
 */
export async function clearPendingTag(client: S3Client, object: Checked): Promise<void> {
  const command = new DeleteObjectTaggingCommand({ Bucket: object.bucket, Key: object.finalKey })
  await verdictOf(ask(() => client.send(command, sendOptions(object.deadline.signal)), object))
}
