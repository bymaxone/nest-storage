/**
 * @fileoverview Fails when an `afterAll` or `afterEach` hook reads through a binding that setup can leave unset.
 * A hook that throws there replaces the setup failure with a TypeError, and a mutation run then counts the mutant
 * as a runtime error instead of scoring it. Every `let` or `var` declared without a value, or as `undefined` or
 * `null`, counts as unset.
 * Names are matched per file, no alias is followed, destructuring is not read, and a hook must be written inline.
 * @layer scripts
 */
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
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

const isEmpty = (value) =>
  !value || value.kind === ts.SyntaxKind.NullKeyword || value.getText() === 'undefined'

/** The names declared by `let` or `var` with no value, `undefined` or `null`. */
function unvalued(source) {
  const names = new Set()
  visit(source, (node) => {
    if (!ts.isVariableDeclaration(node) || !ts.isVariableDeclarationList(node.parent)) return
    if (node.parent.flags & ts.NodeFlags.Const || !isEmpty(node.initializer)) return
    names.add(node.name.getText(source))
  })
  return names
}

/** The expression inside parentheses, `!`, `as` and `satisfies`, none of which guards a read. */
function unwrapped(node) {
  const wraps =
    ts.isParenthesizedExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isTypeAssertionExpression(node)
  return wraps ? unwrapped(node.expression) : node
}

/** The name a node reads through without `?.`, as in `name.close()`, `name[0]` or `name()`. */
function readThrough(node) {
  const reads =
    ts.isPropertyAccessExpression(node) ||
    ts.isElementAccessExpression(node) ||
    ts.isNewExpression(node) ||
    ts.isCallExpression(node)
  if (!reads || node.questionDotToken) return undefined
  const receiver = unwrapped(node.expression)
  return ts.isIdentifier(receiver) ? receiver.text : undefined
}

/** `line name` for every unguarded teardown read in a spec, and for every hook that is not written inline. */
export function unguarded(text) {
  const source = ts.createSourceFile('spec.ts', text, ts.ScriptTarget.Latest, true)
  const unset = unvalued(source)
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

const spec = (setup, teardown, declaration = 'let thing: Thing') =>
  `${declaration}\nbeforeAll(async () => { ${setup} })\nafterAll(async () => { ${teardown} })`

describe('teardown hooks', () => {
  it('read nothing that setup can leave unset', () => {
    assert.ok(specs.length > 0, 'no spec file was found')
    const found = specs.flatMap((path) =>
      unguarded(readFileSync(join(ROOT, path), 'utf8')).map((entry) => `${path}:${entry}`)
    )
    assert.deepEqual(found, [])
  })

  it('reports an unguarded read of a binding that setup assigns', () => {
    assert.deepEqual(unguarded(spec('thing = await make()', 'await thing.close()')), ['3 thing'])
    assert.deepEqual(unguarded(spec('thing = make()', 'thing.close()')), ['3 thing'])
    assert.deepEqual(unguarded(spec('thing = make()', 'thing.a.b()')), ['3 thing'])
    assert.deepEqual(unguarded(spec('thing = make()', 'await thing()')), ['3 thing'])
    assert.deepEqual(unguarded(spec('thing = make()', "thing['close']()")), ['3 thing'])
  })

  it('reports a read through parentheses, a non-null mark or a cast', () => {
    for (const read of [
      'thing!.close()',
      '(thing).close()',
      '(thing as A).close()',
      '(thing satisfies A).close()',
      '(<A>thing).close()',
      'new thing()'
    ]) {
      assert.deepEqual(unguarded(spec('thing = make()', read)), ['3 thing'], read)
    }
  })

  it('counts a binding declared as undefined or null, or with var, as unset', () => {
    for (const declaration of [
      'let thing: A | undefined = undefined',
      'let thing: A | null = null',
      'var thing: A'
    ]) {
      assert.deepEqual(
        unguarded(spec('thing = make()', 'thing!.close()', declaration)),
        ['3 thing'],
        declaration
      )
    }
  })

  it('accepts optional chaining, and a binding declared with its value', () => {
    assert.deepEqual(unguarded(spec('thing = await make()', 'await thing?.close()')), [])
    assert.deepEqual(unguarded(spec('thing = await make()', 'await thing?.a.b()')), [])
    assert.deepEqual(
      unguarded(spec('await thing.listen()', 'thing.close()', 'const thing = make()')),
      []
    )
    assert.deepEqual(unguarded(spec('thing.push(1)', 'thing.pop()', 'let thing = []')), [])
  })

  it('reports a hook it cannot read', () => {
    assert.deepEqual(unguarded('afterAll(close)'), ['1 hook not written inline'])
  })
})
