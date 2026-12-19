import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Regression: clicking 「清除已结束」 must POST { action: 'clear-finished' }.
// The Host reads body.action, so a bare string payload silently turns into
// "未知操作：" and the queue is never cleared.
const here = dirname(fileURLToPath(import.meta.url))
const code = readFileSync(join(here, '..', 'client', 'client.js'), 'utf8')

let loaded = null
const posts = []
const sandbox = {
  console,
  window: { __ModuleLoader__: { load(def) { loaded = def } } },
  setTimeout, clearTimeout, setInterval, clearInterval, URL,
  fetch(url, init) {
    if (init && init.method === 'POST') posts.push({ url: String(url), body: JSON.parse(init.body) })
    return Promise.resolve({ json: () => Promise.resolve({ ok: true, state: { paused: false, items: [] } }) })
  },
}
vm.createContext(sandbox)
vm.runInContext(code, sandbox)
assert.equal(loaded.id, 'dsh-install-queue')

// Minimal React harness: enough to call the QueuePage function and find its
// buttons. Effects are intentionally not run; no live Host is needed.
function makeReact() {
  return {
    createElement(type, props, ...children) { return { type, props: props || {}, children } },
    useState(value) { return [typeof value === 'function' ? value() : value, () => {}] },
    useEffect() {},
    useRef(value) { return { current: value } },
  }
}
const fakeReact = makeReact()
const exportsObj = loaded.factory((name) => {
  if (name === 'react') return fakeReact
  if (name === 'react-dom/client') return { createRoot: () => ({ render() {}, unmount() {} }) }
  throw new Error('unexpected require: ' + name)
})

let queuePageComponent = null
const ctx = {
  effect(fn) { const dispose = fn(); if (typeof dispose === 'function') dispose() },
  slots: {
    inject(name, fn) { return fn() },
    register(options, component) {
      if (options.name === 'sidebar.right.pane.tab' && options.key === 'dsh-install-queue/right-tab') queuePageComponent = component
      return () => {}
    },
  },
  sidebarRightTabs: { register() { return () => {} } },
  sidebarRight: { openTab() {} },
  shortcuts: { register() { return () => {} } },
}
exportsObj.apply(ctx)
assert.equal(typeof queuePageComponent, 'function', 'queue tab component is registered')

function expand(node) {
  if (node === null || node === undefined || typeof node !== 'object') return node
  if (typeof node.type === 'function') return expand(node.type(node.props))
  if (Array.isArray(node)) return node.map(expand)
  return { type: node.type, props: node.props, children: (node.children || []).map(expand) }
}
function findClearButton(node) {
  if (!node || typeof node !== 'object') return null
  if (Array.isArray(node)) {
    for (const child of node) { const found = findClearButton(child); if (found) return found }
    return null
  }
  const className = (node.props && node.props.className) || ''
  if (node.type === 'button' && String(className).split(/\s+/).includes('dsh-iq-clear')) return node
  for (const child of node.children || []) { const found = findClearButton(child); if (found) return found }
  return null
}

const tree = expand(queuePageComponent())
const clearButton = findClearButton(tree)
assert.ok(clearButton, 'footer has the 清除已结束 button')
assert.equal(clearButton.children.join(''), '清除已结束')
clearButton.props.onClick()
await new Promise((resolve) => setTimeout(resolve, 0))
assert.equal(posts.length, 1, 'click sends one POST')
assert.ok(posts[0].url.endsWith('/dsh-install-queue/action'), 'posts to the action route')
assert.deepEqual(posts[0].body, { action: 'clear-finished' }, 'body is a JSON object with an action field')

console.log('CLIENT CLEAR ACTION PASSED')
