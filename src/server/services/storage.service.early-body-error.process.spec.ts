/**
 * @fileoverview A download body that fails before the caller starts reading it cannot end the process, and the
 * failure still reaches the caller's first read. A web `ReadableStream` (the fetch handler's answer) is brought to
 * a Node stream that hears the web stream's error as soon as it is made; a Node stream with no `'error'` listener
 * raises that error on the process. Jest turns such an event into a test failure rather than a process exit, so
 * the library is transpiled to a temporary directory and run in a child `node` process that counts what reaches
 * the process.
 * @layer server/services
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
 * The driver: a service whose client answers with a web stream that errors 10 ms after it is made. Each case
 * waits 50 ms, past that error, before it reads, and prints the code (or message) of what the read failed with,
 * with the count of errors that reached the process while it ran.
 */
const DRIVER = `require('reflect-metadata')
const { Readable } = require('node:stream')
const { ReadableStream } = require('node:stream/web')
const { StorageService } = require('./server/services/storage.service')
const { KeyResolverService } = require('./server/services/key-resolver.service')
const { IdempotencyCache } = require('./server/utils/idempotency-cache')
const { applyDefaults } = require('./server/config/apply-defaults')
const { withIdleTimeout } = require('./server/utils/idle-timeout')
let reached = 0
process.on('uncaughtException', () => { reached += 1 })
const failing = () => new ReadableStream({ start(c) { setTimeout(() => c.error(new Error('body reset')), 10) } })
const service = (idleMs) => {
  const resolved = applyDefaults({ endpoint: 'https://s3.example.com', region: 'us-east-1', bucket: 'b',
    credentials: { accessKeyId: 'k', secretAccessKey: 's' }, bodyIdleTimeoutMs: idleMs })
  const client = { send: () => Promise.resolve({ Body: failing() }) }
  return new StorageService(resolved, { isConfigured: () => true, getClient: () => client },
    new KeyResolverService(resolved), new IdempotencyCache(100, 60000, () => 0),
    { validate: () => undefined }, { isEnabled: () => false })
}
const later = () => new Promise((resolve) => setTimeout(resolve, 50))
const codeOf = (e) => (e && e.getResponse ? e.getResponse().error.code : String(e && e.message))
const drain = async (stream) => { for await (const _ of stream) { /* drain */ } return 'ended' }
const out = {}
const cases = {
  downloadIdleOff: async () => { const { stream } = await service(0).download({ key: 'a' }); await later(); return drain(stream) },
  downloadIdleOn: async () => { const { stream } = await service(100).download({ key: 'a' }); await later(); return drain(stream) },
  bufferIdleOff: () => service(0).downloadBuffer({ key: 'a' }).then(() => 'ended'),
  bufferIdleOn: () => service(100).downloadBuffer({ key: 'a' }).then(() => 'ended'),
  idleWrapperSource: async () => {
    const source = new Readable({ read() {} })
    setTimeout(() => source.destroy(new Error('source reset')), 10)
    const wrapper = withIdleTimeout(source, 100)
    await later()
    return drain(wrapper)
  }
}
;(async () => {
  for (const [name, run] of Object.entries(cases)) {
    const before = reached
    const read = await run().catch(codeOf)
    await later()
    out[name] = { read, reached: reached - before }
  }
  process.stdout.write('\\nRESULT ' + JSON.stringify(out))
})()`

/** Runs the driver against the library sources and returns what it printed, parsed. */
function run(): Record<string, unknown> {
  const dir = mkdtempSync(join(tmpdir(), 'early-body-error-'))
  try {
    for (const path of sources(srcRoot)) {
      const target = join(dir, relative(srcRoot, path)).replace(/\.ts$/, '.js')
      mkdirSync(dirname(target), { recursive: true })
      const output = ts.transpileModule(readFileSync(path, 'utf8'), {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
          experimentalDecorators: true,
          emitDecoratorMetadata: true,
          esModuleInterop: true
        }
      }).outputText
      writeFileSync(target, output)
    }
    writeFileSync(join(dir, 'driver.js'), DRIVER)
    const child = spawnSync(process.execPath, [join(dir, 'driver.js')], {
      encoding: 'utf8',
      timeout: 20000,
      env: { ...process.env, NODE_PATH: join(srcRoot, '..', 'node_modules') }
    })
    // The library's Nest logger writes to stdout as well, so the result is the line the driver marks.
    const result = /^RESULT (.*)$/m.exec(child.stdout)?.[1]
    return JSON.parse(result ?? JSON.stringify({ stderr: child.stderr.slice(0, 500) })) as Record<
      string,
      unknown
    >
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('a download body that fails before the caller reads it', () => {
  it('reaches no handler of the process and fails the first read, with the idle guard off and on', () => {
    expect(run()).toEqual({
      downloadIdleOff: { read: 'body reset', reached: 0 },
      downloadIdleOn: { read: 'STORAGE_PROVIDER_ERROR', reached: 0 },
      bufferIdleOff: { read: 'STORAGE_PROVIDER_ERROR', reached: 0 },
      bufferIdleOn: { read: 'STORAGE_PROVIDER_ERROR', reached: 0 },
      idleWrapperSource: { read: 'source reset', reached: 0 }
    })
  })
})
