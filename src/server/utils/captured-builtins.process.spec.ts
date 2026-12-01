/**
 * @fileoverview A host accessor on a global that answers the real built-in while the guard checks and another
 * value afterwards changes nothing the library does: every source uses the copy the guard module took at load.
 * Jest's realm shares its globals with the runner, so the library is transpiled to a temporary directory and run
 * in a child `node` process whose `Buffer`, `Number` and `Error` are replaced by such accessors.
 * @layer server/utils
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import ts from 'typescript'

const srcRoot = join(__dirname, '..', '..')

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sources(path)
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts') ? [path] : []
  })
}

/**
 * The driver: loads the library and installs on `Buffer`, `Number` and `Error` an accessor that, once `forged` is
 * set, answers the real built-in when the guard module reads it and a stand-in to any other reader: the guard's
 * checks pass while a live use would take the stand-in. It lets the guard check, sets `forged`, then reads a
 * stream, validates a fraction and builds an error, and prints what each produced.
 */
const DRIVER = `const { Readable } = require('node:stream')
const { assertCleanRoot } = require('./server/utils/prototype-guard')
const { readStream, prematureClose } = require('./server/utils/stream-utils')
const { assertIntegerInput } = require('./server/utils/numeric-input')
let forged = false
const stand = {
  Buffer: { from: () => 'forged', concat: () => 'forged', isBuffer: () => false, alloc: () => 'forged', byteLength: () => 0 },
  Number: Object.assign(function () { return 0 }, { isInteger: () => true, isFinite: () => true }),
  Error: function () { return { forged: true } }
}
const RealError = Error
RealError.stackTraceLimit = 100
const byGuard = () => /prototype-guard\\.js/.test(new RealError().stack)
for (const name of Object.keys(stand)) {
  const real = globalThis[name]
  Object.defineProperty(globalThis, name, {
    configurable: true,
    get: () => (forged && !byGuard() ? stand[name] : real)
  })
}
assertCleanRoot()
forged = true
const out = {}
readStream(Readable.from(['ab', 'c'])).then((bytes) => {
  out.buffer = typeof bytes === 'string' ? bytes : bytes.toString('utf8')
  try { assertIntegerInput(1.5, 'f', 0); out.fraction = 'accepted' } catch { out.fraction = 'refused' }
  const error = prematureClose()
  out.error = error instanceof RealError ? error.message : 'forged'
  process.stdout.write(JSON.stringify(out))
}, (e) => { process.stdout.write(JSON.stringify({ failed: String(e && e.message) })) })`

/** Runs the driver against the library sources under `root` and returns what it printed, parsed. */
function runAgainst(root: string): unknown {
  const dir = mkdtempSync(join(tmpdir(), 'captured-builtins-'))
  try {
    for (const path of sources(root)) {
      const target = join(dir, relative(root, path)).replace(/\.ts$/, '.js')
      mkdirSync(dirname(target), { recursive: true })
      const output = ts.transpileModule(readFileSync(path, 'utf8'), {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
          experimentalDecorators: true,
          esModuleInterop: true
        }
      }).outputText
      writeFileSync(target, output)
    }
    writeFileSync(join(dir, 'driver.js'), DRIVER)
    const run = spawnSync(process.execPath, [join(dir, 'driver.js')], {
      encoding: 'utf8',
      timeout: 20000,
      env: { ...process.env, NODE_PATH: join(srcRoot, '..', 'node_modules') }
    })
    return JSON.parse(run.stdout || JSON.stringify({ stderr: run.stderr.slice(0, 500) })) as unknown
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('a global whose accessor changes its answer after the guard checked', () => {
  it('reads every byte, refuses a fraction and builds a real error with the built-ins taken at load', () => {
    expect(runAgainst(srcRoot)).toEqual({
      buffer: 'abc',
      fraction: 'refused',
      error: 'Premature close'
    })
  })
})
