#!/usr/bin/env node
/**
 * @fileoverview Read-only gate for the `./admin` subpath.
 * @layer scripts
 *
 * The admin surface sits next to services that upload, copy, delete and rewrite lifecycle rules. A
 * comment saying "this only reads" is an assertion nobody re-checks after the third edit, so this
 * turns it into a build failure. The rules are read from the TypeScript syntax tree of every
 * non-spec source file under `src/admin`, not from its text, so layout and comments do not matter.
 *
 *   1. The subpath reaches the provider through two members only: `StorageService.checkBucket`
 *      (one `HeadBucket`) and `BucketLifecycleService.get` (one `GetBucketLifecycleConfiguration`).
 *      Every other public method of `StorageService`, `SignedUrlService` and
 *      `BucketLifecycleService` is read from their own source and refused as a member name, as an
 *      access, a destructuring or a declaration. A method added to those classes later is refused
 *      without anyone editing a list.
 *   2. The raw client: `send`, `getClient`, `destroy` and `middlewareStack` fail as members.
 *   3. `@aws-sdk/*`, `child_process`, `cluster`, `module`, `vm` and `worker_threads` may not come
 *      in as a value (`import type` is fine), by `import`, `export ... from`, `require` or `import()`.
 *   4. Of `../server/services` and `../server/providers`, only the two services above may be imported
 *      as values: the subpath cannot take the signed-URL service or the S3 client provider.
 *   5. What hides a member from rules 1 and 2 fails: an element access or a destructuring with a
 *      computed name, `apply`, `bind`, `Reflect.apply`, `Reflect.construct`, a `Reflect` key that is
 *      not a literal, prototype reflection, `Proxy`, `eval`, `Function`, `createRequire`.
 *
 * The gate reads syntax, not types: it refuses what it cannot read instead of guessing, and it is a
 * tripwire for the routes it lists, not a proof. Run as `pnpm check:admin-readonly`, optionally with
 * a directory to read instead of `src/admin` (the tests do); a second argument names the directory
 * holding the service sources.
 */

import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import ts from 'typescript'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ADMIN_DIR = process.argv[2] ? resolve(process.argv[2]) : join(ROOT, 'src', 'admin')
const SERVICES_DIR = process.argv[3]
  ? resolve(process.argv[3])
  : join(ROOT, 'src', 'server', 'services')

/** The only members of the three services the subpath may use. */
const ALLOWED_MEMBERS = new Set(['checkBucket', 'get'])
/** The service files whose public methods are the write surface, and the two the subpath may import. */
const SERVICE_FILES = ['storage.service.ts', 'signed-url.service.ts', 'bucket-lifecycle.service.ts']
const ALLOWED_SERVICE_IMPORTS = new Set(['storage.service', 'bucket-lifecycle.service'])
/** Members of the raw client. */
const CLIENT_MEMBERS = ['send', 'getClient', 'destroy', 'middlewareStack']
const DENIED_MODULES = new Set(['child_process', 'cluster', 'module', 'vm', 'worker_threads'])
const REFLECTION = new Set([
  '__proto__',
  'defineProperty',
  'getOwnPropertyDescriptor',
  'getOwnPropertyDescriptors',
  'getOwnPropertyNames',
  'getPrototypeOf',
  'prototype',
  'setPrototypeOf'
])
const DYNAMIC_LOADERS = new Set(['createRequire', 'eval', 'Function', 'Proxy'])

/** Parses a file into a syntax tree. */
function parse(file) {
  return ts.createSourceFile(
    file,
    readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS
  )
}

/** The public method and accessor names of every class in the service sources. */
function writeSurface() {
  const names = new Set(CLIENT_MEMBERS)
  for (const name of SERVICE_FILES) {
    const source = parse(join(SERVICES_DIR, name))
    const visit = (node) => {
      if (ts.isClassDeclaration(node) && node.members.some((member) => member.name !== undefined)) {
        for (const member of node.members) {
          const isMethod = ts.isMethodDeclaration(member) || ts.isGetAccessorDeclaration(member)
          const flags = ts.getCombinedModifierFlags(member)
          const hidden =
            flags & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected) ||
            member.name === undefined ||
            ts.isPrivateIdentifier(member.name)
          if (isMethod && !hidden && ts.isIdentifier(member.name)) {
            names.add(member.name.text)
          }
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  for (const allowed of ALLOWED_MEMBERS) {
    names.delete(allowed)
  }
  return names
}

/** Source files of the subpath, excluding specs. */
function sourceFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts') ? [path] : []
  })
}

const literalText = (node) =>
  node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : null

/** Strips parentheses and the `as`, `satisfies`, `!` and `<T>` wrappers around an expression. */
function unwrap(node) {
  let current = node
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isTypeAssertionExpression(current)
  ) {
    current = current.expression
  }
  return current
}

/** The member a property or element access spells out, or `null`. */
function memberName(node) {
  if (ts.isPropertyAccessExpression(node)) return node.name.text
  if (ts.isElementAccessExpression(node)) return literalText(node.argumentExpression)
  return null
}

/** The name a declaration or destructured element is given, or `null` when computed. */
function declaredName(name) {
  if (!name) return null
  if (
    ts.isIdentifier(name) ||
    ts.isStringLiteral(name) ||
    ts.isNoSubstitutionTemplateLiteral(name)
  ) {
    return name.text
  }
  return ts.isComputedPropertyName(name) ? literalText(name.expression) : null
}

/** Whether a module specifier is denied as a value, and why. */
function deniedImport(specifier) {
  const bare = specifier.startsWith('node:') ? specifier.slice(5) : specifier
  if (specifier.startsWith('@aws-sdk/') || specifier === '@aws-sdk') {
    return 'the AWS SDK, whose client can send any command'
  }
  if (DENIED_MODULES.has(bare) || [...DENIED_MODULES].some((name) => bare.startsWith(`${name}/`))) {
    return 'a module that runs code or starts processes'
  }
  const tail = /(?:^|\/)server\/(?:services|providers)\/([^/]+)$/.exec(specifier)
  if (tail && !ALLOWED_SERVICE_IMPORTS.has(tail[1])) {
    return 'a service or provider other than the two read-only entry points'
  }
  return null
}

const failures = []
const fail = (file, source, node, detail) => {
  const { line } = source.getLineAndCharacterOfPosition(node.getStart(source))
  failures.push(`${relative(ROOT, file)}:${line + 1}: ${detail}`)
}

/** Checks one source file against every rule. */
function check(file, denied) {
  const source = parse(file)
  const report = (node, detail) => fail(file, source, node, detail)
  const refuseMember = (node, name) => {
    if (denied.has(name)) report(node, `uses "${name}", which writes or reaches the raw client`)
    if (name === 'apply' || name === 'bind') report(node, `uses ${name}, which calls by reference`)
    if (REFLECTION.has(name))
      report(node, `uses "${name}", which reaches a member without naming it`)
  }

  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const callee = unwrap(node.expression)
      const isRequire = ts.isIdentifier(callee) && callee.text === 'require'
      if (isRequire || callee.kind === ts.SyntaxKind.ImportKeyword) {
        const target = literalText(node.arguments[0])
        const reason = target === null ? 'a name the gate cannot read' : deniedImport(target)
        if (reason) report(node, `loads ${target ?? 'a module'}: ${reason}`)
      }
      if (ts.isElementAccessExpression(callee) && memberName(callee) === null) {
        report(node, 'calls a member whose name is computed, so it cannot be checked')
      }
      if (
        ts.isPropertyAccessExpression(callee) &&
        ts.isIdentifier(callee.expression) &&
        callee.expression.text === 'Reflect'
      ) {
        const method = callee.name.text
        const key = literalText(node.arguments[1])
        if (method === 'apply' || method === 'construct') {
          report(node, `uses Reflect.${method}, which calls what it is given by reference`)
        } else if (['get', 'has', 'set'].includes(method) && key === null) {
          report(node, `uses Reflect.${method} with a key that is not a string literal`)
        } else if (key !== null) {
          refuseMember(node, key)
        }
      }
    }
    if (ts.isElementAccessExpression(node)) {
      const key = node.argumentExpression
      if (
        literalText(key) === null &&
        !ts.isNumericLiteral(key) &&
        !(ts.isPrefixUnaryExpression(key) && ts.isNumericLiteral(key.operand))
      ) {
        report(node, 'reads a member by a computed name, so it cannot be checked')
      }
    }
    if (ts.isIdentifier(node) && DYNAMIC_LOADERS.has(node.text)) {
      report(node, `uses "${node.text}", which runs or loads what the gate cannot read`)
    }
    if (ts.isIdentifier(node) && REFLECTION.has(node.text) && memberName(node.parent) === null) {
      report(node, `uses "${node.text}", which reaches a member without naming it`)
    }
    const name = memberName(node)
    if (name !== null) refuseMember(node, name)
    if (ts.isBindingElement(node)) {
      if (
        node.propertyName &&
        ts.isComputedPropertyName(node.propertyName) &&
        literalText(node.propertyName.expression) === null
      ) {
        report(node, 'destructures a member by a computed name, so it cannot be checked')
      }
      const bound = declaredName(node.propertyName ?? node.name)
      if (bound !== null && denied.has(bound))
        report(node, `destructures "${bound}" out of a service`)
    }
    if (
      ts.isMethodSignature(node) ||
      ts.isPropertySignature(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isPropertyDeclaration(node) ||
      ts.isPropertyAssignment(node) ||
      ts.isShorthandPropertyAssignment(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node)
    ) {
      const declared = declaredName(node.name)
      if (declared !== null && denied.has(declared)) {
        report(node, `declares a member named "${declared}", a write or raw-client name`)
      }
    }
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const typeOnly = ts.isImportDeclaration(node)
        ? node.importClause?.isTypeOnly
        : node.isTypeOnly
      const target = literalText(node.moduleSpecifier)
      const reason = target === null || typeOnly ? null : deniedImport(target)
      if (reason) report(node, `imports "${target}" as a value: ${reason}`)
    }
    if (
      ts.isImportEqualsDeclaration(node) &&
      !node.isTypeOnly &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      const target = literalText(node.moduleReference.expression)
      if (target === null || deniedImport(target)) {
        report(node, 'imports a module the subpath must not use (import = require)')
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
}

const denied = writeSurface()
const files = sourceFiles(ADMIN_DIR)
for (const file of files) check(file, denied)

if (failures.length > 0) {
  console.error('admin read-only gate FAILED:\n')
  for (const failure of failures) console.error(`  ✗ ${failure}`)
  console.error(
    '\nThe ./admin subpath is read-only by contract: it may use StorageService.checkBucket and\n' +
      'BucketLifecycleService.get, and nothing else of the services. If a write genuinely belongs\n' +
      'here, that is a design decision to make deliberately — not by editing this list.'
  )
  process.exit(1)
}

console.log(`admin read-only gate passed (${files.length} files checked)`)
