import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const code = readFileSync(join(here, '..', 'client', 'client.js'), 'utf8')

let loaded = null
const sandbox = {
  console,
  window: { __ModuleLoader__: { load(def) { loaded = def } } },
  setTimeout, clearTimeout, setInterval, clearInterval,
  URL, fetch: () => Promise.resolve({ json: () => Promise.resolve({ ok: true, state: { paused: false, items: [] } }) }),
}
vm.createContext(sandbox)
vm.runInContext(code, sandbox)
assert.equal(loaded.id, 'dsh-install-queue')

const fakeReact = { createElement: (type, props, ...children) => ({ type, props: props || {}, children }), useState: (v) => [v, () => {}], useEffect: () => {}, useRef: (v) => ({ current: v }) }
const fakeReactDomClient = { createRoot: () => ({ render() {}, unmount() {} }) }
const exportsObj = loaded.factory((name) => {
  if (name === 'react') return fakeReact
  if (name === 'react-dom/client') return fakeReactDomClient
  throw new Error('unexpected require: ' + name)
})
assert.equal(exportsObj.name, 'dsh-install-queue')
assert.equal(exportsObj.inject.join(','), 'slots,sidebarRightTabs,sidebarRight,shortcuts')

// The in-Discover panel needs a DOM; in this bare sandbox it simply skips (no document).
const registered = []
const tabTypes = []
const shortcuts = []
const ctx = {
  effect(fn) { fn() },
  slots: {
    inject(name, fn) { return fn() },
    register(options, component) { registered.push({ options, component }); return () => {} },
  },
  sidebarRightTabs: {
    register(def) { tabTypes.push(def); return () => {} },
  },
  sidebarRight: { openTab() {} },
  shortcuts: {
    register(cmd) { shortcuts.push(cmd); return () => {} },
  },
}
exportsObj.apply(ctx)
assert.ok(tabTypes.some(d => d.kind === 'installQueue' && d.id === 'dsh-install-queue/right-tab' && Array.isArray(d.guide) && d.guide.length === 1 && typeof d.title === 'function' && d.title() === '安装队列'), 'registers the right-sidebar tab type with a guide entry')
assert.ok(registered.some(r => r.options.name === 'sidebar.right.pane.tab' && r.options.key === 'dsh-install-queue/right-tab' && typeof r.component === 'function'), 'registers the right-sidebar tab body')
assert.ok(!registered.some(r => r.options.name === 'sidebar.panellist'), 'no longer registers a left sidebar panellist entry')
assert.ok(registered.some(r => r.options.name === 'shell.overlay' && r.options.id === 'dsh-install-queue-market-dock' && typeof r.component === 'function'), 'registers the market-page dock overlay')
assert.ok(!registered.some(r => r.options.name === 'main'), 'no longer takes over the main page')
assert.ok(shortcuts.some(c => c.id === 'dsh-install-queue.open' && typeof c.label === 'function'), 'registers an unbound queue shortcut command')
// No in-Discover floating queue UI; the queue lives in the right sidebar/dock.
assert.ok(!code.includes('function Launcher('), 'no Discover-page launcher component')
assert.ok(!code.includes('dsh-iq-launch-btn'), 'no Discover-page queue launcher button CSS/markup')
assert.ok(!code.includes('dsh-iq-flyout'), 'no Discover-page floating queue panel')
assert.ok(code.includes('function enqueueFromDialog'), 'official install dialog still enqueues')
// Resizable dock: handle, persisted width, and page-width reservation.
assert.ok(code.includes('dsh-iq-dock-resize'), 'dock resize handle exists')
assert.ok(code.includes("dsh-iq-dock-width"), 'dock width key exists')
assert.ok(code.includes("--dsh-iq-dock-w"), 'dock width CSS variable exists')
assert.ok(code.includes('data-global-panel'), 'plugin page reserves matching padding')
assert.ok(code.includes('function ensureStyles') && code.includes('style.textContent !== CSS'), 'styles refresh on HMR')
// Per-task cancellation and pinned header/footer.
assert.ok(code.includes('function isCancellable') && code.includes("action: 'cancel'") && code.includes('dsh-iq-cancel'), 'per-task cancellation is wired')
assert.ok(code.includes('dsh-iq-page-top') && code.includes('dsh-iq-page-body') && code.includes('dsh-iq-page-foot'), 'header/body/footer shell exists')
assert.ok(code.includes('overflow:hidden;box-sizing:border-box;padding:12px 12px 10px'), 'outer queue does not scroll with header/footer')
console.log('CLIENT SMOKE PASSED')
