/**
 * dsh-install-queue — Client half.
 *
 * Provides the right-sidebar "安装队列" tab (registered through
 * sidebarRightTabs + the keyed sidebar.right.pane.tab slot), plus a docked
 * queue panel on the Plugins > 插件市场 / 发现 pages where the built-in
 * session-bound right sidebar is hidden. The queue state lives in the Host;
 * this client only polls /dsh-install-queue and posts retry actions.
 */
;(function () {
  'use strict'

  window.__ModuleLoader__.load({
    id: 'dsh-install-queue',
    factory: function (require) {
      var React = require('react')
      var h = React.createElement
      var useState = React.useState
      var useEffect = React.useEffect
      var useRef = React.useRef

      var NAME = 'dsh-install-queue'
      var API_BASE = 'dsh-install-queue'

      // ── HTTP helpers ────────────────────────────────────────────────
      function apiUrl(path) {
        var relative = API_BASE + '/' + String(path).replace(/^\/+/, '')
        if (typeof document === 'undefined') return '/' + relative
        try { return new URL(relative, document.baseURI).pathname } catch (e) { return '/' + relative }
      }

      function getState() {
        return fetch(apiUrl('state'), { cache: 'no-store' }).then(function (r) { return r.json() })
      }

      function postJson(path, payload) {
        return fetch(apiUrl(path), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload || {}),
        }).then(function (r) { return r.json() })
      }

      // ── Styles ──────────────────────────────────────────────────────
      var CSS = [
        '.dsh-iq-opt{display:inline-flex;align-items:center;gap:4px;font-size:11px;opacity:.75;white-space:nowrap;cursor:pointer}',
        '.dsh-iq-opt input{margin:0}',
        '.dsh-iq-task{display:flex;flex-direction:column;gap:5px;padding:8px 10px;border-radius:9px;border:1px solid rgba(128,128,128,.22)}',
        '.dsh-iq-task.installing,.dsh-iq-task.checking,.dsh-iq-task.applying{border-color:rgba(134,239,172,.4)}',
        '.dsh-iq-task.done{border-color:rgba(22,163,74,.35)}',
        '.dsh-iq-task.failed{border-color:rgba(220,38,38,.35)}',
        '.dsh-iq-task.cancelled,.dsh-iq-task.blocked,.dsh-iq-task.warn{border-color:rgba(217,119,6,.45)}',
        '.dsh-iq-task-top{display:flex;align-items:center;gap:8px;min-width:0}',
        '.dsh-iq-copy{margin-left:auto;padding:1px 7px;border-radius:6px;border:1px solid rgba(134,239,172,.45);background:rgba(134,239,172,.08);color:#86efac;font:inherit;font-size:11px;font-weight:600;cursor:pointer;white-space:nowrap}',
        '.dsh-iq-copy:hover{background:rgba(134,239,172,.2)}',
        '.dsh-iq-task-bar{display:flex;flex-direction:column;gap:3px}',
        '.dsh-iq-task-detail{font-size:11px;opacity:.6;word-break:break-all}',
        '.dsh-iq-time{font-size:11px;opacity:.55;font-variant-numeric:tabular-nums}',
        '.dsh-iq-task-log{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:10.5px;line-height:1.4;white-space:pre-wrap;word-break:break-all;opacity:.65;max-height:34px;overflow:hidden;cursor:zoom-in;background:rgba(0,0,0,.18);border-radius:6px;padding:4px 6px}',
        '.dsh-iq-task-log.open{max-height:180px;overflow:auto;cursor:zoom-out;opacity:.85}',
        '.dsh-iq-prog{position:relative;height:14px;border-radius:7px;background:rgba(128,128,128,.18);overflow:hidden}',
        '.dsh-iq-prog-fill{height:100%;border-radius:7px;background:#86efac;transition:width .35s ease}',
        '.dsh-iq-prog.ok .dsh-iq-prog-fill{background:#16a34a}',
        '.dsh-iq-prog.err .dsh-iq-prog-fill{background:#dc2626}',
        '.dsh-iq-prog.warn .dsh-iq-prog-fill{background:linear-gradient(90deg,rgba(217,119,6,.5),#d97706)}',
        '.dsh-iq-prog.idle .dsh-iq-prog-fill{background:#9ca3af}',
        '.dsh-iq-prog.run .dsh-iq-prog-fill{background:linear-gradient(90deg,rgba(134,239,172,.55),#86efac)}',
        '.dsh-iq-prog-brand{position:absolute;inset:0;background:linear-gradient(90deg,transparent,rgba(134,239,172,.35),transparent);background-size:200% 100%;animation:dsh-iq-shimmer 1.2s linear infinite}',
        '.dsh-iq-prog-label{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:10px;font-weight:700;color:rgba(0,0,0,.55)}',
        '@keyframes dsh-iq-shimmer{from{background-position:200% 0}to{background-position:-200% 0}}',
        '.dsh-iq-clear{align-self:flex-end}',
        '.dsh-iq-btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;border-radius:8px;padding:5px 12px;font:inherit;font-size:12.5px;font-weight:600;cursor:pointer;border:1px solid rgba(128,128,128,.35);background:transparent;color:inherit;white-space:nowrap;transition:filter .12s,opacity .12s}',
        '.dsh-iq-btn:hover{filter:brightness(1.08)}',
        '.dsh-iq-btn:disabled{opacity:.45;cursor:default;filter:none}',
        '.dsh-iq-btn:focus-visible{outline:2px solid #86efac;outline-offset:1px}',
        '.dsh-iq-btn.primary{background:#86efac;border-color:#86efac;color:#052e16}',
        '.dsh-iq-btn.sm{padding:2px 9px;font-size:12px;font-weight:500;border-radius:6px}',
        '.dsh-iq-btn.danger{color:#e05a5a;border-color:rgba(224,90,90,.45)}',
        '.dsh-iq-btn.ghost{border-color:transparent;opacity:.75}',
        '.dsh-iq-list{display:flex;flex-direction:column;gap:8px}',
        '.dsh-iq-idx{flex:none;width:24px;height:24px;border-radius:7px;display:flex;align-items:center;justify-content:center;font-size:11.5px;font-weight:700;background:rgba(128,128,128,.16);opacity:.8}',
        '.dsh-iq-spec{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12.5px;font-weight:600;word-break:break-all}',
        '.dsh-iq-err{font-size:12px;color:#e05a5a;word-break:break-word}',
        '.dsh-iq-err.warn{color:#d97706}',
        '.dsh-iq-note{font-size:12px;opacity:.75;word-break:break-word}',
        '.dsh-iq-note.ok{color:#16a34a;opacity:1}',
        '.dsh-iq-note.warn{color:#d97706;opacity:1}',
        '.dsh-iq-tag{display:inline-block;padding:1px 8px;border-radius:999px;font-size:11px;font-weight:600;white-space:nowrap;background:rgba(128,128,128,.16)}',
        '.dsh-iq-tag.blue{background:rgba(59,130,246,.16);color:#3b82f6}',
        '.dsh-iq-tag.green{background:rgba(22,163,74,.16);color:#16a34a}',
        '.dsh-iq-tag.red{background:rgba(220,38,38,.14);color:#dc2626}',
        '.dsh-iq-tag.amber{background:rgba(217,119,6,.16);color:#d97706}',
        '.dsh-iq-empty{border:1px dashed rgba(128,128,128,.35);border-radius:10px;padding:22px 16px;text-align:center;font-size:12.5px;opacity:.6}',
        '.dsh-iq-page{flex:1;min-height:0;overflow-y:auto;box-sizing:border-box;padding:28px clamp(20px,4vw,48px) 56px;color:inherit}',
        '.dsh-iq-page-inner{width:100%;max-width:920px;margin:0 auto;display:flex;flex-direction:column;gap:16px}',
        '.dsh-iq-page-head{display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:12px}',
        '.dsh-iq-page-title{margin:0;font-size:22px;font-weight:600;line-height:1.3;color:inherit}',
        '.dsh-iq-page-sub{margin:4px 0 0;font-size:12.5px;opacity:.6}',
        '.dsh-iq-page-sum{display:flex;flex-wrap:wrap;gap:8px;font-size:12px;opacity:.85}',
        '.dsh-iq-chip{padding:3px 10px;border-radius:999px;background:rgba(128,128,128,.14)}',
        '.dsh-iq-page .dsh-iq-task{padding:12px 14px;border-radius:12px;gap:7px}',
        '.dsh-iq-page .dsh-iq-idx{width:28px;height:28px;font-size:12px}',
        '.dsh-iq-page .dsh-iq-spec{font-size:13.5px}',
        '.dsh-iq-page .dsh-iq-prog{height:16px;border-radius:8px}',
        '.dsh-iq-page .dsh-iq-task-log{max-height:42px;font-size:11px}',
        '.dsh-iq-page .dsh-iq-task-log.open{max-height:240px}',
        '.dsh-iq-page .dsh-iq-list{gap:10px}',
        '.dsh-iq-page .dsh-iq-empty{padding:40px 20px;font-size:13px}',
        '.dsh-iq-page .dsh-iq-opt{font-size:12px}',
        '.dsh-iq-right{display:flex;flex-direction:column;min-height:0;height:100%;overflow:hidden;box-sizing:border-box;padding:12px 12px 10px;color:inherit;gap:10px}',
        '.dsh-iq-right .dsh-iq-page-inner{max-width:none;gap:10px;flex:1;min-height:0;height:100%;overflow:hidden}',
        '.dsh-iq-right .dsh-iq-page-title{font-size:15px;font-weight:600}',
        '.dsh-iq-right .dsh-iq-page-sub{font-size:11.5px;line-height:1.45}',
        '.dsh-iq-right .dsh-iq-page-head{align-items:flex-start;gap:8px}',
        '.dsh-iq-right .dsh-iq-page .dsh-iq-task,.dsh-iq-right .dsh-iq-task{padding:9px 10px;border-radius:10px;gap:6px}',
        '.dsh-iq-right .dsh-iq-task-top{flex-wrap:wrap;row-gap:4px}',
        '.dsh-iq-right .dsh-iq-spec{font-size:12px;flex:1 1 90px;min-width:0;overflow-wrap:anywhere}',
        '.dsh-iq-right .dsh-iq-idx{width:22px;height:22px;font-size:11px;border-radius:6px}',
        '.dsh-iq-right .dsh-iq-prog{height:14px;border-radius:7px}',
        '.dsh-iq-right .dsh-iq-task-log{max-height:34px;font-size:10.5px}',
        '.dsh-iq-right .dsh-iq-task-log.open{max-height:160px}',
        '.dsh-iq-right .dsh-iq-empty{padding:24px 14px;font-size:12px}',
        '.dsh-iq-right .dsh-iq-page-sum{gap:6px;font-size:11.5px}',
        '.dsh-iq-right .dsh-iq-chip{padding:2px 8px}',
        '.dsh-iq-right .dsh-iq-copy{font-size:10.5px;padding:1px 6px}',
        '.dsh-iq-right .dsh-iq-tag{font-size:10.5px;padding:1px 7px}',
        '.dsh-iq-right .dsh-iq-time{font-size:10.5px}',
        '.dsh-iq-right .dsh-iq-retry{font-size:11px;padding:2px 8px;border-radius:6px}',
        '.dsh-iq-actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center}',
        '.dsh-iq-actions .dsh-iq-btn.primary{background:rgba(134,239,172,.9);border-color:transparent;color:#052e16}',
        '.dsh-iq-retry{border:1px solid rgba(134,239,172,.55);background:rgba(134,239,172,.10);color:#86efac;font:inherit;font-size:11px;font-weight:600;border-radius:7px;padding:2px 9px;cursor:pointer;white-space:nowrap}',
        '.dsh-iq-retry:hover{background:rgba(134,239,172,.2)}',
        '.dsh-iq-retry:disabled{opacity:.45;cursor:default}',
        '.dsh-iq-retry-all{margin-left:auto}',
        '.dsh-iq-task-top .dsh-iq-retry:first-of-type{margin-left:auto}',
        '.dsh-iq-right .dsh-iq-retry-all{margin-left:0}',
        '.dsh-iq-dock{position:fixed;top:var(--dsh-frame-chrome-top,0px);right:0;bottom:0;z-index:40;width:420px;max-width:60vw;min-width:300px;display:flex;flex-direction:column;background:var(--dsw-alias-bg-base,var(--dsh-surface,#1e1e1e));border-left:1px solid var(--dsw-alias-border-l3,rgba(128,128,128,.28));box-shadow:-10px 0 28px rgba(0,0,0,.16);color:var(--dsw-alias-label-primary,inherit)}',
        '.dsh-iq-dock-inner{display:flex;flex-direction:column;min-height:0;height:100%;flex:1}',
        '.dsh-iq-dock-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex:none;padding:8px 12px 8px 14px;border-bottom:1px solid var(--dsw-alias-border-l3,rgba(128,128,128,.28));font-size:13px;font-weight:600}',
        '.dsh-iq-dock-close{border:0;background:transparent;color:inherit;opacity:.65;cursor:pointer;font:inherit;font-size:12px;padding:2px 6px;border-radius:6px}',
        '.dsh-iq-dock-close:hover{opacity:1;background:rgba(128,128,128,.16)}',
        '.dsh-iq-dock > .dsh-iq-right{flex:1;height:auto;min-height:0;overflow:auto}',
        '.dsh-iq-dock-reopen{position:fixed;right:14px;bottom:18px;z-index:41;border:1px solid rgba(134,239,172,.55);background:var(--dsw-alias-bg-base,#1e1e1e);color:#86efac;border-radius:999px;padding:6px 12px;font:inherit;font-size:12px;font-weight:600;cursor:pointer;box-shadow:0 4px 14px rgba(0,0,0,.25)}',
        '.dsh-iq-dock-resize{position:absolute;left:-3px;top:0;bottom:0;width:6px;cursor:col-resize;z-index:2;touch-action:none}',
        '.dsh-iq-dock-resize::after{content:"";position:absolute;left:2px;top:50%;width:2px;height:34px;margin-top:-17px;border-radius:1px;background:rgba(128,128,128,.45);opacity:.55;transition:opacity .12s,background .12s}',
        '.dsh-iq-dock-resize:hover::after,.dsh-iq-dock-resize:focus-visible::after,.dsh-iq-dock-resizing .dsh-iq-dock-resize::after{opacity:1;background:#86efac}',
        '.dsh-iq-dock-resize:focus-visible{outline:none}',
        'body.dsh-iq-dock-resizing{cursor:col-resize!important;user-select:none!important}',
        'body.dsh-iq-dock-resizing *{cursor:col-resize!important;user-select:none!important}',
        '[data-global-panel]{box-sizing:border-box;padding-right:var(--dsh-iq-dock-w,0px);transition:padding-right .16s ease}',
        'body.dsh-iq-dock-resizing [data-global-panel]{transition:none}',
        '.dsh-iq-cancel{margin-left:auto;padding:1px 7px;border-radius:6px;border:1px solid rgba(220,38,38,.45);background:rgba(220,38,38,.08);color:#e05a5a;font:inherit;font-size:11px;font-weight:600;cursor:pointer;white-space:nowrap}',
        '.dsh-iq-cancel:hover{background:rgba(220,38,38,.18)}',
        '.dsh-iq-cancel:disabled{opacity:.5;cursor:default}',
        '.dsh-iq-right .dsh-iq-cancel{font-size:10.5px;padding:1px 6px}',
        '.dsh-iq-page-top{flex:none;display:flex;flex-direction:column;gap:8px;min-height:0}',
        '.dsh-iq-page-body{flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain;display:flex;flex-direction:column;gap:10px;padding-right:3px}',
        '.dsh-iq-page-foot{flex:none;display:flex;align-items:center;justify-content:space-between;gap:8px;padding-top:8px;border-top:1px solid rgba(128,128,128,.2)}',
        '.dsh-iq-foot-note{font-size:11px;opacity:.55;min-width:0;overflow-wrap:anywhere}',
        '.dsh-iq-page-foot .dsh-iq-clear{align-self:auto;flex:none}',
        '.dsh-iq-page-body .dsh-iq-empty{margin-top:0}',
      ].join('\n')

      function ensureStyles() {
        if (typeof document === 'undefined') return
        var style = document.getElementById('dsh-iq-style')
        if (!style) {
          style = document.createElement('style')
          style.id = 'dsh-iq-style'
          ;(document.head || document.documentElement).appendChild(style)
        }
        // HMR re-applies the plugin without reloading the page; always refresh
        // the stylesheet so CSS changes take effect too (not only new JS).
        if (style.textContent !== CSS) style.textContent = CSS
      }

      // ── Status vocabulary ───────────────────────────────────────────
      var STATUS_META = {
        pending: { label: '等待中', cls: '' },
        checking: { label: '检查中', cls: 'blue' },
        installing: { label: '安装中', cls: 'blue' },
        applying: { label: '应用变更', cls: 'blue' },
        done: { label: '已完成', cls: 'green' },
        skipped: { label: '已安装', cls: 'green' },
        failed: { label: '失败', cls: 'red' },
        blocked: { label: '需允许脚本', cls: 'amber' },
        cancelled: { label: '已中断', cls: 'amber' },
      }

      function isActive(status) {
        return status === 'checking' || status === 'installing' || status === 'applying'
      }

      var NETWORK_CODES = /^(network|no-manager|timeout|not-found|pnpm-missing|permission|disk-full|502|503)$/i
      var CONNECTION_TEXT = /econn|enotfound|eai_again|fetch failed|network|unreachable|连接|网络|socket|timed?out|timeout|aborted|502|503|bad gateway|service unavailable/i
      var INTERRUPT_TEXT = /cancel|cancell|abort|interrupt|中断|stopped/i

      function codeOf(item) {
        return String((item && (item.code || (item.error && item.error.code))) || '').toLowerCase()
      }
      function isConnectionIssue(item) {
        if (!item) return false
        if (NETWORK_CODES.test(codeOf(item))) return true
        return CONNECTION_TEXT.test(String(item.error || ''))
      }
      function isInterrupted(item) {
        if (!item) return false
        if (item.status === 'cancelled') return true
        return INTERRUPT_TEXT.test(codeOf(item)) || INTERRUPT_TEXT.test(String(item.error || ''))
      }
      function isWarning(item) {
        if (!item) return false
        if (item.status === 'blocked' || item.status === 'cancelled') return true
        if (isConnectionIssue(item) || isInterrupted(item)) return true
        return item.status === 'pending' && /中断/.test(String(item.note || ''))
      }
      function buildPackageName(raw) {
        var text = String(raw || '').trim()
        if (!text) return ''
        var at = text.indexOf('@http')
        if (at < 0) at = text.indexOf('@git+')
        if (at > 0) text = text.slice(0, at)
        return text
      }
      function isRetryable(item) {
        if (!item) return false
        return item.status === 'failed' || item.status === 'blocked' || item.status === 'cancelled'
      }
      function isCancellable(item) {
        if (!item) return false
        return item.status === 'pending' || isActive(item.status)
      }
      function toneOf(item, live) {
        if (!item) return 'idle'
        if (item.status === 'done' || item.status === 'skipped') return 'ok'
        if (isWarning(item)) return 'warn'
        if (item.status === 'failed') return 'err'
        if (live || item.status === 'pending') return 'run'
        return 'idle'
      }

      function fmtTime(ts) {
        if (!ts) return ''
        try {
          var d = new Date(ts)
          var p = function (n) { return (n < 10 ? '0' : '') + n }
          return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds())
        } catch (e) { return '' }
      }

      // ── Discover page: the official install dialog's 「安装」 enqueues silently ──
      var INSTALL_LABELS = ['安装', 'Install', 'インストール', 'Instalar', 'Installer', 'Installieren', 'Установить']
      var CANCEL_LABELS = ['取消', 'Cancel', 'キャンセル', 'Annuler', 'Abbrechen', 'Отмена']
      var pendingEntry = null

      function isInstallButton(btn) {
        if (!btn || btn.tagName !== 'BUTTON') return false
        var text = (btn.textContent || '').trim()
        for (var i = 0; i < INSTALL_LABELS.length; i += 1) {
          if (text === INSTALL_LABELS[i]) return true
        }
        var label = btn.getAttribute('aria-label') || ''
        for (var j = 0; j < INSTALL_LABELS.length; j += 1) {
          if (label.indexOf(INSTALL_LABELS[j]) === 0) return true
        }
        return false
      }

      function marketNameOf(btn) {
        var el = typeof btn.closest === 'function' ? btn.closest('li[data-market-entry]') : null
        if (el) return el.getAttribute('data-market-entry') || ''
        el = typeof btn.closest === 'function' ? btn.closest('[data-market-detail]') : null
        if (el) return el.getAttribute('data-market-detail') || ''
        return ''
      }

      function decorateDiscover() {
        if (typeof document === 'undefined') return
        var buttons = document.querySelectorAll('li[data-market-entry] button, [data-market-detail] button')
        for (var i = 0; i < buttons.length; i += 1) {
          var btn = buttons[i]
          if (btn.getAttribute('data-dsh-iq-install') === '1') continue
          if (!isInstallButton(btn)) continue
          btn.setAttribute('data-dsh-iq-install', '1')
          if (!btn.title) btn.title = '打开详情后，确认安装将加入右侧安装队列'
        }
      }

      function isInstallDialog(dialog) {
        if (!dialog) return false
        var label = dialog.getAttribute('aria-label') || ''
        for (var i = 0; i < INSTALL_LABELS.length; i += 1) {
          if (label.indexOf(INSTALL_LABELS[i]) >= 0) return true
        }
        return false
      }

      function nameFromDialog(dialog) {
        if (!dialog) return ''
        var codes = dialog.querySelectorAll('code')
        for (var i = 0; i < codes.length; i += 1) {
          var text = (codes[i].textContent || '').trim()
          var m = text.match(/^((?:@[\w.-]+\/)?[\w.-]+)@\d/)
          if (m) return m[1]
        }
        return ''
      }

      function closeDialog(dialog) {
        if (!dialog) return
        var buttons = dialog.querySelectorAll('button')
        for (var i = 0; i < buttons.length; i += 1) {
          var text = (buttons[i].textContent || '').trim()
          for (var j = 0; j < CANCEL_LABELS.length; j += 1) {
            if (text === CANCEL_LABELS[j]) { buttons[i].click(); return }
          }
        }
        var close = dialog.querySelector('button[aria-label]')
        if (close) close.click()
      }

      function flashButton(btn) {
        if (!btn) return
        var original = btn.textContent
        btn.setAttribute('data-dsh-iq-busy', '1')
        btn.textContent = '加入队列…'
        setTimeout(function () { btn.textContent = original; btn.removeAttribute('data-dsh-iq-busy') }, 1200)
      }

      function enqueueFromDialog(btn, dialog) {
        var entry = pendingEntry || { name: nameFromDialog(dialog) }
        var name = entry.name || ''
        if (!name) return
        pendingEntry = null
        flashButton(btn)
        postJson('enqueue', { market: { name: name, title: entry.title || name } }).then(function (res) {
          closeDialog(dialog)
          if (!res || !res.ok) console.warn('[dsh-install-queue] 加入队列失败：' + ((res && res.error) || '未知错误'))
        }).catch(function (e) {
          closeDialog(dialog)
          console.warn('[dsh-install-queue] 加入队列失败：' + String((e && e.message) || e))
        })
      }

      // The floating install-queue button was removed; this ONLY intercepts the
      // official dialog's final 「安装」 click and pushes the plugin to the Host
      // queue. The queue itself is visible in the right sidebar/dock.
      function installDiscoverDecorator() {
        if (typeof document === 'undefined' || typeof MutationObserver !== 'function') return function () {}
        var pending = false
        var timer = null
        function schedule() {
          if (pending) return
          pending = true
          timer = setTimeout(function () {
            pending = false
            timer = null
            try { decorateDiscover() } catch (e) {}
          }, 80)
        }
        function onClick(ev) {
          var target = ev.target
          var btn = target && typeof target.closest === 'function' ? target.closest('button') : null
          if (!btn || !isInstallButton(btn)) return
          var dialog = typeof btn.closest === 'function' ? btn.closest('[role="dialog"][aria-modal="true"]') : null
          if (dialog && isInstallDialog(dialog)) {
            ev.preventDefault()
            ev.stopPropagation()
            if (typeof ev.stopImmediatePropagation === 'function') ev.stopImmediatePropagation()
            if (btn.getAttribute('data-dsh-iq-busy') === '1') return
            enqueueFromDialog(btn, dialog)
            return
          }
          var name = marketNameOf(btn)
          if (name) pendingEntry = { name: name, title: name }
        }
        var observer = new MutationObserver(schedule)
        if (document.body) observer.observe(document.body, { childList: true, subtree: true })
        else document.addEventListener('DOMContentLoaded', function () { observer.observe(document.body, { childList: true, subtree: true }); schedule() }, { once: true })
        document.addEventListener('click', onClick, true)
        schedule()
        return function () {
          observer.disconnect()
          document.removeEventListener('click', onClick, true)
          if (timer) clearTimeout(timer)
        }
      }

      function formatSize(n) {
        if (typeof n !== 'number' || !isFinite(n) || n <= 0) return ''
        if (n < 1024) return n + ' B'
        if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB'
        return (n / 1024 / 1024).toFixed(1) + ' MB'
      }

      function ProgressBar(props) {
        var pct = typeof props.pct === 'number' ? Math.max(0, Math.min(100, Math.round(props.pct))) : null
        return h('div', { className: 'dsh-iq-prog ' + (props.tone || '') },
          pct === null
            ? h('div', { className: 'dsh-iq-prog-brand' })
            : h('div', { className: 'dsh-iq-prog-fill', style: { width: pct + '%' } }),
          h('span', { className: 'dsh-iq-prog-label' }, pct === null ? (props.label || '') : pct + '%')
        )
      }

      function legacyCopy(text) {
        try {
          var ta = document.createElement('textarea')
          ta.value = text
          ta.setAttribute('readonly', '')
          ta.style.position = 'fixed'
          ta.style.opacity = '0'
          document.body.appendChild(ta)
          ta.select()
          var ok = document.execCommand('copy')
          document.body.removeChild(ta)
          return ok
        } catch (e) { return false }
      }

      function copyText(text) {
        if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
          return navigator.clipboard.writeText(text).then(function () { return true }).catch(function () { return legacyCopy(text) })
        }
        return Promise.resolve(legacyCopy(text))
      }

      function agentReportOf(item, statusLabel, withPrompt) {
        // 未勾选时只复制界面上显示的原始错误文本，不附加任何说明或提示语。
        if (!withPrompt) {
          return String(item.error || item.note || (item.logTail ? String(item.logTail).split(/[\r\n]+/).filter(function (s) { return s.trim().length > 0 }).slice(-8).join('\n') : '') || '')
        }
        var parts = ['安装插件出现异常，请帮我分析原因和解决办法：']
        parts.push('插件：' + (item.title || item.spec))
        parts.push('安装源：' + item.spec)
        parts.push('状态：' + statusLabel)
        if (item.code) parts.push('错误码：' + item.code)
        if (item.retryCount) parts.push('重试次数：' + item.retryCount)
        if (item.error) parts.push('错误信息：' + item.error)
        if (item.note) parts.push('备注：' + item.note)
        if (item.progress && item.progress.detail) parts.push('中断阶段：' + item.progress.detail)
        if (item.logTail) parts.push('pnpm 输出（最后几行）：\n' + String(item.logTail).split(/[\r\n]+/).filter(function (s) { return s.trim().length > 0 }).slice(-8).join('\n'))
        parts.push('请判断属于网络、版本兼容、构建脚本还是权限问题，并给出可执行的修复步骤。')
        return parts.join('\n')
      }

      // 最新入队的排最上面；序号沿用入队顺序（即倒序 5,4,3,2,1）。
      function sortItemsForDisplay(items) {
        return items.map(function (it, i) { return { it: it, i: i } }).sort(function (a, b) {
          var d = (b.it.addedAt || 0) - (a.it.addedAt || 0)
          return d !== 0 ? d : b.i - a.i
        })
      }

      function TaskRow(props) {
        var item = props.item
        var openLogBox = useState(false)
        var showLog = openLogBox[0], setShowLog = openLogBox[1]
        var copiedBox = useState(false)
        var copied = copiedBox[0], setCopied = copiedBox[1]
        var cancelBusyBox = useState(false)
        var cancelBusy = cancelBusyBox[0], setCancelBusy = cancelBusyBox[1]
        var meta = STATUS_META[item.status] || { label: item.status, cls: '' }
        var live = isActive(item.status)
        var warning = isWarning(item)
        var statusLabel = meta.label
        var statusCls = meta.cls
        if (isConnectionIssue(item)) { statusLabel = '无法连接'; statusCls = 'amber' }
        else if (isInterrupted(item)) { statusLabel = '已中断'; statusCls = 'amber' }
        else if (item.status === 'pending' && /中断/.test(String(item.note || ''))) { statusLabel = '待重试'; statusCls = 'amber' }
        var pct = null
        var label = ''
        if (item.progress && typeof item.progress.pct === 'number') { pct = item.progress.pct; label = item.progress.detail || '' }
        else if (item.status === 'done') pct = 100
        else if (item.status === 'failed') pct = 100
        else if (item.status === 'skipped') pct = 100
        else if (item.status === 'cancelled') pct = 100
        else if (item.status === 'pending') pct = 0
        else if (item.status === 'blocked') pct = live && item.progress ? item.progress.pct : 95
        var tone = toneOf(item, live)
        var sizeNote = item.progress && item.progress.bytes ? formatSize(item.progress.bytes) : ''
        var lines = String(item.logTail || '').split(/[\r\n]+/).filter(function (s) { return s.trim().length > 0 }).slice(-6)
        var elapsed = ''
        if (item.startedAt) {
          var end = item.finishedAt || (live ? Date.now() : null)
          if (end) elapsed = Math.max(0, Math.round((end - item.startedAt) / 1000)) + 's'
        }
        function copyReport() {
          copyText(agentReportOf(item, statusLabel, props.withPrompt)).then(function (ok) {
            if (!ok) return
            setCopied(true)
            setTimeout(function () { setCopied(false) }, 1600)
          })
        }
        function requestCancel() {
          if (cancelBusy || typeof props.onCancel !== 'function') return
          setCancelBusy(true)
          try {
            Promise.resolve(props.onCancel(item.id)).then(function () { setCancelBusy(false) }, function () { setCancelBusy(false) })
          } catch (e) { setCancelBusy(false) }
        }

        return h('div', { className: 'dsh-iq-task ' + item.status + (warning ? ' warn' : '') },
          h('div', { className: 'dsh-iq-task-top' },
            h('span', { className: 'dsh-iq-idx' }, String(props.idx + 1)),
            h('span', { className: 'dsh-iq-spec', title: item.spec }, item.title || item.spec),
            h('span', { className: 'dsh-iq-tag ' + statusCls }, statusLabel),
            elapsed ? h('span', { className: 'dsh-iq-time' }, elapsed) : null,
          (tone === 'warn' || tone === 'err')
            ? h('button', { type: 'button', className: 'dsh-iq-copy', onClick: copyReport, title: '复制错误；勾选「带问询提示词」后可粘贴给 Agent' }, copied ? '已复制' : '复制错误')
            : null,
          isRetryable(item)
            ? h('button', {
                type: 'button',
                className: 'dsh-iq-btn sm dsh-iq-retry',
                title: item.status === 'blocked' ? '重新排队；允许脚本后会自动继续' : '重新加入队列并立即安装',
                onClick: function (e) { e.stopPropagation(); if (typeof props.onRetry === 'function') props.onRetry(item.id, { approveBuilds: item.status === 'blocked' }) }
              }, item.status === 'blocked' ? '重试并允许' : '重试')
            : null,
          isCancellable(item)
            ? h('button', {
                type: 'button',
                className: 'dsh-iq-btn sm dsh-iq-cancel',
                disabled: cancelBusy,
                title: item.status === 'pending' ? '取消这个等待中的任务' : '停止正在进行的安装',
                onClick: function (e) { e.stopPropagation(); requestCancel() }
              }, cancelBusy ? '取消中…' : '取消')
            : null
          ),
          h('div', { className: 'dsh-iq-task-bar' },
            h(ProgressBar, { pct: pct, tone: tone, label: label }),
            (label || sizeNote)
              ? h('span', { className: 'dsh-iq-task-detail' }, [label, sizeNote ? ' · ' + sizeNote : ''].join(''))
              : null
          ),
          (item.status === 'blocked' && Array.isArray(item.pendingBuilds) && item.pendingBuilds.length > 0)
            ? h('div', { className: 'dsh-iq-err warn' }, '需要允许构建脚本：' + item.pendingBuilds.map(function (b) { return buildPackageName(b).slice(0, 80) }).join(', ') + '。点「重试并允许」后重新安装。')
            : item.error ? h('div', { className: 'dsh-iq-err' + (warning ? ' warn' : '') }, item.error) : null,
          item.note ? h('div', { className: 'dsh-iq-note' + (tone === 'ok' ? ' ok' : (tone === 'warn' ? ' warn' : '')) }, item.note) : null,
          lines.length > 0
            ? h('div', { className: 'dsh-iq-task-log' + (showLog ? ' open' : ''), onClick: function () { setShowLog(!showLog) } },
                lines.join('\n'))
            : null
        )
      }


      // ── '安装队列' panel: right-sidebar tab + guide entry ──────────────
      var QUEUE_PANEL_ID = 'dsh-install-queue'
      var QUEUE_TAB_ID = 'dsh-install-queue/right-tab'
      var QUEUE_TAB_KIND = 'installQueue'

      function useQueueFeed() {
        var stateBox = useState(null)
        var state = stateBox[0], setState = stateBox[1]
        var errBox = useState('')
        var err = errBox[0], setErr = errBox[1]
        var mounted = useRef(true)
        function refresh() {
          getState().then(function (res) {
            if (!mounted.current) return
            if (res && res.ok) { setState(res.state); setErr('') }
            else setErr('读取队列状态失败：' + ((res && res.error) || '未知错误'))
          }).catch(function (e) {
            if (mounted.current) setErr('读取队列状态失败：' + String((e && e.message) || e))
          })
        }
        useEffect(function () {
          mounted.current = true
          refresh()
          var timer = setInterval(refresh, 500)
          return function () { mounted.current = false; clearInterval(timer) }
        }, [])
        function act(payload) {
          return postJson('action', payload).then(function (res) {
            if (!mounted.current) return
            if (res && res.state) setState(res.state)
            if (!res || !res.ok) setErr((res && res.error) || '操作失败')
            else setErr('')
          }).catch(function (e) { if (mounted.current) setErr('操作失败：' + String((e && e.message) || e)) })
        }
        function retry(id, opts) { return act({ action: 'retry', id: id, approveBuilds: !!(opts && opts.approveBuilds) }) }
        function cancel(id) { return act({ action: 'cancel', id: id }) }
        function retryAll() {
          var list = state && Array.isArray(state.items) ? state.items.filter(isRetryable) : []
          if (list.length === 0) return
          var chain = Promise.resolve()
          var errors = []
          list.forEach(function (it) {
            chain = chain.then(function () {
              return postJson('action', { action: 'retry', id: it.id, approveBuilds: it.status === 'blocked' }).then(function (res) {
                if (!mounted.current) return
                if (res && res.state) setState(res.state)
                if (!res || !res.ok) { if (res && res.error) errors.push(res.error) }
              }).catch(function (e) { errors.push(String((e && e.message) || e)) })
            })
          })
          chain.then(function () { if (mounted.current) setErr(errors.length ? errors[0] : '') })
        }
        return { state: state, err: err, act: act, retry: retry, retryAll: retryAll, cancel: cancel }
      }

      function QueuePage(props) {
        var feed = useQueueFeed()
        var state = feed.state
        var err = feed.err
        var promptBox = useState(false)
        var withPrompt = promptBox[0], setWithPrompt = promptBox[1]
        var items = (state && Array.isArray(state.items)) ? state.items : []
        var displayItems = sortItemsForDisplay(items)
        var activeCount = 0, pendingCount = 0, doneCount = 0, issueCount = 0, hasFinished = false, retryableCount = 0
        for (var i = 0; i < items.length; i += 1) {
          var it = items[i]
          if (isActive(it.status)) activeCount += 1
          else if (it.status === 'pending') pendingCount += 1
          else {
            hasFinished = true
            if (it.status === 'done' || it.status === 'skipped') doneCount += 1
            else { issueCount += 1; if (isRetryable(it)) retryableCount += 1 }
          }
        }
        var compact = !!(props && props.compact)
        var top = h('div', { className: 'dsh-iq-page-top' },
          h('div', { className: 'dsh-iq-page-head' },
            h('div', null,
              h('h1', { className: 'dsh-iq-page-title' }, '安装队列'),
              h('p', { className: 'dsh-iq-page-sub' }, '由宿主在后台按入队顺序串行安装；离开或关闭页面都不会中断。')
            ),
            h('label', { className: 'dsh-iq-opt', title: '复制错误时附带问询 Agent 的提示语' },
              h('input', { type: 'checkbox', checked: withPrompt, onChange: function (e) { setWithPrompt(e.target.checked) } }),
              '带问询提示词'
            )
          ),
          err ? h('div', { className: 'dsh-iq-err' }, err) : null,
          state
            ? h('div', { className: 'dsh-iq-page-sum' },
                h('span', { className: 'dsh-iq-chip' }, '共 ' + items.length + ' 项'),
                activeCount ? h('span', { className: 'dsh-iq-chip' }, '进行中 ' + activeCount) : null,
                pendingCount ? h('span', { className: 'dsh-iq-chip' }, '待安装 ' + pendingCount) : null,
                doneCount ? h('span', { className: 'dsh-iq-chip' }, '已完成 ' + doneCount) : null,
                issueCount ? h('span', { className: 'dsh-iq-chip' }, '异常 / 中断 ' + issueCount) : null
              )
            : null,
          retryableCount > 0
            ? h('div', { className: 'dsh-iq-actions' },
                h('button', { type: 'button', className: 'dsh-iq-btn sm dsh-iq-retry-all dsh-iq-retry', title: '把所有失败、中断或需允许脚本的任务重新排队；需允许脚本的项会在重试时批准', onClick: feed.retryAll }, '重试失败任务 (' + retryableCount + ')')
              )
            : null
        )
        var body = h('div', { className: 'dsh-iq-page-body' },
          state === null && !err
            ? h('div', { className: 'dsh-iq-empty' }, '正在读取队列…')
            : items.length === 0
              ? h('div', { className: 'dsh-iq-empty' }, '队列是空的。到「插件 → 发现」页点插件卡片上的「安装」按钮，它就会静默加入这个队列。')
              : h('div', { className: 'dsh-iq-list' }, displayItems.map(function (x) {
                return h(TaskRow, { key: x.it.id, item: x.it, idx: x.i, withPrompt: withPrompt, onRetry: feed.retry, onCancel: feed.cancel })
              }))
        )
        var footer = h('div', { className: 'dsh-iq-page-foot' },
          h('span', { className: 'dsh-iq-foot-note' }, hasFinished ? ('可清除 ' + (doneCount + issueCount) + ' 项已结束任务') : '暂无已结束任务'),
          h('button', {
            type: 'button', className: 'dsh-iq-btn sm ghost dsh-iq-clear', disabled: !hasFinished,
            title: hasFinished ? '清除已完成、失败、中断或已跳过的任务' : '还没有可清除的已结束任务',
            onClick: function () { feed.act({ action: 'clear-finished' }) }
          }, '清除已结束')
        )
        return h('div', { className: 'dsh-iq-page' + (compact ? ' dsh-iq-right' : ''), 'data-dsh-iq-page': compact ? 'right' : 'main' },
          h('div', { className: 'dsh-iq-page-inner' }, top, body, footer)
        )
      }

      function QueueRightTab() {
        return h('div', { className: 'dsh-iq-right-shell', style: { height: '100%', minHeight: 0, display: 'flex', flexDirection: 'column' } }, h(QueuePage, { compact: true }))
      }

      // Dock the queue at the right edge of the Plugins / Discover or Market page.
      // The built-in right sidebar belongs to a conversation Session and is hidden
      // on global main panels, so this overlay provides the same side-by-side
      // watching while browsing the market. Width is user-resizable by dragging
      // its left edge, with the chosen width persisted in localStorage.
      var DOCK_WIDTH_KEY = 'dsh-iq-dock-width'
      function dockWidthBounds() {
        var vw = (typeof window !== 'undefined' && window.innerWidth) || 1400
        return { min: 300, max: Math.max(300, Math.min(720, Math.round(vw * 0.6))) }
      }
      function readDockWidth() {
        var bounds = dockWidthBounds()
        var stored = NaN
        try { stored = Number(window.localStorage.getItem(DOCK_WIDTH_KEY)) } catch (e) {}
        if (!isFinite(stored) || stored <= 0) return Math.min(420, bounds.max)
        return Math.max(bounds.min, Math.min(bounds.max, Math.round(stored)))
      }
      function QueueDockOverlay() {
        var box = useState(false)
        var shown = box[0], setShown = box[1]
        var hiddenBox = useState(false)
        var collapsed = hiddenBox[0], setCollapsed = hiddenBox[1]
        var widthBox = useState(readDockWidth)
        var dockWidth = widthBox[0], setDockWidth = widthBox[1]
        var dragRef = useRef(null)
        useEffect(function () {
          if (typeof document === 'undefined') return undefined
          function check() {
            var selectors = ['[data-plugin-tab="discover"]', '[data-dsh-market-root]']
            var on = false
            for (var si = 0; si < selectors.length && !on; si += 1) {
              var el = document.querySelector(selectors[si])
              if (el) {
                var r = el.getBoundingClientRect ? el.getBoundingClientRect() : null
                on = r ? r.width > 0 && r.height > 0 : true
              }
            }
            setShown(on)
          }
          function onResize() {
            var bounds = dockWidthBounds()
            setDockWidth(function (w) { return Math.max(bounds.min, Math.min(bounds.max, w)) })
          }
          check()
          var mo = new MutationObserver(check)
          mo.observe(document.body, { childList: true, subtree: true })
          var timer = setInterval(check, 700)
          window.addEventListener('resize', onResize)
          return function () { mo.disconnect(); clearInterval(timer); window.removeEventListener('resize', onResize) }
        }, [])
        useEffect(function () {
          if (typeof document === 'undefined') return undefined
          var root = document.documentElement
          if (shown && !collapsed) root.style.setProperty('--dsh-iq-dock-w', dockWidth + 'px')
          else root.style.removeProperty('--dsh-iq-dock-w')
          return function () { root.style.removeProperty('--dsh-iq-dock-w') }
        }, [shown, collapsed, dockWidth])
        function persistWidth(w) {
          setDockWidth(w)
          try { window.localStorage.setItem(DOCK_WIDTH_KEY, String(Math.round(w))) } catch (e) {}
        }
        function onHandlePointerDown(ev) {
          if (ev.button !== undefined && ev.button !== 0) return
          ev.preventDefault()
          var startX = ev.clientX
          var startWidth = dockWidth
          var handle = ev.currentTarget
          dragRef.current = { pointerId: ev.pointerId, startX: startX, startWidth: startWidth }
          try { handle.setPointerCapture(ev.pointerId) } catch (e) {}
          document.body.classList.add('dsh-iq-dock-resizing')
        }
        function onHandlePointerMove(ev) {
          if (!dragRef.current || String(ev.pointerId) !== String(dragRef.current.pointerId)) return
          var bounds = dockWidthBounds()
          var next = dragRef.current.startWidth - (ev.clientX - dragRef.current.startX)
          persistWidth(Math.max(bounds.min, Math.min(bounds.max, Math.round(next))))
        }
        function onHandlePointerUp(ev) {
          if (dragRef.current && String(ev.pointerId) === String(dragRef.current.pointerId)) {
            dragRef.current = null
            document.body.classList.remove('dsh-iq-dock-resizing')
          }
          try { ev.currentTarget.releasePointerCapture && ev.currentTarget.releasePointerCapture(ev.pointerId) } catch (e) {}
        }
        function onHandleKeyDown(ev) {
          if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight' && ev.key !== 'Home') return
          ev.preventDefault()
          var bounds = dockWidthBounds()
          var delta = ev.key === 'ArrowLeft' ? 20 : ev.key === 'ArrowRight' ? -20 : 0
          persistWidth(ev.key === 'Home' ? Math.min(420, bounds.max) : Math.max(bounds.min, Math.min(bounds.max, dockWidth + delta)))
        }
        if (!shown) return null
        if (collapsed) return h('button', { type: 'button', className: 'dsh-iq-dock-reopen', title: '展开右侧安装队列', onClick: function () { setCollapsed(false) } }, '安装队列')
        return h('div', { className: 'dsh-iq-dock', 'data-dsh-iq-dock': '', style: { width: dockWidth + 'px' } },
          h('div', {
            className: 'dsh-iq-dock-resize', 'data-dsh-iq-dock-resize': '', role: 'separator', tabIndex: 0,
            'aria-label': '拖动调整安装队列宽度', 'aria-orientation': 'vertical', 'aria-valuemin': 300, 'aria-valuemax': 720, 'aria-valuenow': dockWidth, title: '拖动调整宽度，双击恢复默认',
            onPointerDown: onHandlePointerDown, onPointerMove: onHandlePointerMove, onPointerUp: onHandlePointerUp, onPointerCancel: onHandlePointerUp,
            onDoubleClick: function () { persistWidth(Math.min(420, dockWidthBounds().max)) },
            onKeyDown: onHandleKeyDown,
          }),
          h('div', { className: 'dsh-iq-dock-inner' },
            h('div', { className: 'dsh-iq-dock-head' },
              h('span', { className: 'dsh-iq-dock-title' }, '安装队列'),
              h('button', { type: 'button', className: 'dsh-iq-dock-close', title: '收起队列面板（仍可在会话右侧边栏打开）', onClick: function () { setCollapsed(true) } }, '收起')
            ),
            h(QueuePage, { compact: true })
          )
        )
      }

      function QueuePanelIcon(props) {
        var size = props && props.size ? props.size : 18
        return h('svg', { width: size, height: size, viewBox: '0 0 20 20', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
          h('path', { d: 'M3 5h8' }),
          h('path', { d: 'M3 10h6' }),
          h('path', { d: 'M3 15h6' }),
          h('path', { d: 'M14 4v11' }),
          h('path', { d: 'M11 12l3 3 3-3' })
        )
      }


      // ── Module exports ──────────────────────────────────────────────
      var exportsObj = {}
      exportsObj.name = NAME
      exportsObj.inject = ['slots', 'sidebarRightTabs', 'sidebarRight', 'shortcuts']
      exportsObj.apply = function (ctx) {
        try {
          ensureStyles()
          // Right-sidebar queue tab: it docks beside the main page, so browsing
          // the plugin market / store stays visible and interactive while the
          // queue is monitored (the Host queue is global, independent of page).
          if (ctx && ctx.sidebarRightTabs && typeof ctx.sidebarRightTabs.register === 'function') {
            var stopType = ctx.sidebarRightTabs.register({
              id: QUEUE_TAB_ID,
              kind: QUEUE_TAB_KIND,
              title: function () { return '安装队列' },
              guide: [{
                id: 'install-queue',
                order: 20,
                title: function () { return '安装队列' },
                description: function () { return '后台安装任务与失败重试' },
                icon: QueuePanelIcon,
              }],
            })
            if (typeof stopType === 'function' && typeof ctx.effect === 'function') {
              ctx.effect(function () { return stopType }, 'dsh-install-queue: right sidebar tab type')
            }
          } else if (ctx && typeof ctx.effect === 'function') {
            ctx.effect(function () {}, 'dsh-install-queue: right sidebar unavailable')
          }
          // Always open the queue in the native right sidebar when the user opens the plugin page: the market tabs are global main panels on which the session-bound right sidebar hides itself; the market dock overlay below handles that case, while the native right tab remains for conversations.
          if (ctx && ctx.slots && typeof ctx.slots.inject === 'function') {
            ctx.slots.inject('sidebar.right.pane.tab', function () {
              return ctx.slots.register({ name: 'sidebar.right.pane.tab', key: QUEUE_TAB_ID }, QueueRightTab)
            })
          }
          if (ctx && ctx.slots && typeof ctx.slots.inject === 'function') {
            ctx.slots.inject('shell.overlay', function () {
              return ctx.slots.register({ name: 'shell.overlay', id: 'dsh-install-queue-market-dock', order: 90 }, QueueDockOverlay)
            })
          }
          if (ctx && ctx.shortcuts && typeof ctx.shortcuts.register === 'function' && ctx.sidebarRight && typeof ctx.sidebarRight.openTab === 'function') {
            try {
              var stopShortcut = ctx.shortcuts.register({
                id: 'dsh-install-queue.open',
                label: function () { return '打开安装队列（右侧边栏）' },
                aliases: ['install queue', '打开安装队列'],
                defaults: {},
                regions: ['page', 'editable'],
                modals: [],
                resolve: function () { return { status: 'handled', run: function () { ctx.sidebarRight.openTab(QUEUE_TAB_KIND) } } },
              })
              if (typeof stopShortcut === 'function' && typeof ctx.effect === 'function') {
                ctx.effect(function () { return stopShortcut }, 'dsh-install-queue: shortcut')
              }
            } catch (e) {}
          }
          var stopDecorator = installDiscoverDecorator()
          if (ctx && typeof ctx.effect === 'function') {
            ctx.effect(function () {
              return function () {
                try { if (typeof stopDecorator === 'function') stopDecorator() } catch (e) {}
              }
            }, 'dsh-install-queue: discover install enqueue')
          }
        } catch (e) {
          console.error('[dsh-install-queue] apply failed', e)
        }
      }
      return exportsObj
    },
  })
})()
