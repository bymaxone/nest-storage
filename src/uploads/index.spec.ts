/**
 * @fileoverview What the `uploads` subpath exports at runtime, and nothing more.
 * @layer uploads
 */
import * as barrel from './index'
import { UploadSessionService } from './upload-session.service'
import {
  BYMAX_STORAGE_UPLOADS_AUDIT_SINK,
  BYMAX_STORAGE_UPLOADS_OPTIONS
} from './uploads.constants'
import { abandonedUploadRule, abandonedUploadRuleInput } from './abandoned-cleanup'
import { BymaxStorageUploadsModule } from './uploads.module'

describe('the uploads barrel', () => {
  it('exports the module, the service, the two tokens and the rule builders', () => {
    expect({ ...barrel }).toEqual({
      BymaxStorageUploadsModule,
      UploadSessionService,
      BYMAX_STORAGE_UPLOADS_OPTIONS,
      BYMAX_STORAGE_UPLOADS_AUDIT_SINK,
      abandonedUploadRule,
      abandonedUploadRuleInput
    })
  })
})
