/**
 * dsh-install-queue — Host half.
 *
 * A serial, background, silent install queue for DeepSeek Harness plugins.
 *
 * Every install goes through the Host's own `pluginManager` service
 * (`inspect()` + `installBundle()`), so the queue keeps all of its guard
 * rails: bundle checks, compatibility checks, approval of build scripts,
 * rollback on failure, HMR / restart handling.
 *
 * The queue lives in the Host process, not in the browser page:
 *   - enqueue several specs, the worker installs them one after another;
 *   - no dialogs, no toast, no confirmation: it just runs;
 *   - closing the Plugins page / the window does not stop it;
 *   - the queue is persisted under the profile's plugin-data directory, so
 *     after DSH restarts unfinished items resume automatically.
 *
 * HTTP API (same-origin, behind the Host's normal request admission):
 *   GET  /dsh-install-queue/state
 *   POST /dsh-install-queue/enqueue   { text } | { specs: string[] } | { market: { name, title? } }
 *   POST /dsh-install-queue/action    { action, id?, approveBuilds? }   (also action:'retry')
 *   POST /dsh-install-queue/retry-all { approveBuilds? }
 *
 * Plain JavaScript, no build step, no DSH SDK imports.
 */

import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const name = 'dsh-install-queue'

/** The Host HTTP server exposes the API and the browser URL; pluginManager is resolved lazily. */
export const inject = ['webServer']

const BASE = '/dsh-install-queue'
const STATE_ROUTE = BASE + '/state'
const ENQUEUE_ROUTE = BASE + '/enqueue'
const ACTION_ROUTE = BASE + '/action'

const ACTIVE_STATUSES = new Set(['checking', 'installing', 'applying'])
const TERMINAL_STATUSES = new Set(['done', 'skipped', 'failed', 'cancelled', 'blocked'])
const MAX_ITEMS = 500
const MAX_SPECS_PER_ADD = 100
const MAX_SPEC_LENGTH = 512
const MAX_LOG_TAIL = 4000

const PROBLEM_TEXT = {
  'invalid-spec': '安装源格式无效',
  'already-installed': '已安装，跳过',
  'not-found': '未找到这个包',
  'not-a-package': '不是有效的包',
  'not-a-bundle': '不是 DSH 插件包（没有声明 dsh.bundle）',
  'network': '网络不可达',
  'unknown': '未知错误',
}

const CODE_TEXT = {
  'already-installed': '已安装',
  'invalid-spec': '安装源无效',
  'not-bundle': '不是 DSH 插件包',
  'incompatible-version': '与当前 DSH 版本不兼容',
  'unsupported-platform': '不支持当前平台',
  'ambiguous-install': '安装目标不明确',
  'unexpected-package': '安装结果与预期不符，已回滚',
  'operation-error': '安装失败',
  'stale-approval': '构建脚本批准已失效',
  'bundle-in-use': '插件正在使用中',
  'stop-profile': 'Profile 已停止',
  'no-manager': '宿主未提供插件管理服务',
  'build-blocked': '包构建脚本需要允许',
}

function messageOf(error) {
  if (error == null) return '未知错误'
  if (typeof error === 'string') return error
  if (typeof error.message === 'string' && error.message) return error.message
  try { return JSON.stringify(error) } catch { return String(error) }
}

function codeOf(error) {
  if (error && typeof error.code === 'string') return error.code
  return undefined
}

function isAlreadyInstalled(code, message) {
  if (code === 'already-installed') return true
  return typeof message === 'string' && /already installed/i.test(message)
}

function tailOf(text, size = MAX_LOG_TAIL) {
  const value = typeof text === 'string' ? text : ''
  return value.length > size ? value.slice(-size) : value
}

function localizedText(value) {
  if (typeof value === 'string') return value
  if (value && typeof value === 'object') {
    for (const key of ['zh', 'zh-CN', 'zh-Hans', 'en']) {
      if (typeof value[key] === 'string' && value[key]) return value[key]
    }
    for (const v of Object.values(value)) {
      if (typeof v === 'string' && v) return v
    }
  }
  return ''
}

function sendJson(res, status, payload) {
  if (res.headersSent) { try { res.end() } catch {} return }
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

function readJsonBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(Object.assign(new Error('请求体过大'), { status: 413 }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim()
      if (!raw) { resolve({}); return }
      try { resolve(JSON.parse(raw)) } catch {
        reject(Object.assign(new Error('无效的 JSON 请求体'), { status: 400 }))
      }
    })
    req.on('error', reject)
  })
}

/**
 * Parse the queue textarea / CLI-style lines into install specs.
 * Accepts one spec per line; `dsh plugin add <spec>` / `pnpm add <spec>` command lines are tolerated.
 */
export function parseSpecLines(text) {
  const out = []
  if (typeof text !== 'string') return out
  for (let line of text.split(/\r?\n/)) {
    line = line.trim()
    if (!line || line.startsWith('#')) continue
    const command = line.match(/^(?:\$\s*)?(?:dsh\s+plugin|pnpm|npm)\s+(?:add|install|i)\s+(.+)$/i)
    if (command) {
      for (const part of command[1].trim().split(/\s+/)) {
        if (part) out.push(part)
      }
      continue
    }
    out.push(line)
  }
  return out
}

export function apply(ctx) {
  const logger = ctx.logger ?? console

  /** @type {{ version: number, paused: boolean, items: any[] }} */
  let state = { version: 1, paused: false, items: [] }
  let stateDir = ''
  let stateFile = ''
  let loopRunning = false
  let pumpTimer = null
  let saveTimer = null
  let disposed = false

  function resolveProfileDir() {
    try {
      const profile = ctx.get('profileContext')
      if (profile && typeof profile.dir === 'string' && profile.dir) return profile.dir
    } catch {}
    const home = process.env.DSH_HOME || join(homedir(), '.dsh')
    return join(home, 'profiles', 'desktop')
  }

  function setupPaths() {
    const bases = [
      join(resolveProfileDir(), 'plugin-data', 'dsh-install-queue'),
      join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'storages', 'dsh-install-queue'),
    ]
    for (const dir of bases) {
      try {
        mkdirSync(dir, { recursive: true })
        const probe = join(dir, 'queue.json')
        if (!existsSync(probe)) writeFileSync(probe, JSON.stringify({ version: 1, paused: false, items: [] }), 'utf8')
        stateDir = dir
        stateFile = probe
        return
      } catch {}
    }
    throw new Error('dsh-install-queue: 无法创建队列存储目录')
  }

  function newId() {
    for (let i = 0; i < 5; i += 1) {
      const id = randomUUID().slice(0, 8)
      if (!state.items.some((item) => item.id === id)) return id
    }
    return randomUUID()
  }

  function normalizeItem(raw) {
    if (!raw || typeof raw !== 'object' || typeof raw.spec !== 'string') return null
    const status = typeof raw.status === 'string' ? raw.status : 'pending'
    const item = {
      id: typeof raw.id === 'string' && raw.id ? raw.id : newId(),
      spec: raw.spec,
      title: typeof raw.title === 'string' ? raw.title : undefined,
      version: typeof raw.version === 'string' ? raw.version : undefined,
      bundle: typeof raw.bundle === 'string' ? raw.bundle : undefined,
      registry: typeof raw.registry === 'string' ? raw.registry : undefined,
      source: raw.source === 'market' ? 'market' : 'manual',
      status: ACTIVE_STATUSES.has(status) || TERMINAL_STATUSES.has(status) || status === 'pending' ? status : 'pending',
      note: typeof raw.note === 'string' ? raw.note : undefined,
      error: typeof raw.error === 'string' ? raw.error : undefined,
      code: typeof raw.code === 'string' ? raw.code : undefined,
      pendingBuilds: Array.isArray(raw.pendingBuilds) ? raw.pendingBuilds.filter((x) => typeof x === 'string') : undefined,
      approveBuilds: raw.approveBuilds === true,
      addedAt: typeof raw.addedAt === 'number' ? raw.addedAt : Date.now(),
      startedAt: typeof raw.startedAt === 'number' ? raw.startedAt : undefined,
      finishedAt: typeof raw.finishedAt === 'number' ? raw.finishedAt : undefined,
      requestId: typeof raw.requestId === 'string' ? raw.requestId : undefined,
      retryCount: typeof raw.retryCount === 'number' && raw.retryCount > 0 ? raw.retryCount : undefined,
      logTail: typeof raw.logTail === 'string' ? raw.logTail : '',
      progress: raw.progress && typeof raw.progress === 'object' ? {
        pct: typeof raw.progress.pct === 'number' ? raw.progress.pct : undefined,
        detail: typeof raw.progress.detail === 'string' ? raw.progress.detail : undefined,
        bytes: typeof raw.progress.bytes === 'number' ? raw.progress.bytes : undefined,
        at: typeof raw.progress.at === 'number' ? raw.progress.at : undefined,
      } : undefined,
    }
    if (ACTIVE_STATUSES.has(item.status)) {
      // The previous Host stopped mid-install; put it back in line and try again.
      item.status = 'pending'
      item.note = '上次运行中断，已重新排队'
      item.requestId = undefined
      item.startedAt = undefined
      item.logTail = ''
      item.progress = undefined
    }
    return item
  }

  function loadState() {
    try {
      const raw = JSON.parse(readFileSync(stateFile, 'utf8'))
      const items = Array.isArray(raw && raw.items) ? raw.items.map(normalizeItem).filter(Boolean) : []
      state = { version: 1, paused: raw && raw.paused === true, items }
    } catch {
      state = { version: 1, paused: false, items: [] }
    }
  }

  function writeStateNow() {
    if (!stateFile) return
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null }
    try {
      const tmp = stateFile + '.tmp'
      writeFileSync(tmp, JSON.stringify(state, null, 1), 'utf8')
      renameSync(tmp, stateFile)
    } catch (error) {
      logger?.warn?.('dsh-install-queue: 队列状态写入失败', error)
    }
  }

  function queueSave(delay = 500) {
    if (saveTimer) return
    saveTimer = setTimeout(() => { saveTimer = null; writeStateNow() }, delay)
    saveTimer.unref?.()
  }

  function manager() {
    try { return ctx.get('pluginManager') } catch { return undefined }
  }

  function trimItems() {
    if (state.items.length <= MAX_ITEMS) return
    let excess = state.items.length - MAX_ITEMS
    state.items = state.items.filter((item) => {
      if (excess > 0 && TERMINAL_STATUSES.has(item.status)) { excess -= 1; return false }
      return true
    })
  }

  // pnpm writes its progress on a carriage return so a terminal shows one line;
  // read the newest one and turn it into a 0-100 percent plus a short label.
  // 例："dshmarket:  1.2 MB/3.4 MB  45%" → { pct: 35, detail: '下载 dshmarket' }
  function lastProgressLine(text) {
    const lines = String(text).split(/[\r\n]+/).filter((s) => s.trim().length > 0)
    for (let i = lines.length - 1; i >= 0 && i >= lines.length - 6; i -= 1) {
      const line = lines[i].trim()
      const pkg = /^([@\w./-]+(?:@[\w.^~*-]+)?):\s*(?:[\u2588\u2591\u2592\u2593=\-]+)\s*([\d.]+)(k|M|KiB|MiB|MB|kB|B|%)\s*\/?\s*([\d.]+\s*[kKMG]?i?B)?/i
      const m = line.match(pkg)
      if (m) {
        const value = Number(m[2])
        const unit = String(m[3] || '').toLowerCase()
        let pct
        let bytes
        if (unit === '%') pct = value
        else if (m[4]) {
          const total = parseSize(m[4])
          bytes = parseSize(m[2] + m[3])
          if (total > 0 && bytes >= 0) pct = Math.min(99, Math.round((bytes / total) * 100))
        }
        if (pct !== undefined && Number.isFinite(pct)) {
          return { pct: Math.max(0, Math.min(99, Math.round(pct))), detail: '下载 ' + m[1].slice(0, 60), bytes, at: Date.now() }
        }
      }
      if (/^Progress:\s*resolved/i.test(line)) {
        const n = line.match(/resolved\s+(\d+)/i)
        return { pct: 6, detail: '解析依赖' + (n ? '（' + n[1] + ' 个）' : ''), at: Date.now() }
      }
      if (/^Packages:\s*\+\d+/i.test(line)) return { pct: 20, detail: '下载包', at: Date.now() }
      if (/Settings:|Done in|dependencies:/i.test(line)) return { pct: 85, detail: '写入 node_modules', at: Date.now() }
    }
    return undefined
  }
  function parseSize(text) {
    const m = String(text).trim().match(/([\d.]+)\s*(k|m|g)?i?b?/i)
    if (!m) return 0
    const scale = { k: 1024, m: 1024 * 1024, g: 1024 * 1024 * 1024 }[String(m[2] || '').toLowerCase()] || 1
    return Number(m[1]) * scale
  }

  function addSpec(rawSpec, extra = {}) {
    const spec = String(rawSpec || '').trim()
    if (!spec || spec.length > MAX_SPEC_LENGTH) return { ok: false, reason: 'invalid' }
    if (state.items.some((item) => item.spec === spec && (item.status === 'pending' || ACTIVE_STATUSES.has(item.status)))) {
      return { ok: false, reason: 'duplicate' }
    }
    const item = {
      id: newId(),
      spec,
      title: extra.title || undefined,
      version: extra.version || undefined,
      registry: extra.registry || undefined,
      source: extra.source === 'market' ? 'market' : 'manual',
      status: 'pending',
      addedAt: Date.now(),
      logTail: '',
    }
    state.items.push(item)
    trimItems()
    return { ok: true, item }
  }

  function markSkipped(item, note) {
    item.status = 'skipped'
    item.note = note
    item.finishedAt = Date.now()
    item.error = undefined
    item.code = undefined
    writeStateNow()
  }

  function markFailed(item, message, code) {
    item.status = 'failed'
    item.error = message
    item.code = code
    item.finishedAt = Date.now()
    writeStateNow()
  }

  function applyResult(item, result) {
    if (!result || typeof result !== 'object') { markFailed(item, '安装器没有返回结果'); return }
    const errCode = result.error && typeof result.error.code === 'string' ? result.error.code : undefined
    if (result.application === 'applied' || result.application === 'overridden' || result.application === 'restart-required') {
      item.status = 'done'
      item.finishedAt = Date.now()
      if (typeof result.bundle === 'string') item.bundle = result.bundle
      if (typeof result.version === 'string') item.version = result.version
      if (result.application === 'restart-required') item.note = '已安装，需要重启 DSH 后生效'
      else if (result.application === 'overridden') item.note = '已安装（启用状态被现有配置覆盖）'
      else item.note = '已安装并已启用'
      if (Array.isArray(result.warnings) && result.warnings.length > 0) item.note += `（${result.warnings.length} 条提示）`
      item.error = undefined
      item.code = undefined
      item.pendingBuilds = undefined
      writeStateNow()
      return
    }
    if (result.application === 'cancelled') {
      item.status = 'cancelled'
      item.note = '已停止'
      item.finishedAt = Date.now()
      writeStateNow()
      return
    }
    const diagnostic = result.error && typeof result.error.diagnostic === 'string' ? result.error.diagnostic : ''
    const message = diagnostic || (errCode && CODE_TEXT[errCode]) || '安装失败'
    if (isAlreadyInstalled(errCode, message)) { markSkipped(item, '已安装，跳过'); return }
    if (Array.isArray(result.pendingBuilds) && result.pendingBuilds.length > 0) {
      item.status = 'blocked'
      item.pendingBuilds = result.pendingBuilds.slice()
      item.error = '需要允许包构建脚本：' + result.pendingBuilds.join(', ')
      item.code = errCode || 'build-blocked'
      item.finishedAt = Date.now()
      writeStateNow()
      return
    }
    const kind = result.packageResult && typeof result.packageResult.kind === 'string' ? result.packageResult.kind : undefined
    const hints = {
      network: '（网络不可达）',
      'not-found': '（未找到这个包）',
      'no-matching-version': '（没有匹配的版本）',
      'pnpm-missing': '（找不到 pnpm）',
      'build-blocked': '（包构建脚本被阻止）',
      'disk-full': '（磁盘空间不足）',
      permission: '（权限不足）',
      integrity: '（包校验失败）',
      timeout: '（超时）',
    }
    if (result.packageResult && typeof result.packageResult.output === 'string') {
      item.logTail = tailOf(result.packageResult.output)
    }
    markFailed(item, message + (kind && hints[kind] ? hints[kind] : ''), errCode || kind)
  }

  async function runItem(id) {
    const item = state.items.find((x) => x.id === id)
    if (!item || item.status !== 'pending') return
    const m = manager()
    if (!m || typeof m.installBundle !== 'function') {
      markFailed(item, '宿主未提供 pluginManager 服务', 'no-manager')
      return
    }
    item.startedAt = Date.now()
    item.finishedAt = undefined
    item.note = undefined
    item.error = undefined
    item.code = undefined
    item.logTail = ''
    item.progress = undefined
    item.status = 'checking'
    writeStateNow()

    let insp
    try {
      if (typeof m.inspect === 'function') insp = await m.inspect(item.spec)
    } catch (error) {
      if (disposed) return
      markFailed(item, messageOf(error), codeOf(error))
      return
    }
    if (disposed) return
    if (insp && insp.status === 'refused') {
      if (insp.problem === 'already-installed') { markSkipped(item, '已安装，跳过'); return }
      const label = PROBLEM_TEXT[insp.problem] || '无法安装'
      markFailed(item, `${label}${insp.reason ? '：' + insp.reason : ''}`, 'inspect/' + insp.problem)
      return
    }
    if (insp && insp.status === 'accepted') {
      if (typeof insp.name === 'string' && insp.name && !item.title) item.title = insp.name
      if (typeof insp.version === 'string' && insp.version) item.version = insp.version
      if (insp.bundle === false) {
        markFailed(item, '这个包不是 DSH 插件包（package.json 没有声明 dsh.bundle）', 'not-bundle')
        return
      }
    }

    item.status = 'installing'
    item.requestId = randomUUID()
    item.progress = { pct: 10, detail: '开始安装', at: Date.now() }
    writeStateNow()

    const options = { requestId: item.requestId }
    if (typeof item.registry === 'string' && item.registry) options.registry = item.registry
    if (item.approveBuilds && Array.isArray(item.pendingBuilds) && item.pendingBuilds.length > 0) {
      options.approvedBuilds = item.pendingBuilds.slice()
      item.approveBuilds = false
    }
    try {
      const result = await m.installBundle(item.spec, options)
      if (item.status === 'checking' || item.status === 'installing' || item.status === 'applying' || item.status === 'pending') {
        applyResult(item, result)
      }
    } catch (error) {
      if (item.status === 'done' || item.status === 'skipped' || item.status === 'failed' || item.status === 'cancelled' || item.status === 'blocked') return
      const code = codeOf(error)
      const message = messageOf(error)
      if (isAlreadyInstalled(code, message)) markSkipped(item, '已安装，跳过')
      else markFailed(item, (code && CODE_TEXT[code] && message === code ? CODE_TEXT[code] : message), code)
    }
  }

  function schedulePump(delay = 0) {
    if (disposed) return
    if (pumpTimer) return
    pumpTimer = setTimeout(() => { pumpTimer = null; void pump() }, delay)
    pumpTimer.unref?.()
  }

  async function pump() {
    if (disposed || loopRunning) return
    loopRunning = true
    try {
      while (!disposed) {
        if (state.paused) break
        const next = state.items.find((item) => item.status === 'pending')
        if (!next) break
        await runItem(next.id)
      }
    } catch (error) {
      logger?.warn?.('dsh-install-queue: 队列 worker 异常', error)
    } finally {
      loopRunning = false
      if (!disposed && !state.paused && state.items.some((item) => item.status === 'pending')) schedulePump(0)
    }
  }

  async function resolveMarketSpec(name) {
    let spec = name
    let title
    let version
    let registry
    let pm
    try { pm = ctx.get('pluginMarket') } catch { pm = undefined }
    if (pm && typeof pm.listIndexes === 'function' && typeof pm.entry === 'function') {
      let indexes = []
      try { indexes = await pm.listIndexes() } catch { indexes = [] }
      for (const ix of Array.isArray(indexes) ? indexes : []) {
        if (!ix || typeof ix.url !== 'string' || ix.error) continue
        try {
          const entry = await pm.entry(ix.url, name)
          if (!entry) continue
          const versions = Array.isArray(entry.versions) ? entry.versions : []
          const chosen = versions.find((v) => v && v.version === entry.defaultVersion) || versions[0]
          const install = chosen && chosen.install
          if (install && typeof install.spec === 'string' && install.spec) {
            spec = install.spec
            if (typeof install.registry === 'string' && install.registry) registry = install.registry
            title = localizedText(entry.title) || name
            version = typeof chosen.version === 'string' ? chosen.version : undefined
            break
          }
        } catch {}
      }
    }
    return { spec, title, version, registry }
  }

  function publicState() {
    const m = manager()
    return {
      ...state,
      loopRunning,
      managerAvailable: !!(m && typeof m.installBundle === 'function'),
      profileDir: stateDir,
    }
  }

  // ── HTTP handlers ─────────────────────────────────────────────────────

  async function handleState(req, res) {
    if (req.method !== 'GET') { sendJson(res, 405, { ok: false, error: 'method not allowed' }); return }
    sendJson(res, 200, { ok: true, state: publicState() })
  }

  async function handleEnqueue(req, res) {
    if (req.method !== 'POST') { sendJson(res, 405, { ok: false, error: 'method not allowed' }); return }
    let body
    try { body = await readJsonBody(req) } catch (error) { sendJson(res, error.status || 400, { ok: false, error: messageOf(error) }); return }

    const skipped = []
    let added = 0
    const candidates = []

    if (body && body.market && typeof body.market.name === 'string' && body.market.name.trim()) {
      const name = body.market.name.trim().slice(0, MAX_SPEC_LENGTH)
      const resolved = await resolveMarketSpec(name)
      candidates.push({
        spec: resolved.spec,
        title: resolved.title || (typeof body.market.title === 'string' ? body.market.title : undefined) || name,
        version: resolved.version,
        registry: resolved.registry,
        source: 'market',
      })
    } else {
      let specs = []
      if (Array.isArray(body && body.specs)) specs = body.specs.filter((x) => typeof x === 'string')
      else if (typeof (body && body.text) === 'string') specs = parseSpecLines(body.text)
      else if (typeof (body && body.spec) === 'string') specs = [body.spec]
      for (const raw of specs.slice(0, MAX_SPECS_PER_ADD)) candidates.push({ spec: raw, source: 'manual' })
    }

    if (candidates.length === 0) { sendJson(res, 400, { ok: false, error: '没有可加入队列的插件' }); return }

    for (const c of candidates) {
      const res1 = addSpec(c.spec, c)
      if (res1.ok) added += 1
      else skipped.push({ spec: c.spec, reason: res1.reason })
    }
    writeStateNow()
    if (added > 0) schedulePump(0)
    sendJson(res, 200, { ok: true, added, skipped, state: publicState() })
  }

  async function handleAction(req, res) {
    if (req.method !== 'POST') { sendJson(res, 405, { ok: false, error: 'method not allowed' }); return }
    let body
    try { body = await readJsonBody(req) } catch (error) { sendJson(res, error.status || 400, { ok: false, error: messageOf(error) }); return }
    const action = body && typeof body.action === 'string' ? body.action : ''
    const id = body && typeof body.id === 'string' ? body.id : ''
    const find = () => state.items.find((item) => item.id === id)

    switch (action) {
      case 'pause':
        state.paused = true
        writeStateNow()
        break
      case 'resume':
        state.paused = false
        writeStateNow()
        schedulePump(0)
        break
      case 'clear-finished':
        state.items = state.items.filter((item) => item.status === 'pending' || ACTIVE_STATUSES.has(item.status))
        writeStateNow()
        break
      case 'remove': {
        const item = find()
        if (!item) { sendJson(res, 404, { ok: false, error: '队列项不存在' }); return }
        if (item.status === 'pending' || ACTIVE_STATUSES.has(item.status)) { sendJson(res, 409, { ok: false, error: '正在排队或安装的任务请先取消' }); return }
        state.items = state.items.filter((x) => x.id !== id)
        writeStateNow()
        break
      }
      case 'cancel': {
        const item = find()
        if (!item) { sendJson(res, 404, { ok: false, error: '队列项不存在' }); return }
        if (item.status === 'pending') {
          item.status = 'cancelled'
          item.note = '已取消'
          item.finishedAt = Date.now()
          writeStateNow()
        } else if (ACTIVE_STATUSES.has(item.status)) {
          const m = manager()
          if (m && typeof m.cancelInstall === 'function' && item.requestId) {
            try { await m.cancelInstall(item.requestId) } catch (error) { sendJson(res, 500, { ok: false, error: messageOf(error), state: publicState() }); return }
          }
          writeStateNow()
        }
        break
      }
      case 'stop-all': {
        state.paused = true
        for (const item of state.items) {
          if (item.status === 'pending') {
            item.status = 'cancelled'
            item.note = '已取消'
            item.finishedAt = Date.now()
          }
        }
        const active = state.items.find((item) => ACTIVE_STATUSES.has(item.status))
        if (active) {
          const m = manager()
          if (m && typeof m.cancelInstall === 'function' && active.requestId) {
            try { await m.cancelInstall(active.requestId) } catch {}
          }
        }
        writeStateNow()
        break
      }
      case 'retry': {
        const item = find()
        if (!item) { sendJson(res, 404, { ok: false, error: '队列项不存在' }); return }
        if (ACTIVE_STATUSES.has(item.status) || item.status === 'pending') { sendJson(res, 409, { ok: false, error: '任务正在进行中' }); return }
        if (item.status === 'done' || item.status === 'skipped') { sendJson(res, 409, { ok: false, error: '这个插件已经安装好了，无需重试' }); return }
        // The same spec may already be re-queued by a second click from another tab; never double-run it.
        if (state.items.some((x) => x !== item && x.spec === item.spec && (x.status === 'pending' || ACTIVE_STATUSES.has(x.status)))) {
          // Another row of the same spec is already queued/running (e.g. a repeated click
          // in another window). Retire the stale row and let the live one keep working.
          item.status = 'skipped'
          item.note = '相同插件已在队列中（以进行中的任务为准）'
          item.finishedAt = Date.now()
          item.error = undefined
          item.code = undefined
          writeStateNow()
          sendJson(res, 200, { ok: true, deduplicated: true, itemId: state.items.find((x) => x !== item && x.spec === item.spec && (x.status === 'pending' || ACTIVE_STATUSES.has(x.status))).id, state: publicState() }); return
        }
        if (item.status === 'blocked' && Array.isArray(item.pendingBuilds) && item.pendingBuilds.length > 0) {
          // A build-script block cannot pass without an explicit approval; approveBuilds in the request carries it.
          item.approveBuilds = body && body.approveBuilds === true
        } else {
          item.approveBuilds = false
        }
        item.status = 'pending'
        item.note = '已重新加入队列'
        item.error = undefined
        item.code = undefined
        item.logTail = ''
        item.progress = undefined
        item.startedAt = undefined
        item.finishedAt = undefined
        item.requestId = undefined
        item.retryCount = (typeof item.retryCount === 'number' && item.retryCount > 0 ? item.retryCount : 0) + 1
        state.paused = false
        writeStateNow()
        schedulePump(0)
        break
      }
      default:
        sendJson(res, 400, { ok: false, error: '未知操作：' + action })
        return
    }
    sendJson(res, 200, { ok: true, state: publicState() })
  }

  function isRetryable(item) {
    return item && (item.status === 'failed' || item.status === 'blocked' || item.status === 'cancelled')
  }

  async function handleRetryAll(req, res) {
    if (req.method !== 'POST') { sendJson(res, 405, { ok: false, error: 'method not allowed' }); return }
    let body
    try { body = await readJsonBody(req) } catch (error) { sendJson(res, error.status || 400, { ok: false, error: messageOf(error) }); return }
    let requeued = 0
    let skipped = 0
    for (const item of state.items) {
      if (!isRetryable(item)) { skipped += 1; continue }
      if (state.items.some((x) => x !== item && x.spec === item.spec && (x.status === 'pending' || ACTIVE_STATUSES.has(x.status)))) { skipped += 1; continue }
      if (item.status === 'blocked' && body && body.approveBuilds === true) item.approveBuilds = true
      else item.approveBuilds = false
      item.status = 'pending'
      item.note = '已重新加入队列'
      item.error = undefined
      item.code = undefined
      item.logTail = ''
      item.progress = undefined
      item.startedAt = undefined
      item.finishedAt = undefined
      item.requestId = undefined
      item.retryCount = (typeof item.retryCount === 'number' && item.retryCount > 0 ? item.retryCount : 0) + 1
      requeued += 1
    }
    if (requeued > 0) {
      state.paused = false
      writeStateNow()
      schedulePump(0)
    }
    sendJson(res, 200, { ok: true, requeued, skipped, state: publicState() })
  }

  // ── Mount ─────────────────────────────────────────────────────────────

  setupPaths()
  loadState()

  ctx.effect(() => {
    const routes = [
      ctx.webServer.register({ kind: 'exact', path: STATE_ROUTE, handler: handleState }),
      ctx.webServer.register({ kind: 'exact', path: ENQUEUE_ROUTE, handler: handleEnqueue }),
      ctx.webServer.register({ kind: 'exact', path: ACTION_ROUTE, handler: handleAction }),
      ctx.webServer.register({ kind: 'exact', path: BASE + '/retry-all', handler: handleRetryAll }),
    ]
    return () => { for (const dispose of routes) { try { if (typeof dispose === 'function') dispose() } catch {} } }
  }, 'dsh-install-queue: http api')

  ctx.effect(() => {
    const disposers = []
    if (typeof ctx.on === 'function') {
      const offLog = ctx.on('plugin-manager/install-log', (chunk) => {
        if (!chunk || typeof chunk.requestId !== 'string') return
        const item = state.items.find((x) => x.requestId === chunk.requestId)
        if (!item || !ACTIVE_STATUSES.has(item.status)) return
        if (typeof chunk.text === 'string' && chunk.text) {
          item.logTail = tailOf((item.logTail || '') + chunk.text)
          const line = lastProgressLine(chunk.text)
          if (line) item.progress = line
          queueSave()
        }
      })
      if (typeof offLog === 'function') disposers.push(offLog)
      const offState = ctx.on('plugin-manager/install-state', (progress) => {
        if (!progress || typeof progress.requestId !== 'string') return
        const item = state.items.find((x) => x.requestId === progress.requestId)
        if (!item || !ACTIVE_STATUSES.has(item.status)) return
        if (progress.phase === 'applying' && item.status !== 'applying') {
          item.status = 'applying'
          item.progress = { pct: 95, detail: '应用变更', at: Date.now() }
          writeStateNow()
        } else if (progress.phase === 'cancelling') {
          item.progress = { pct: item.progress && typeof item.progress.pct === 'number' ? item.progress.pct : 10, detail: '正在取消', at: Date.now() }
          writeStateNow()
        }
      })
      if (typeof offState === 'function') disposers.push(offState)
    }
    return () => { for (const dispose of disposers) { try { dispose() } catch {} } }
  }, 'dsh-install-queue: install progress')

  // Resume unfinished items shortly after the Host comes up (HMR picks the queue up too).
  if (!state.paused && state.items.some((item) => item.status === 'pending')) schedulePump(1500)

  ctx.effect(() => () => {
    disposed = true
    if (pumpTimer) { clearTimeout(pumpTimer); pumpTimer = null }
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null }
    try { writeStateNow() } catch {}
  }, 'dsh-install-queue: lifecycle')

  logger?.info?.('dsh-install-queue: 已挂载（' + state.items.length + ' 项队列）')
}