/**
 * @fileoverview Tests for the admin read-only gate: it must exit non-zero and say why for every way
 * a write could reach the `./admin` subpath, and pass the code that only reads.
 * @layer scripts
 *
 * A gate that never fails proves nothing, so each case runs the real command over a throwaway tree
 * of source files and reads its exit status and its output.
 */

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'check-admin-readonly.mjs')
const roots = []

const SERVICES = {
  'storage.service.ts':
    'export class StorageService {\n  async upload() {}\n  async checkBucket() {}\n  async delete() {}\n  private async hidden() {}\n  get size() { return 1 }\n}\n',
  'signed-url.service.ts': 'export class SignedUrlService {\n  async getDownloadUrl() {}\n}\n',
  'bucket-lifecycle.service.ts':
    'export class BucketLifecycleService {\n  async get() {}\n  async upsert() {}\n  async remove() {}\n}\n'
}

/**
 * Runs the gate over a temporary tree: `files` is the admin dir, `services` the service sources.
 *
 * @param files - Relative path to file text for the admin directory.
 * @param services - The service sources, the real-shaped fixture by default.
 * @returns The command's exit status and combined output.
 */
function run(files, services = SERVICES) {
  const root = mkdtempSync(join(tmpdir(), 'admin-readonly-'))
  roots.push(root)
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, 'admin', path)), { recursive: true })
    writeFileSync(join(root, 'admin', path), text)
  }
  for (const [path, text] of Object.entries(services)) {
    mkdirSync(join(root, 'services'), { recursive: true })
    writeFileSync(join(root, 'services', path), text)
  }
  const result = spawnSync(
    process.execPath,
    [SCRIPT, join(root, 'admin'), join(root, 'services')],
    { encoding: 'utf8' }
  )
  return { status: result.status, output: `${result.stdout}${result.stderr}` }
}

const body = (snippet) => ({ 'a.ts': `export async function read(s: any) {\n  ${snippet}\n}\n` })

const refused = (snippet, text) => {
  const result = run(body(snippet))
  assert.equal(result.status, 1, result.output)
  assert.match(result.output, text)
}

after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

describe('admin read-only gate, what passes', () => {
  // Scenario: the two read-only entry points, and a private method of a service.
  // Rule: they pass and the gate reports how many files it read.
  it('passes checkBucket and get', () => {
    const result = run(body('await s.checkBucket({}); return await s.get()'))
    assert.equal(result.status, 0, result.output)
    assert.match(result.output, /passed \(1 files checked\)/)
  })

  it('passes a type-only import of the SDK and an allowed service import', () => {
    const result = run({
      'a.ts':
        "import type { S3Client } from '@aws-sdk/client-s3'\nimport { StorageService } from '../server/services/storage.service'\nexport const x = [StorageService]\n"
    })
    assert.equal(result.status, 0, result.output)
  })

  it('does not read spec files', () => {
    const result = run({ 'a.spec.ts': 'export const x = (s: any) => s.delete()\n' })
    assert.equal(result.status, 0, result.output)
    assert.match(result.output, /\(0 files checked\)/)
  })
})

describe('admin read-only gate, write members of the services', () => {
  // Rule: every public method but the two entry points is refused, read from the service sources.
  for (const member of ['upload', 'delete', 'upsert', 'remove', 'getDownloadUrl', 'size']) {
    it(`refuses the member ${member}`, () => {
      refused(`await s.${member}()`, new RegExp(`"${member}"`))
    })
  }

  it('refuses a write named by element access, optional chain or cast', () => {
    refused("await s['upsert']()", /"upsert"/)
    refused('await s?.remove?.()', /"remove"/)
    refused('await (s as Loose).delete()', /"delete"/)
  })

  it('refuses destructuring a write out of a service', () => {
    refused('const { delete: del } = s; await del()', /destructures "delete"/)
  })

  it('refuses declaring a write member, so an interface cannot express one', () => {
    const result = run({ 'a.ts': 'export interface Writer {\n  upsert(): void\n}\n' })
    assert.equal(result.status, 1)
    assert.match(result.output, /declares a member named "upsert"/)
  })

  it('learns a method added to a service without a list being edited', () => {
    const services = {
      ...SERVICES,
      'storage.service.ts': `${SERVICES['storage.service.ts']}export class More {\n  async purgeEverything() {}\n}\n`
    }
    const result = run(body('await s.purgeEverything()'), services)
    assert.equal(result.status, 1)
    assert.match(result.output, /"purgeEverything"/)
  })

  it('does not refuse a private method of a service', () => {
    const result = run(body('await s.hidden()'))
    assert.equal(result.status, 0, result.output)
  })
})

describe('admin read-only gate, the raw client and the SDK', () => {
  for (const member of ['send', 'getClient', 'destroy', 'middlewareStack']) {
    it(`refuses the client member ${member}`, () => {
      refused(`await s.${member}()`, new RegExp(`"${member}"`))
    })
  }

  it('refuses the SDK, child processes and the other services as values', () => {
    for (const line of [
      "import { HeadBucketCommand } from '@aws-sdk/client-s3'",
      "import * as sdk from '@aws-sdk/s3-request-presigner'",
      "export { x } from '@aws-sdk/lib-storage'",
      "import { exec } from 'node:child_process'",
      "import vm from 'vm'",
      "import { SignedUrlService } from '../server/services/signed-url.service'",
      "import { S3ClientProvider } from '../server/providers/s3-client.provider'",
      "const x = require('@aws-sdk/client-s3')",
      "const y = import('@aws-sdk/client-s3')",
      "import z = require('@aws-sdk/client-s3')"
    ]) {
      const result = run({ 'a.ts': `${line}\n` })
      assert.equal(result.status, 1, line)
    }
  })

  it('refuses a module name the gate cannot read', () => {
    refused('const x = require(name)', /cannot read/)
  })
})

describe('admin read-only gate, what hides a member', () => {
  it('refuses computed names, apply, bind and reflection', () => {
    refused('await s[name]()', /computed name/)
    refused('const { [name]: x } = s', /computed name/)
    refused('s.checkBucket.apply(s, [])', /"apply"|apply/)
    refused('s.checkBucket.bind(s)', /bind/)
    refused('Object.getPrototypeOf(s)', /getPrototypeOf/)
    refused('Reflect.apply(s.checkBucket, s, [])', /Reflect\.apply/)
    refused('Reflect.get(s, name)', /not a string literal/)
    refused("Reflect.get(s, 'upload')", /"upload"/)
    refused('new Proxy(s, {})', /Proxy/)
    refused("eval('1')", /eval/)
    refused('new Function("return 1")', /Function/)
  })
})
