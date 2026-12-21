/**
 * @fileoverview Inventory of the public API: every per-call option that takes a caller string
 * must be classified as either bound for an HTTP header (or a signed query value) or not, and
 * every header-bound one must refuse a line break, a control character and a non-ASCII character
 * before any request is made, whether or not a MIME whitelist is set. A new string option fails
 * the first test until it is classified, so it cannot reach a header unchecked.
 * @layer server
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Test, type TestingModule } from '@nestjs/testing'
import { S3Client } from '@aws-sdk/client-s3'
import ts from 'typescript'
import { BymaxStorageModule } from './bymax-storage.module'
import { providerRecipes } from './config/provider-recipes'
import { SignedUrlService } from './services/signed-url.service'
import { StorageService } from './services/storage.service'

const INTERFACES = join(__dirname, 'interfaces')

/** Caller strings that become a header value, a header name or a signed query value. */
type Call = (bad: string) => Promise<unknown>

interface Bound {
  readonly call: Call
  /** Whether the whitelist is consulted first, so a refused type is reported as STORAGE_MIME_NOT_ALLOWED. */
  readonly whitelisted?: boolean
}

let storage: StorageService
let signed: SignedUrlService
let moduleRef: TestingModule | undefined

const body = (): Buffer => Buffer.from('x')

/** The header-bound option of every public method, by `Interface.property`. */
const HEADER_BOUND: Record<string, Bound> = {
  'UploadOptions.contentType': {
    call: (bad) => storage.upload({ key: 'k', body: body(), contentType: bad })
  },
  'UploadOptions.cacheControl': {
    call: (bad) =>
      storage.upload({ key: 'k', body: body(), contentType: 'text/plain', cacheControl: bad })
  },
  'UploadOptions.contentDisposition': {
    call: (bad) =>
      storage.upload({
        key: 'k',
        body: body(),
        contentType: 'text/plain',
        contentDisposition: bad
      })
  },
  'UploadOptions.kmsKeyId': {
    call: (bad) =>
      storage.upload({
        key: 'k',
        body: body(),
        contentType: 'text/plain',
        serverSideEncryption: 'aws:kms',
        kmsKeyId: bad
      })
  },
  'UploadOptions.metadata': {
    call: (bad) =>
      storage.upload({
        key: 'k',
        body: body(),
        contentType: 'text/plain',
        metadata: { owner: bad }
      })
  },
  'CopyOptions.cacheControl': {
    call: (bad) => storage.copy({ sourceKey: 'a', destinationKey: 'b', cacheControl: bad })
  },
  'DownloadOptions.range': { call: (bad) => storage.download({ key: 'k', range: bad }) },
  'DownloadOptions.ifNoneMatch': {
    call: (bad) => storage.download({ key: 'k', ifNoneMatch: bad })
  },
  'DownloadOptions.ifMatch': { call: (bad) => storage.download({ key: 'k', ifMatch: bad }) },
  'SignedGetUrlOptions.responseContentDisposition': {
    call: (bad) => signed.getDownloadUrl({ key: 'k', responseContentDisposition: bad })
  },
  'SignedGetUrlOptions.responseContentType': {
    call: (bad) => signed.getDownloadUrl({ key: 'k', responseContentType: bad })
  },
  'SignedPutUrlOptions.contentType': {
    call: (bad) => signed.getUploadUrl({ key: 'k', contentType: bad })
  },
  'SignedPutUrlOptions.metadata': {
    call: (bad) =>
      signed.getUploadUrl({ key: 'k', contentType: 'text/plain', metadata: { owner: bad } })
  },
  'MultipartUploadUrlsOptions.contentType': {
    call: (bad) => signed.getMultipartUploadUrls({ key: 'k', contentType: bad, parts: 2 })
  }
}

/** Every other string-typed option, with the reason it never reaches a header. */
const NOT_HEADER: Record<string, string> = {
  'UploadOptions.key': 'object key, normalised by KeyResolverService',
  'UploadOptions.bucket': 'bucket name, resolved into the request path or host by the SDK',
  'UploadOptions.idempotencyKey': 'local cache key, never sent',
  'CopyOptions.sourceKey': 'object key, normalised by KeyResolverService',
  'CopyOptions.destinationKey': 'object key, normalised by KeyResolverService',
  'CopyOptions.sourceBucket': 'bucket name, percent-encoded into CopySource',
  'CopyOptions.destinationBucket': 'bucket name, resolved into the request path or host by the SDK',
  'DeleteManyOptions.bucket': 'bucket name, resolved into the request path or host by the SDK',
  'DownloadOptions.key': 'object key, normalised by KeyResolverService',
  'DownloadOptions.bucket': 'bucket name, resolved into the request path or host by the SDK',
  'ListOptions.prefix': 'query parameter, encoded by the SDK',
  'ListOptions.bucket': 'bucket name, resolved into the request path or host by the SDK',
  'ListOptions.continuationToken': 'query parameter, encoded by the SDK',
  'ListOptions.delimiter': 'query parameter, encoded by the SDK',
  'SignedGetUrlOptions.key': 'object key, normalised by KeyResolverService',
  'SignedGetUrlOptions.bucket': 'bucket name, resolved into the request path or host by the SDK',
  'SignedPutUrlOptions.key': 'object key, normalised by KeyResolverService',
  'SignedPutUrlOptions.bucket': 'bucket name, resolved into the request path or host by the SDK',
  'MultipartUploadUrlsOptions.key': 'object key, normalised by KeyResolverService',
  'MultipartUploadUrlsOptions.bucket':
    'bucket name, resolved into the request path or host by the SDK',
  'LifecycleBucketOptions.bucket': 'bucket name, resolved into the request path or host by the SDK',
  'ExpirationRuleInput.id': 'lifecycle rule id, sent in an XML body',
  'ExpirationRuleInput.prefix': 'lifecycle rule prefix, sent in an XML body',
  'LifecycleTagInput.key': 'lifecycle tag key, sent in an XML body',
  'LifecycleTagInput.value': 'lifecycle tag value, sent in an XML body',
  'AbortMultipartRuleInput.id': 'lifecycle rule id, sent in an XML body',
  'AbortMultipartRuleInput.prefix': 'lifecycle rule prefix, sent in an XML body'
}

/** Per-call input interfaces: names ending in `Options` or `Input`, one `Interface.property` per string. */
function stringOptions(): string[] {
  const found: string[] = []
  for (const file of readdirSync(INTERFACES).filter((name) =>
    name.endsWith('-options.interface.ts')
  )) {
    if (file === 'storage-module-options.interface.ts') {
      continue
    }
    const source = ts.createSourceFile(
      file,
      readFileSync(join(INTERFACES, file), 'utf8'),
      ts.ScriptTarget.Latest,
      true
    )
    source.forEachChild((node) => {
      if (!ts.isInterfaceDeclaration(node) || !/(Options|Input)$/.test(node.name.text)) {
        return
      }
      for (const member of node.members) {
        if (ts.isPropertySignature(member) && member.type?.getText(source).includes('string')) {
          found.push(`${node.name.text}.${member.name.getText(source)}`)
        }
      }
    })
  }
  return found.sort()
}

/** Characters a header value cannot carry, each with the reason it matters. */
const BAD = [
  ['CRLF injection', 'x\r\nX-Injected: 1'],
  ['LF', 'x\ny'],
  ['NUL', 'x\u0000y'],
  ['DEL', 'x\u007Fy'],
  ['non-ASCII', 'café']
] as const

describe('public API: caller strings bound for a header', () => {
  let send: jest.SpyInstance

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        BymaxStorageModule.forRoot(
          providerRecipes.minio({
            endpoint: 'http://127.0.0.1:9',
            bucket: 'b',
            accessKeyId: 'AK',
            secretAccessKey: 'SK'
          })
        )
      ]
    }).compile()
    await moduleRef.init()
    storage = moduleRef.get(StorageService)
    signed = moduleRef.get(SignedUrlService)
  })

  afterAll(async () => {
    await moduleRef?.close()
  })

  beforeEach(() => {
    send = jest.spyOn(S3Client.prototype, 'send')
  })

  it('classifies every string option of every per-call interface, and nothing that no longer exists', () => {
    // A new option has to be added to one table, which is the moment to decide whether it is a header.
    const classified = [...Object.keys(HEADER_BOUND), ...Object.keys(NOT_HEADER)].sort()

    expect(stringOptions()).toStrictEqual(classified)
  })

  it('lists no option as both header-bound and not', () => {
    const both = Object.keys(HEADER_BOUND).filter((name) => name in NOT_HEADER)

    expect(both).toStrictEqual([])
  })

  describe.each(Object.entries(HEADER_BOUND))('%s', (_name, { call }) => {
    it.each(BAD)(
      'refuses %s with STORAGE_VALIDATION_FAILED before any request',
      async (_label, bad) => {
        const error: unknown = await call(bad).catch((err: unknown) => err)

        expect(error).toMatchObject({ code: 'STORAGE_VALIDATION_FAILED' })
        const details = (
          error as { getResponse: () => { error: { details: Record<string, unknown> } } }
        ).getResponse().error.details
        expect(typeof details.field).toBe('string')
        expect(typeof details.reason).toBe('string')
        expect(JSON.stringify(details)).not.toContain(bad)
        expect(send).not.toHaveBeenCalled()
      }
    )
  })
})

/** Option interfaces whose header-bound properties are listed in HEADER_BOUND. */
const HEADER_BOUND_INTERFACES = new Set([
  ...Object.keys(HEADER_BOUND).map((name) => name.slice(0, name.indexOf('.'))),
  // Extends DownloadOptions, so `range`, `ifNoneMatch` and `ifMatch` reach the same headers.
  'DownloadBufferOptions'
])

/** Calls that run the whitelist or a header-value check. */
const GUARDS = [
  'assertHeaderValues',
  'assertMetadata',
  'assertMimeAllowed',
  'checkHeaders',
  'validate'
]

/** Methods that check header-bound options themselves: no `return` may come before the first guard. */
const GUARDED = [
  'StorageService.uploadOwningBody',
  'StorageService.download',
  'StorageService.copy',
  'SignedUrlService.getDownloadUrl',
  'SignedUrlService.getUploadUrl',
  'SignedUrlService.getMultipartUploadUrls'
]

/** Methods that only hand their options to a guarded method. */
const DELEGATING: Record<string, string> = {
  'StorageService.upload': 'uploadOwningBody',
  'StorageService.downloadBuffer': 'download'
}

/** A `return` allowed before the guard, with the reason it cannot skip a header-bound value. */
const EARLY_RETURNS: Record<string, string> = {}

const SERVICES = join(__dirname, 'services')

/** Every method of `className` in `file`, by name. */
function methodsOf(file: string, className: string): Map<string, ts.MethodDeclaration> {
  const source = ts.createSourceFile(
    file,
    readFileSync(join(SERVICES, file), 'utf8'),
    ts.ScriptTarget.Latest,
    true
  )
  const found = new Map<string, ts.MethodDeclaration>()
  source.forEachChild((node) => {
    if (ts.isClassDeclaration(node) && node.name?.text === className) {
      for (const member of node.members) {
        if (ts.isMethodDeclaration(member)) {
          found.set(member.name.getText(source), member)
        }
      }
    }
  })
  return found
}

/** Return statements of `method` itself, not of the functions declared inside it. */
function ownReturns(method: ts.MethodDeclaration): ts.ReturnStatement[] {
  const found: ts.ReturnStatement[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node)) {
      return
    }
    if (ts.isReturnStatement(node)) {
      found.push(node)
    }
    node.forEachChild(visit)
  }
  method.body?.forEachChild(visit)
  return found
}

/** Source position of the first call to a guard inside `method`, or `undefined` when there is none. */
function firstGuard(method: ts.MethodDeclaration): number | undefined {
  let first: number | undefined
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText().split('.').pop() ?? ''
      if (GUARDS.includes(callee) && (first === undefined || node.getStart() < first)) {
        first = node.getStart()
      }
    }
    node.forEachChild(visit)
  }
  method.body?.forEachChild(visit)
  return first
}

describe('public API: no early return skips the header check', () => {
  const classes = {
    StorageService: methodsOf('storage.service.ts', 'StorageService'),
    SignedUrlService: methodsOf('signed-url.service.ts', 'SignedUrlService')
  }
  const lookup = (id: string): ts.MethodDeclaration | undefined => {
    const [className, name] = id.split('.') as [keyof typeof classes, string]
    return classes[className].get(name)
  }

  it('classifies every public method that takes a header-bound options interface', () => {
    // A new method taking one of these options has to be guarded here, or listed as delegating to one that is.
    const takers: string[] = []
    for (const [className, methods] of Object.entries(classes)) {
      for (const [name, method] of methods) {
        const isPrivate =
          method.modifiers?.some((m) => m.kind === ts.SyntaxKind.PrivateKeyword) ?? false
        const types = method.parameters.map((parameter) => parameter.type?.getText() ?? '')
        if (!isPrivate && types.some((type) => HEADER_BOUND_INTERFACES.has(type))) {
          takers.push(`${className}.${name}`)
        }
      }
    }

    const classified = [...GUARDED, ...Object.keys(DELEGATING)].filter(
      (id) => !id.endsWith('uploadOwningBody')
    )
    expect(takers.sort()).toStrictEqual(classified.sort())
  })

  it.each(GUARDED)('%s runs a guard before any return', (id) => {
    const method = lookup(id)
    expect(method).toBeDefined()
    if (method === undefined) {
      return
    }
    const guard = firstGuard(method)
    expect(guard).toBeDefined()
    if (id in EARLY_RETURNS) {
      return
    }
    const early = ownReturns(method).filter((statement) => statement.getStart() < (guard ?? 0))
    expect(early.map((statement) => statement.getText())).toStrictEqual([])
  })

  it.each(Object.entries(DELEGATING))('%s only delegates to %s', (id, target) => {
    const method = lookup(id)
    expect(method?.body?.getText()).toContain(`this.${target}(`)
  })

  it('lists no early return without a reason', () => {
    expect(Object.values(EARLY_RETURNS).every((reason) => reason.length > 0)).toBe(true)
  })
})
