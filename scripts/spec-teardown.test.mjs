/**
 * @fileoverview Fails when an `afterAll` or `afterEach` hook reads through a binding that setup can leave unset.
 * A hook that throws there replaces the setup failure with a TypeError, and a mutation run then counts the mutant
 * as a runtime error instead of scoring it. A `let` without a value is taken as set only when the first statement
 * of a `before` hook assigns it without `await`. Names are matched per file, no alias
 * is followed, and a hook must be written inline.
 * @layer scripts
 */
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const BEFORE = /^before(?:All|Each)$/
const AFTER = /^after(?:All|Each)$/

const visit = (node, each) => {
  each(node)
  ts.forEachChild(node, (child) => visit(child, each))
}

/** The calls of the hooks whose name matches, anywhere in the file. */
function hooks(source, name) {
  const found = []
  visit(source, (node) => {
    if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression)) return
    if (name.test(node.expression.text)) found.push(node)
  })
  return found
}

/** The names declared by `let` with no value. */
function unvalued(source) {
  const names = new Set()
  visit(source, (node) => {
    if (!ts.isVariableDeclaration(node) || node.initializer) return
    if (node.parent.flags & ts.NodeFlags.Let) names.add(node.name.getText(source))
  })
  return names
}

/** The name a `before` hook assigns before anything in it can fail: its first statement, with no `await`. */
function assignedFirst(source, hook) {
  const body = hook.arguments[0]?.body
  const first = body && ts.isBlock(body) ? body.statements[0] : undefined
  if (!first || !ts.isExpressionStatement(first)) return undefined
  const { expression } = first
  if (!ts.isBinaryExpression(expression)) return undefined
  if (expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return undefined
  let awaits = false
  visit(expression.right, (node) => {
    awaits ||= ts.isAwaitExpression(node)
  })
  return awaits ? undefined : expression.left.getText(source)
}

/** The name a node reads through without `?.`, as in `name.close()`, `name[0]` or `name()`. */
function readThrough(node) {
  const reads =
    ts.isPropertyAccessExpression(node) ||
    ts.isElementAccessExpression(node) ||
    ts.isCallExpression(node)
  if (!reads || node.questionDotToken || !ts.isIdentifier(node.expression)) return undefined
  return node.expression.text
}

/** `line name` for every unguarded teardown read in a spec, and for every hook that is not written inline. */
export function unguarded(text) {
  const source = ts.createSourceFile('spec.ts', text, ts.ScriptTarget.Latest, true)
  const unset = unvalued(source)
  for (const hook of hooks(source, BEFORE)) unset.delete(assignedFirst(source, hook))
  const lineOf = (node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
  const found = []
  for (const hook of hooks(source, AFTER)) {
    const [callback] = hook.arguments
    if (!callback || !(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))) {
      found.push(`${lineOf(hook)} hook not written inline`)
      continue
    }
    visit(callback.body, (node) => {
      const name = readThrough(node)
      if (name !== undefined && unset.has(name)) found.push(`${lineOf(node)} ${name}`)
    })
  }
  return found
}

const specs = ['src', 'test'].flatMap((directory) =>
  readdirSync(join(ROOT, directory), { recursive: true })
    .filter((path) => /(?:\.spec|-spec)\.ts$/.test(path))
    .map((path) => `${directory}/${path}`)
)

const spec = (setup, teardown) =>
  `let thing: Thing\nbeforeAll(async () => { ${setup} })\nafterAll(async () => { ${teardown} })`

describe('teardown hooks', () => {
  it('read nothing that setup can leave unset', () => {
    assert.ok(specs.length > 0, 'no spec file was found')
    const found = specs.flatMap((path) =>
      unguarded(readFileSync(join(ROOT, path), 'utf8')).map((entry) => `${path}:${entry}`)
    )
    assert.deepEqual(found, [])
  })

  it('reports an unguarded read of a binding assigned after something that can fail', () => {
    assert.deepEqual(unguarded(spec('thing = await make()', 'await thing.close()')), ['3 thing'])
    assert.deepEqual(unguarded(spec('await start(); thing = make()', 'thing.stop()')), ['3 thing'])
    assert.deepEqual(unguarded(spec('thing = await make()', 'thing.a.b()')), ['3 thing'])
    assert.deepEqual(unguarded(spec('thing = await make()', 'await thing()')), ['3 thing'])
    assert.deepEqual(unguarded(spec('thing = await make()', "thing['close']()")), ['3 thing'])
  })

  it('accepts optional chaining, and a binding the first statement assigns without await', () => {
    assert.deepEqual(unguarded(spec('thing = await make()', 'await thing?.close()')), [])
    assert.deepEqual(unguarded(spec('thing = await make()', 'await thing?.a.b()')), [])
    assert.deepEqual(unguarded(spec('thing = make(); await thing.listen()', 'thing.close()')), [])
  })

  it('reports a hook it cannot read', () => {
    assert.deepEqual(unguarded('afterAll(close)'), ['1 hook not written inline'])
  })
})
