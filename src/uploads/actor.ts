/**
 * @fileoverview Reads the actor of an audited action into a record of its own, so that what the audit
 * sink hears is what was checked.
 * @layer uploads
 */
import { STORAGE_ERROR_CODES } from '../shared/constants/error-codes.constants'
import { StorageException } from '../server/errors/storage-exception'
import { objectFreeze } from '../server/utils/prototype-guard'
import { readField } from '../server/utils/read-once'
import type { UploadActor } from './interfaces/upload-write.interface'

/** 1 to 200 characters, none of them a control, format, surrogate, private or separator-line one. */
const PRINTABLE = /^[^\p{C}\p{Zl}\p{Zp}]{1,200}$/u

function invalidActor(cause?: unknown): StorageException {
  return new StorageException(
    STORAGE_ERROR_CODES.STORAGE_ACTOR_INVALID,
    undefined,
    { field: 'actor' },
    undefined,
    cause
  )
}

function fieldsOf(actor: object): [unknown, unknown, unknown] {
  try {
    return [readField(actor, 'id'), readField(actor, 'plane'), readField(actor, 'tenantId')]
  } catch (error) {
    throw invalidActor(error)
  }
}

function printable(value: unknown): value is string {
  return typeof value === 'string' && PRINTABLE.test(value)
}

/**
 * Reads and checks an actor, once.
 *
 * @param actor - The caller's actor, whatever it is.
 * @returns A frozen copy holding `id`, and `plane` and `tenantId` when given.
 * @throws StorageException `STORAGE_ACTOR_INVALID`.
 */
export function readActor(actor: unknown): UploadActor {
  if (typeof actor !== 'object' || actor === null) throw invalidActor()
  const [id, plane, tenantId] = fieldsOf(actor)
  if (!printable(id)) throw invalidActor()
  if (plane !== undefined && !printable(plane)) throw invalidActor()
  if (tenantId !== undefined && !printable(tenantId)) throw invalidActor()
  return objectFreeze({
    id,
    ...(plane !== undefined && { plane }),
    ...(tenantId !== undefined && { tenantId })
  })
}
