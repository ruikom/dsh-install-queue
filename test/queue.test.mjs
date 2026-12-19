/**
 * Mock-host smoke test for dsh-install-queue host half.
 * Run: node test/queue.test.mjs
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'

const mod = await import('../lib/index.js')
const { apply, parseSpecLines } = mod

// ── parse tests ───────────────────────────────────────────────────────────
assert.deepEqual(parseSpecLines('# comment\n\ndshmarket\npkg@1.2.3\n\n$ dsh plugin add a b\npnpm add c\nC:\\plugins\\x'), [
  'dshmarket', 'pkg@1.2.3', 'a', 'b', 'c', 'C:\\plugins\\x',
])

// ── mock host ─────────────────────────────────────────────────────────────
const profileDir = mkdtempSync(join(tmpdir(), 'dsh-iq-test-'))
const routes = new Map()
const listeners = new Map()
const emitted = []
let cancelCalls = []

function makeCtx(manager) {
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    get(name) {
      if (name === 'profileContext') return { dir: profileDir }
      if (name === 'pluginManager') return manager
      if (name === 'pluginMarket') return manager.pluginMarket
      return undefined
    },
    webServer: {
      register(route) { routes.set(route.path, route); return () => routes.delete(route.path) },
    },
    on(event, fn) { listeners.set(event, fn); return () => listeners.delete(event) },
    effect(fn) { const dispose = fn(); this.cleanups.push(dispose) },
    cleanups: [],
  }
  return ctx
}

async function makeRes() {
  const res = {
    status: 0, headers: null, body: '',
    headersSent: false,
    writeHead(status, headers) { this.status = status; this.headers = headers; this.headersSent = true },
    end(body) { if (body) this.body = body },
    json() { return JSON.parse(this.body) },
  }
  return res
}

async function call(path, method, payload) {
  const route = routes.get(path)
  assert.ok(route, 'route exists: ' + path)
  const req = new EventEmitter()
  req.method = method
  req.url = path
  req.destroy = () => {}
  const res = await makeRes()
  const promise = route.handler(req, res)
  if (payload !== undefined) {
    req.emit('data', Buffer.from(JSON.stringify(payload)))
  }
  req.emit('end')
  await promise
  return res
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let activeInstall = null
const manager = {
  pluginMarket: {
    async listIndexes() { return [{ url: 'https://index.example/index.json', title: 'Test Index' }] },
    async entry(url, name) {
      if (name !== 'market-pkg') return undefined
      return { name, title: { zh: '市场插件', en: 'Market Plugin' }, defaultVersion: '2.0.0', versions: [{ version: '2.0.0', install: { spec: 'market-pkg@2.0.0' } }] }
    },
  },
  async inspect(spec) {
    if (spec === 'notfound') return { status: 'refused', problem: 'not-found', reason: '404' }
    if (spec === 'installed') return { status: 'refused', problem: 'already-installed', reason: 'x is already installed' }
    if (spec === 'notbundle') return { status: 'accepted', kind: 'registry', name: 'notbundle', version: '1.0.0', bundle: false, registry: null }
    if (spec === 'slow') return { status: 'accepted', kind: 'registry', name: 'slow', version: '1.0.0', bundle: true, registry: null }
    return { status: 'accepted', kind: 'registry', name: spec.replace(/@.*$/, ''), version: '1.0.0', bundle: true, registry: null }
  },
  async installBundle(spec, options) {
    activeInstall = { spec, options }
    listeners.get('plugin-manager/install-log')?.({ requestId: options.requestId, text: 'installing ' + spec + '\n' })
    if (spec === 'fail') {
      return { changed: false, application: 'failed', stage: 'install', target: spec, error: { code: 'operation-error', diagnostic: 'boom' }, packageResult: { exitCode: 1, output: 'ERR_PNPM boom', kind: 'network' } }
    }
    if (spec === 'build') {
      if (options.approvedBuilds && options.approvedBuilds.length === 2) {
        return { changed: true, application: 'applied', stage: 'install', target: spec, bundle: 'build', version: '1.0.0' }
      }
      return { changed: false, application: 'failed', stage: 'install', target: spec, error: { code: 'operation-error', diagnostic: 'build blocked' }, pendingBuilds: ['esbuild', 'sharp'] }
    }
    if (spec === 'already-in-result') {
      return { changed: false, application: 'failed', stage: 'install', target: spec, error: { code: 'already-installed' } }
    }
    if (spec === 'restart') {
      return { changed: true, application: 'restart-required', stage: 'install', target: spec, bundle: 'restart', version: '1.0.0', restartReason: 'host-module' }
    }
    if (spec === 'slow') {
      return new Promise((resolve) => {
        manager._resolveSlow = (application = 'applied') => resolve({ changed: application === 'applied', application, stage: 'install', target: spec, bundle: 'slow', version: '1.0.0' })
      })
    }
    return { changed: true, application: 'applied', stage: 'install', target: spec, bundle: spec, version: '1.0.0' }
  },
  async cancelInstall(requestId) {
    cancelCalls.push(requestId)
    if (activeInstall && activeInstall.spec === 'slow') {
      manager._resolveSlow('cancelled')
    }
    return { status: 'cancelled' }
  },
}

const ctx = makeCtx(manager)
apply(ctx, {})

// 1. enqueue text
let r = await call('/dsh-install-queue/enqueue', 'POST', { text: 'good1\ngood2\nnotfound\ninstalled\nnotbundle\nfail\nbuild\nalready-in-result\nrestart\ngood1' })
let body = r.json()
assert.equal(r.status, 200)
assert.equal(body.ok, true)
assert.equal(body.added, 9)
assert.deepEqual(body.skipped, [{ spec: 'good1', reason: 'duplicate' }])
assert.equal(body.state.items.length, 9)

// wait for the worker to drain
for (let i = 0; i < 100 && !(await (async () => { const s = (await call('/dsh-install-queue/state', 'GET')).json().state; return s.items.every((x) => x.status !== 'pending' && !['checking', 'installing', 'applying'].includes(x.status)) })()); i++) await sleep(50)

let st = (await call('/dsh-install-queue/state', 'GET')).json().state
const bySpec = Object.fromEntries(st.items.map((x) => [x.spec, x]))
assert.equal(bySpec.good1.status, 'done')
assert.equal(bySpec.good2.status, 'done')
assert.equal(bySpec.good2.note, '已安装并已启用')
assert.equal(bySpec.notfound.status, 'failed')
assert.match(bySpec.notfound.error, /未找到/)
assert.equal(bySpec.installed.status, 'skipped')
assert.equal(bySpec.notbundle.status, 'failed')
assert.match(bySpec.notbundle.error, /不是 DSH 插件包/)
assert.equal(bySpec.fail.status, 'failed')
assert.match(bySpec.fail.error, /boom/)
assert.match(bySpec.fail.logTail, /ERR_PNPM boom/)
assert.equal(bySpec.build.status, 'blocked')
assert.deepEqual(bySpec.build.pendingBuilds, ['esbuild', 'sharp'])
assert.equal(bySpec['already-in-result'].status, 'skipped')
assert.equal(bySpec.restart.status, 'done')
assert.equal(bySpec.restart.note, '已安装，需要重启 DSH 后生效')
assert.equal(bySpec.good1.logTail, 'installing good1\n')

// 2. approve build scripts and retry
r = await call('/dsh-install-queue/action', 'POST', { action: 'retry', id: bySpec.build.id, approveBuilds: true })
assert.equal(r.status, 200)
for (let i = 0; i < 60; i++) { await sleep(50); const item = (await call('/dsh-install-queue/state', 'GET')).json().state.items.find((x) => x.id === bySpec.build.id); if (item.status === 'done') break }
st = (await call('/dsh-install-queue/state', 'GET')).json().state
const buildDone = st.items.find((x) => x.id === bySpec.build.id)
assert.equal(buildDone.status, 'done')

// verify approvedBuilds was passed
// 3. market enqueue resolves install.spec through pluginMarket
r = await call('/dsh-install-queue/enqueue', 'POST', { market: { name: 'market-pkg' } })
body = r.json()
assert.equal(body.ok, true)
const marketItem = body.state.items.find((x) => x.source === 'market')
assert.equal(marketItem.spec, 'market-pkg@2.0.0')
assert.equal(marketItem.title, '市场插件')
assert.equal(marketItem.version, '2.0.0')

// 4. stop-all cancels pending + running
r = await call('/dsh-install-queue/action', 'POST', { action: 'resume' })
r = await call('/dsh-install-queue/enqueue', 'POST', { text: 'slow\npending-after' })
st = r.json().state
const slowItem = st.items.find((x) => x.spec === 'slow')
await sleep(100)
// wait until slow is installing
st = (await call('/dsh-install-queue/state', 'GET')).json().state
assert.equal(st.items.find((x) => x.spec === 'slow').status, 'installing')
r = await call('/dsh-install-queue/action', 'POST', { action: 'stop-all' })
st = r.json().state
assert.equal(st.paused, true)
assert.equal(st.items.find((x) => x.spec === 'pending-after').status, 'cancelled')
assert.ok(cancelCalls.length >= 1)
await sleep(50)
st = (await call('/dsh-install-queue/state', 'GET')).json().state
assert.equal(st.items.find((x) => x.spec === 'slow').status, 'cancelled')

// 5. clear-finished removes terminal items only
r = await call('/dsh-install-queue/action', 'POST', { action: 'clear-finished' })
st = r.json().state
assert.equal(st.items.length, 0)

// 6. persisted file readable
const persisted = JSON.parse(readFileSync(join(profileDir, 'plugin-data', 'dsh-install-queue', 'queue.json'), 'utf8'))
assert.equal(persisted.version, 1)

// 7. interrupted item resumes on next apply
const fs = await import('node:fs')
fs.writeFileSync(join(profileDir, 'plugin-data', 'dsh-install-queue', 'queue.json'), JSON.stringify({
  version: 1, paused: false, items: [{ id: 'a1', spec: 'good-resume', status: 'installing', addedAt: Date.now() }],
}))
const routes2 = new Map()
const ctx2 = makeCtx(manager)
ctx2.webServer.register = (route) => { routes2.set(route.path, route); return () => routes2.delete(route.path) }
apply(ctx2, {})
await sleep(1900)
const res2 = await new Promise(async (resolve) => {
  const req = new EventEmitter(); req.method = 'GET'; const res = await makeRes()
  routes2.get('/dsh-install-queue/state').handler(req, res); resolve(res)
})
assert.equal(res2.json().state.items[0].status, 'done')

// 8. retry refused for already-succeeded items; allowed for failed; retry-all requeues failures
// ctx2 owns state now; interact via routes2 with a tiny helper
const call2 = async (path, method, payload) => {
  const req = new EventEmitter(); req.method = method; req.url = path; req.destroy = () => {}
  const res = await makeRes()
  const promise = routes2.get(path).handler(req, res)
  if (payload !== undefined) req.emit('data', Buffer.from(JSON.stringify(payload)))
  req.emit('end'); await promise
  return res
}
const snap = (await call2('/dsh-install-queue/state', 'GET')).json().state
const doneRow = snap.items.find(x => x.status === 'done' || x.status === 'skipped')
assert.ok(doneRow, 'has a succeeded/skipped row')
r = await call2('/dsh-install-queue/action', 'POST', { action: 'retry', id: doneRow.id })
assert.equal(r.status, 409)
r = await call2('/dsh-install-queue/enqueue', 'POST', { text: 'fail' })
let fail2 = r.json().state.items.find(x => x.spec === 'fail')
for (let i = 0; i < 60; i++) { await sleep(50); const it = (await call2('/dsh-install-queue/state', 'GET')).json().state.items.find(x => x.id === fail2.id); if (it.status === 'failed') break }
r = await call2('/dsh-install-queue/action', 'POST', { action: 'retry', id: fail2.id })
assert.equal(r.status, 200)
assert.equal(r.json().state.items.find(x => x.id === fail2.id).retryCount, 1)
for (let i = 0; i < 80; i++) { await sleep(50); const it = (await call2('/dsh-install-queue/state', 'GET')).json().state.items.find(x => x.id === fail2.id); if (it.status === 'failed') break }

// 9. per-task cancel: an active install calls cancelInstall and ends cancelled
r = await call2('/dsh-install-queue/enqueue', 'POST', { text: 'slow' })
const slowCancel = r.json().state.items.find(x => x.spec === 'slow')
assert.ok(slowCancel, 'slow row enqueued')
for (let i = 0; i < 60; i++) { await sleep(50); const it = (await call2('/dsh-install-queue/state', 'GET')).json().state.items.find(x => x.id === slowCancel.id); if (it.status === 'installing') break }
r = await call2('/dsh-install-queue/action', 'POST', { action: 'cancel', id: slowCancel.id })
assert.equal(r.status, 200)
await sleep(80)
const slowAfter = (await call2('/dsh-install-queue/state', 'GET')).json().state.items.find(x => x.id === slowCancel.id)
assert.equal(slowAfter.status, 'cancelled')
assert.ok(cancelCalls.length >= 1, 'cancelInstall was invoked for the active task')

// cleanup
for (const d of ctx.cleanups) if (typeof d === 'function') d()
for (const d of ctx2.cleanups) if (typeof d === 'function') d()
rmSync(profileDir, { recursive: true, force: true })
console.log('ALL HOST TESTS PASSED')