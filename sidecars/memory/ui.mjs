/**
 * Sidecar Auxiliary Pane Web UI for agy-powertools-mods-hy-memory.
 *
 * Occam's Razor Zero-Tab Design (narrow-pane-first, effortless & invisible):
 * - Topbar: status dot + "Hy-Memory" + Settings gear (only shows Retry/Start when not ready).
 * - Main view (0 Tabs): unified Search + Quick Add bar, collapsible "本轮参考了 N 条" strip
 *   (only visible when a recall exists), unified scrollable Personal + Project memory stream
 *   with clean pagination (20/page) and 5-second Undo Delete (auto-forgets on commit).
 * - Settings Sheet (4 minimal cards): Project capture mute, Mode (Lite hides model config;
 *   Pro/Ultra shows Model Config Card with Edit/Delete->Lite), Snapshots, 2-step Erase.
 *
 * Security & Companion Plugin compliance (COMPANION_PLUGINS.md):
 * - Zero innerHTML, outerHTML, insertAdjacentHTML, eval, or native dialogs.
 * - Root container marked with data-agy-ext-root="agy-powertools-mods-hy-memory".
 * - All classes prefixed with .ptmod-hy-memory-*.
 * - Reuses Antigravity & Powertools semantic CSS variables with light/dark fallbacks.
 */
export function renderSidecarHtml({ version = '0.1.0', token = '' } = {}) {
  const safeVersion = String(version).replace(/[^0-9A-Za-z._-]/g, '')
  const safeToken = JSON.stringify(String(token || ''))
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Hy-Memory</title>
  <script src="/preload.js"></script>
  <style>
    :root {
      --pt-bg: var(--background, #f8fafc);
      --pt-card: var(--card, #ffffff);
      --pt-border: var(--border, #e2e8f0);
      --pt-fg: var(--foreground, #0f172a);
      --pt-muted: var(--muted-foreground, #64748b);
      --pt-primary: var(--primary, #3b82f6);
      --pt-secondary: var(--secondary, #f1f5f9);
      --pt-secondary-fg: var(--secondary-foreground, #1e293b);
      --pt-success: var(--success, #16a34a);
      --pt-warning: var(--warning, #d97706);
      --pt-error: var(--error, #dc2626);
      --pt-fw-normal: var(--agy-fw-normal, 400);
      --pt-fw-medium: var(--agy-fw-medium, 500);
      --pt-fw-semibold: var(--agy-fw-semibold, 600);
      --pt-radius: 10px;
      --pt-radius-sm: 7px;
    }
    @media (prefers-color-scheme: dark) {
      :root:not(.light) {
        --pt-bg: var(--background, #0b1120);
        --pt-card: var(--card, #111827);
        --pt-border: var(--border, #1f2937);
        --pt-fg: var(--foreground, #f1f5f9);
        --pt-muted: var(--muted-foreground, #94a3b8);
        --pt-secondary: var(--secondary, #1e293b);
        --pt-secondary-fg: var(--secondary-foreground, #e2e8f0);
      }
    }
    :root.dark, body[data-agy-theme="dark"] {
      --pt-bg: var(--background, #0b1120);
      --pt-card: var(--card, #111827);
      --pt-border: var(--border, #1f2937);
      --pt-fg: var(--foreground, #f1f5f9);
      --pt-muted: var(--muted-foreground, #94a3b8);
      --pt-secondary: var(--secondary, #1e293b);
      --pt-secondary-fg: var(--secondary-foreground, #e2e8f0);
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      height: 100%;
      background: var(--pt-bg);
      color: var(--pt-fg);
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, sans-serif;
      font-size: 13px;
      line-height: 1.48;
      font-weight: var(--pt-fw-normal);
      overflow-x: hidden;
      -webkit-font-smoothing: antialiased;
    }
    .ptmod-hy-memory-root {
      min-height: 100vh;
      display: flex;
      flex-direction: column;
      position: relative;
    }
    .ptmod-hy-memory-topbar {
      position: sticky;
      top: 0;
      z-index: 20;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      min-height: 46px;
      padding: 8px 12px;
      border-bottom: 1px solid var(--pt-border);
      background: color-mix(in srgb, var(--pt-bg) 88%, transparent);
      backdrop-filter: blur(12px);
      -webkit-backdrop-filter: blur(12px);
    }
    .ptmod-hy-memory-brand {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
      font-weight: var(--pt-fw-semibold);
      font-size: 14px;
      letter-spacing: -0.01em;
    }
    .ptmod-hy-memory-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      flex-shrink: 0;
      background: var(--pt-muted);
    }
    .ptmod-hy-memory-dot.ok { background: var(--pt-success); box-shadow: 0 0 0 3px color-mix(in srgb, var(--pt-success) 18%, transparent); }
    .ptmod-hy-memory-dot.warn { background: var(--pt-warning); animation: ptmodHyPulse 1.4s ease-in-out infinite; }
    .ptmod-hy-memory-dot.err { background: var(--pt-error); }
    @keyframes ptmodHyPulse {
      0%, 100% { opacity: 1; transform: scale(1); }
      50% { opacity: 0.45; transform: scale(0.88); }
    }
    .ptmod-hy-memory-actions { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
    .ptmod-hy-memory-iconbtn {
      width: 30px;
      height: 30px;
      padding: 0;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      border-radius: var(--pt-radius-sm);
      border: 1px solid var(--pt-border);
      background: var(--pt-card);
      color: var(--pt-fg);
      cursor: pointer;
      transition: background 120ms ease, border-color 120ms ease;
    }
    .ptmod-hy-memory-iconbtn:hover { background: var(--pt-secondary); border-color: color-mix(in srgb, var(--pt-primary) 40%, var(--pt-border)); }
    .ptmod-hy-memory-body {
      padding: 10px 12px 68px;
      display: flex;
      flex-direction: column;
      gap: 10px;
      flex: 1;
    }
    .ptmod-hy-memory-card {
      background: var(--pt-card);
      border: 1px solid var(--pt-border);
      border-radius: var(--pt-radius);
      padding: 11px 12px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .ptmod-hy-memory-section-title {
      font-size: 12px;
      font-weight: var(--pt-fw-semibold);
      color: var(--pt-fg);
      letter-spacing: -0.01em;
    }
    .ptmod-hy-memory-pill {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      font-size: 11px;
      padding: 1px 7px;
      border-radius: 999px;
      background: var(--pt-secondary);
      color: var(--pt-secondary-fg);
      font-weight: var(--pt-fw-medium);
      white-space: nowrap;
    }
    .ptmod-hy-memory-pill.ok { background: color-mix(in srgb, var(--pt-success) 15%, transparent); color: var(--pt-success); }
    .ptmod-hy-memory-pill.personal { background: color-mix(in srgb, #6366f1 14%, transparent); color: #6366f1; }
    .ptmod-hy-memory-pill.project { background: color-mix(in srgb, var(--pt-primary) 14%, transparent); color: var(--pt-primary); }
    .ptmod-hy-memory-pill.session { background: color-mix(in srgb, #0ea5e9 14%, transparent); color: #0ea5e9; }
    .ptmod-hy-memory-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .ptmod-hy-memory-nowrap { display: flex; align-items: center; gap: 6px; min-width: 0; }
    .ptmod-hy-memory-grow { flex: 1; min-width: 0; }
    .ptmod-hy-memory-ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .ptmod-hy-memory-num { font-variant-numeric: tabular-nums; }
    .ptmod-hy-memory-muted { color: var(--pt-muted); font-size: 11.5px; }
    .ptmod-hy-memory-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 4px;
      min-height: 30px;
      padding: 4px 10px;
      border-radius: var(--pt-radius-sm);
      border: 1px solid var(--pt-border);
      background: var(--pt-card);
      color: var(--pt-fg);
      cursor: pointer;
      font-size: 12px;
      font-weight: var(--pt-fw-medium);
      transition: background 120ms ease, border-color 120ms ease;
      white-space: nowrap;
    }
    .ptmod-hy-memory-btn.sm { min-height: 24px; padding: 2px 8px; font-size: 11.5px; }
    .ptmod-hy-memory-btn:hover { background: var(--pt-secondary); }
    .ptmod-hy-memory-btn.primary { background: var(--pt-primary); color: #ffffff; border-color: var(--pt-primary); }
    .ptmod-hy-memory-btn.primary:hover { filter: brightness(1.06); }
    .ptmod-hy-memory-btn.ghost { border-color: transparent; background: transparent; color: var(--pt-muted); min-height: 24px; padding: 2px 6px; font-size: 11.5px; }
    .ptmod-hy-memory-btn.ghost:hover { background: var(--pt-secondary); color: var(--pt-fg); }
    .ptmod-hy-memory-btn.danger { color: var(--pt-error); border-color: color-mix(in srgb, var(--pt-error) 35%, var(--pt-border)); }
    .ptmod-hy-memory-btn.danger:hover { background: color-mix(in srgb, var(--pt-error) 10%, transparent); }
    .ptmod-hy-memory-btn:disabled { opacity: 0.45; cursor: not-allowed; }
    .ptmod-hy-memory-input, .ptmod-hy-memory-select, .ptmod-hy-memory-textarea {
      width: 100%;
      padding: 6px 9px;
      border-radius: var(--pt-radius-sm);
      border: 1px solid var(--pt-border);
      background: var(--pt-card);
      color: var(--pt-fg);
      font: inherit;
      font-size: 12.5px;
      outline: none;
    }
    .ptmod-hy-memory-input:focus, .ptmod-hy-memory-select:focus, .ptmod-hy-memory-textarea:focus {
      border-color: var(--pt-primary);
    }
    .ptmod-hy-memory-textarea { min-height: 64px; resize: vertical; background: var(--pt-bg); }
    .ptmod-hy-memory-recallbar {
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding: 8px 10px;
      border-radius: var(--pt-radius);
      border: 1px solid var(--pt-border);
      background: var(--pt-card);
    }
    .ptmod-hy-memory-recallbar-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      cursor: pointer;
      user-select: none;
      font-size: 12px;
      font-weight: var(--pt-fw-medium);
    }
    .ptmod-hy-memory-listscroll {
      display: flex;
      flex-direction: column;
      gap: 8px;
      max-height: calc(100vh - 170px);
      overflow-y: auto;
      padding-right: 2px;
    }
    .ptmod-hy-memory-item {
      border: 1px solid var(--pt-border);
      border-radius: var(--pt-radius);
      padding: 10px 11px;
      display: flex;
      flex-direction: column;
      gap: 7px;
      background: var(--pt-card);
      transition: border-color 120ms ease;
    }
    .ptmod-hy-memory-item:hover { border-color: color-mix(in srgb, var(--pt-primary) 35%, var(--pt-border)); }
    .ptmod-hy-memory-clamp {
      display: -webkit-box;
      -webkit-line-clamp: 3;
      -webkit-box-orient: vertical;
      overflow: hidden;
      word-break: break-word;
      cursor: pointer;
    }
    .ptmod-hy-memory-full { white-space: pre-wrap; word-break: break-word; cursor: pointer; }
    .ptmod-hy-memory-meta {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 11px;
      color: var(--pt-muted);
    }
    .ptmod-hy-memory-pager {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 4px 2px 0;
      font-size: 11.5px;
      color: var(--pt-muted);
    }
    .ptmod-hy-memory-modelcard {
      border: 1px solid var(--pt-border);
      border-radius: 8px;
      padding: 10px 11px;
      background: var(--pt-bg);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .ptmod-hy-memory-confirm {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 10px;
      border-radius: 7px;
      background: color-mix(in srgb, var(--pt-error) 8%, var(--pt-card));
      border: 1px solid color-mix(in srgb, var(--pt-error) 32%, var(--pt-border));
      font-size: 12px;
    }
    .ptmod-hy-memory-sheet {
      position: fixed;
      inset: 0;
      z-index: 40;
      background: var(--pt-bg);
      display: flex;
      flex-direction: column;
      overflow-y: auto;
    }
    .ptmod-hy-memory-field { display: flex; flex-direction: column; gap: 4px; }
    .ptmod-hy-memory-label { font-size: 11.5px; color: var(--pt-muted); font-weight: var(--pt-fw-medium); }
    .ptmod-hy-memory-empty {
      padding: 28px 14px;
      text-align: center;
      color: var(--pt-muted);
      font-size: 12.5px;
    }
    .ptmod-hy-memory-toast-wrap {
      position: fixed;
      left: 12px;
      right: 12px;
      bottom: 12px;
      z-index: 50;
      display: flex;
      flex-direction: column;
      gap: 6px;
      pointer-events: none;
    }
    .ptmod-hy-memory-toast {
      pointer-events: auto;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 10px;
      border-radius: 9px;
      background: var(--pt-card);
      border: 1px solid var(--pt-border);
      box-shadow: 0 6px 18px rgba(0, 0, 0, 0.14);
      font-size: 12px;
    }
    @media (prefers-reduced-motion: reduce) {
      .ptmod-hy-memory-dot.warn { animation: none; }
      .ptmod-hy-memory-btn, .ptmod-hy-memory-iconbtn, .ptmod-hy-memory-item { transition: none; }
    }
  </style>
</head>
<body>
  <div class="ptmod-hy-memory-root" data-agy-ext-root="agy-powertools-mods-hy-memory" id="app"></div>
  <script>
    (function () {
      const TOKEN = ${safeToken};
      const VERSION = ${JSON.stringify(safeVersion)};
      const PAGE_SIZE = 20;

      const state = {
        settingsOpen: false,
        settingsModeDraft: '',
        editingModelConfig: false,
        confirmEraseOpen: false,
        status: null,
        selectedProject: '',
        recalls: [],
        recallUsage: null,
        recallExpanded: false,
        allItems: [],
        page: 1,
        searchQuery: '',
        composerOpen: false,
        composerTier: 'personal',
        editingId: '',
        editingDraft: '',
        expandedIds: new Set(),
        snapshots: [],
        pendingUndo: null,
        toast: '',
        toastTimer: null,
        busy: false,
      };

      function el(tag, attrs, ...children) {
        const node = document.createElement(tag);
        if (attrs) {
          for (const [k, v] of Object.entries(attrs)) {
            if (v === undefined || v === null || v === false) continue;
            if (k === 'className') node.className = v;
            else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
            else if (k === 'value') node.value = v;
            else if (k === 'checked') node.checked = Boolean(v);
            else node.setAttribute(k, String(v));
          }
        }
        for (const child of children.flat()) {
          if (child === undefined || child === null || child === false) continue;
          node.appendChild(typeof child === 'string' || typeof child === 'number' ? document.createTextNode(String(child)) : child);
        }
        return node;
      }

      function svgIcon(paths, size) {
        const ns = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(ns, 'svg');
        svg.setAttribute('width', String(size || 15));
        svg.setAttribute('height', String(size || 15));
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('fill', 'none');
        svg.setAttribute('stroke', 'currentColor');
        svg.setAttribute('stroke-width', '2');
        svg.setAttribute('stroke-linecap', 'round');
        svg.setAttribute('stroke-linejoin', 'round');
        for (const d of paths) {
          const p = document.createElementNS(ns, 'path');
          p.setAttribute('d', d);
          svg.appendChild(p);
        }
        return svg;
      }

      async function api(method, path, body) {
        const res = await fetch(path, {
          method,
          headers: {
            'x-sidecar-token': TOKEN,
            ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          },
          body: body !== undefined ? JSON.stringify(body) : undefined,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || '请求失败 (' + res.status + ')');
        return data;
      }

      function notify(msg) {
        if (state.toastTimer) clearTimeout(state.toastTimer);
        state.toast = msg;
        render();
        state.toastTimer = setTimeout(() => {
          state.toast = '';
          state.toastTimer = null;
          render();
        }, 3200);
      }

      function tierLabel(tier) {
        return tier === 'personal' ? '个人' : tier === 'project' ? '项目' : '会话';
      }

      function scheduleOptimisticDelete(item) {
        if (state.pendingUndo) {
          clearTimeout(state.pendingUndo.timer);
          void commitForget(state.pendingUndo.item);
        }
        state.allItems = state.allItems.filter((x) => x.id !== item.id);
        const timer = setTimeout(async () => {
          const pending = state.pendingUndo;
          state.pendingUndo = null;
          render();
          if (pending) await commitForget(pending.item);
        }, 5000);
        state.pendingUndo = { item, timer };
        render();
      }

      async function commitForget(item) {
        try {
          await api('POST', '/api/memory/forget', { id: item.id, projectKey: state.selectedProject });
        } catch (err) {
          notify('删除失败：' + err.message);
          await refreshMemories();
          render();
        }
      }

      function undoDelete() {
        if (!state.pendingUndo) return;
        clearTimeout(state.pendingUndo.timer);
        const restored = state.pendingUndo.item;
        state.pendingUndo = null;
        state.allItems = [restored, ...state.allItems];
        notify('已撤销删除');
        render();
      }

      async function refreshMemories() {
        if (state.status?.sidecar?.state !== 'ready') {
          state.allItems = [];
          return;
        }
        const q = state.searchQuery.trim();
        const tasks = [
          api('POST', '/api/memory/list', { tier: 'personal', query: q, limit: 100, offset: 0 }).catch(() => ({ items: [] })),
        ];
        if (state.selectedProject) {
          tasks.push(
            api('POST', '/api/memory/list', { tier: 'project', projectKey: state.selectedProject, query: q, limit: 100, offset: 0 }).catch(() => ({ items: [] })),
            api('POST', '/api/memory/list', { tier: 'session', projectKey: state.selectedProject, query: q, limit: 60, offset: 0 }).catch(() => ({ items: [] }))
          );
        }
        const results = await Promise.all(tasks);
        const merged = [];
        const seen = new Set();
        for (const page of results) {
          for (const item of page.items || []) {
            if (!item || !item.content) continue;
            const key = item.id || item.content;
            if (seen.has(key)) continue;
            seen.add(key);
            merged.push(item);
          }
        }
        merged.sort((a, b) => (Number(b.updatedAt || b.createdAt || 0)) - (Number(a.updatedAt || a.createdAt || 0)));
        state.allItems = merged;
        const maxPage = Math.max(1, Math.ceil(state.allItems.length / PAGE_SIZE));
        if (state.page > maxPage) state.page = maxPage;
      }

      async function refreshAll({ silent = false } = {}) {
        try {
          state.status = await api('GET', '/api/status');
          if (!state.selectedProject) {
            const keys = Object.keys(state.status.projects || {});
            state.selectedProject = state.status.lastProject || keys[0] || '';
          }
          if (!state.settingsOpen) {
            state.settingsModeDraft = state.status?.settings?.mode || 'lite';
            const [rec] = await Promise.all([
              api('GET', '/api/recalls?limit=3').catch(() => ({ recalls: [], usage: null })),
              refreshMemories(),
            ]);
            state.recalls = rec.recalls || [];
            state.recallUsage = rec.usage || null;
          } else {
            const snap = await api('GET', '/api/snapshots').catch(() => ({ snapshots: [] }));
            state.snapshots = snap.snapshots || [];
          }
        } catch (err) {
          if (!silent) notify(err.message);
        }
        render();
      }

      function renderTopbar() {
        const sc = state.status?.sidecar || {};
        const st = sc.state || 'idle';
        const dotCls = st === 'ready' ? 'ok' : st === 'failed' ? 'err' : (st === 'starting' || st === 'installing') ? 'warn' : '';
        const statusTitle = st === 'ready' ? '引擎运行正常' : st === 'failed' ? ('引擎异常：' + (sc.lastError || '未知错误')) : '引擎状态：' + st;

        return el('header', { className: 'ptmod-hy-memory-topbar' },
          el('div', { className: 'ptmod-hy-memory-brand', title: statusTitle },
            el('span', { className: 'ptmod-hy-memory-dot ' + dotCls }),
            el('span', null, 'Hy-Memory')
          ),
          el('div', { className: 'ptmod-hy-memory-actions' },
            st !== 'ready'
              ? el('button', {
                  className: 'ptmod-hy-memory-btn sm primary',
                  disabled: state.busy || st === 'starting' || st === 'installing',
                  onClick: async () => {
                    state.busy = true; render();
                    try { await api('POST', '/api/sidecar/start'); notify('引擎已就绪'); } catch (e) { notify(e.message); }
                    state.busy = false; await refreshAll();
                  },
                }, st === 'installing' ? '初始化中…' : st === 'starting' ? '启动中…' : st === 'failed' ? '重试' : '启动')
              : null,
            el('button', {
              className: 'ptmod-hy-memory-iconbtn',
              title: '设置',
              'aria-label': '设置',
              onClick: async () => {
                state.settingsOpen = true;
                state.settingsModeDraft = state.status?.settings?.mode || 'lite';
                state.editingModelConfig = false;
                state.confirmEraseOpen = false;
                await refreshAll({ silent: true });
              },
            }, svgIcon([
              'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z',
              'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.604.852.997 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z',
            ]))
          )
        );
      }

      function renderRecallStrip() {
        const latest = state.recalls[0];
        if (!latest || !Array.isArray(latest.items) || latest.items.length === 0) return null;
        const used = state.recallUsage && Number(state.recallUsage.at) === Number(latest.at) && state.recallUsage.signal === 'likely_used';
        return el('div', { className: 'ptmod-hy-memory-recallbar' },
          el('div', {
            className: 'ptmod-hy-memory-recallbar-head',
            onClick: () => { state.recallExpanded = !state.recallExpanded; render(); },
          },
            el('div', { className: 'ptmod-hy-memory-row' },
              el('span', null, '本轮参考了 ' + latest.items.length + ' 条记忆'),
              used ? el('span', { className: 'ptmod-hy-memory-pill ok' }, '已采纳') : null
            ),
            el('span', { className: 'ptmod-hy-memory-muted' }, state.recallExpanded ? '收起 ▴' : '展开 ▾')
          ),
          state.recallExpanded
            ? el('div', { style: 'display:flex;flex-direction:column;gap:5px;padding-top:4px;border-top:1px solid var(--pt-border);' },
                latest.items.map((it) =>
                  el('div', { className: 'ptmod-hy-memory-muted', style: 'display:flex;gap:6px;align-items:flex-start;' },
                    el('span', { className: 'ptmod-hy-memory-pill ' + (it.tier || 'personal') }, tierLabel(it.tier)),
                    el('span', { className: 'ptmod-hy-memory-grow' }, it.preview || '')
                  )
                )
              )
            : null
        );
      }

      function renderMainView() {
        const searchInput = el('input', {
          className: 'ptmod-hy-memory-input ptmod-hy-memory-grow',
          placeholder: '搜索记忆…',
          value: state.searchQuery,
          onKeydown: async (e) => {
            if (e.key === 'Enter') {
              state.searchQuery = searchInput.value.trim();
              state.page = 1;
              await refreshMemories();
              render();
            }
          },
        });

        const searchBar = el('div', { className: 'ptmod-hy-memory-nowrap' },
          searchInput,
          el('button', {
            className: 'ptmod-hy-memory-iconbtn',
            title: '搜索',
            'aria-label': '搜索',
            onClick: async () => {
              state.searchQuery = searchInput.value.trim();
              state.page = 1;
              await refreshMemories();
              render();
            },
          }, svgIcon(['M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16Z', 'M21 21l-4.35-4.35'])),
          el('button', {
            className: 'ptmod-hy-memory-iconbtn',
            title: state.composerOpen ? '收起输入' : '记一条',
            'aria-label': '记一条',
            onClick: () => { state.composerOpen = !state.composerOpen; render(); },
          }, svgIcon(state.composerOpen ? ['M18 6 6 18', 'M6 6l12 12'] : ['M12 5v14', 'M5 12h14']))
        );

        let composer = null;
        if (state.composerOpen) {
          const area = el('textarea', {
            className: 'ptmod-hy-memory-textarea',
            placeholder: '写一条要记住的偏好或项目约定（⌘/Ctrl+Enter 保存）…',
            onKeydown: (e) => {
              if (e.key === 'Escape') { state.composerOpen = false; render(); }
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') void submitNew();
            },
          });
          const submitNew = async () => {
            const content = area.value.trim();
            if (!content) return;
            try {
              await api('POST', '/api/memory/add', {
                content,
                tier: state.composerTier,
                projectKey: state.selectedProject,
              });
              state.composerOpen = false;
              state.page = 1;
              notify('已记住');
              await refreshMemories();
              render();
            } catch (err) { notify(err.message); }
          };
          composer = el('div', { className: 'ptmod-hy-memory-card' },
            area,
            el('div', { className: 'ptmod-hy-memory-row' },
              el('button', {
                className: 'ptmod-hy-memory-btn sm' + (state.composerTier === 'personal' ? ' primary' : ''),
                onClick: () => { state.composerTier = 'personal'; render(); },
              }, '个人'),
              state.selectedProject
                ? el('button', {
                    className: 'ptmod-hy-memory-btn sm' + (state.composerTier === 'project' ? ' primary' : ''),
                    onClick: () => { state.composerTier = 'project'; render(); },
                  }, '项目')
                : null,
              el('span', { className: 'ptmod-hy-memory-grow' }),
              el('button', { className: 'ptmod-hy-memory-btn sm primary', onClick: submitNew }, '保存')
            )
          );
        }

        const total = state.allItems.length;
        const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
        const startIdx = (state.page - 1) * PAGE_SIZE;
        const pageItems = state.allItems.slice(startIdx, startIdx + PAGE_SIZE);

        const listBlock = total === 0
          ? el('div', { className: 'ptmod-hy-memory-empty' }, state.searchQuery ? '没有匹配的记忆。' : '还没有记忆，正常对话会自动无感沉淀，也可点右上角 + 手动记录。')
          : el('div', { className: 'ptmod-hy-memory-listscroll' },
              pageItems.map((item) => {
                const isEditing = state.editingId === item.id;
                const isExpanded = state.expandedIds.has(item.id);
                if (isEditing) {
                  const editArea = el('textarea', {
                    className: 'ptmod-hy-memory-textarea',
                    value: state.editingDraft,
                    onInput: (e) => { state.editingDraft = e.target.value; },
                    onKeydown: (e) => {
                      if (e.key === 'Escape') { state.editingId = ''; render(); }
                      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') void saveEdit();
                    },
                  });
                  const saveEdit = async () => {
                    const text = state.editingDraft.trim();
                    if (!text) return;
                    try {
                      await api('POST', '/api/memory/update', { id: item.id, content: text });
                      state.editingId = '';
                      notify('已更新');
                      await refreshMemories();
                      render();
                    } catch (err) { notify(err.message); }
                  };
                  return el('div', { className: 'ptmod-hy-memory-item' },
                    editArea,
                    el('div', { className: 'ptmod-hy-memory-row' },
                      el('span', { className: 'ptmod-hy-memory-grow' }),
                      el('button', { className: 'ptmod-hy-memory-btn sm', onClick: () => { state.editingId = ''; render(); } }, '取消'),
                      el('button', { className: 'ptmod-hy-memory-btn sm primary', onClick: saveEdit }, '保存')
                    )
                  );
                }

                return el('div', { className: 'ptmod-hy-memory-item' },
                  el('div', {
                    className: isExpanded ? 'ptmod-hy-memory-full' : 'ptmod-hy-memory-clamp',
                    onClick: () => {
                      if (isExpanded) state.expandedIds.delete(item.id);
                      else state.expandedIds.add(item.id);
                      render();
                    },
                  }, item.content),
                  el('div', { className: 'ptmod-hy-memory-meta' },
                    el('span', { className: 'ptmod-hy-memory-pill ' + (item.tier || 'personal') }, tierLabel(item.tier)),
                    el('span', { className: 'ptmod-hy-memory-grow' }),
                    item.tier === 'personal'
                      ? el('button', {
                          className: 'ptmod-hy-memory-btn ghost',
                          onClick: () => { state.editingId = item.id; state.editingDraft = item.content; render(); },
                        }, '编辑')
                      : null,
                    el('button', {
                      className: 'ptmod-hy-memory-btn ghost',
                      onClick: () => scheduleOptimisticDelete(item),
                    }, '删除')
                  )
                );
              })
            );

        const pager = total > PAGE_SIZE
          ? el('div', { className: 'ptmod-hy-memory-pager' },
              el('button', {
                className: 'ptmod-hy-memory-btn sm',
                disabled: state.page <= 1,
                onClick: () => { state.page = Math.max(1, state.page - 1); render(); },
              }, '上一页'),
              el('span', { className: 'ptmod-hy-memory-num' }, state.page + ' / ' + totalPages + ' · 共 ' + total + ' 条'),
              el('button', {
                className: 'ptmod-hy-memory-btn sm',
                disabled: state.page >= totalPages,
                onClick: () => { state.page = Math.min(totalPages, state.page + 1); render(); },
              }, '下一页')
            )
          : null;

        return [searchBar, composer, renderRecallStrip(), listBlock, pager];
      }

      function renderSettingsSheet() {
        const s = state.status?.settings || {};
        const projects = state.status?.projects || {};
        const projKeys = Object.keys(projects);
        const disabled = s.permissions?.disabledCaptureProjects || [];
        const isExcluded = Boolean(state.selectedProject && disabled.includes(state.selectedProject));
        const providers = state.status?.providers || [];
        const bytes = Number(state.status?.storageBytes || 0);
        const mb = (bytes / (1024 * 1024)).toFixed(2);
        const currentMode = state.settingsModeDraft || s.mode || 'lite';
        const isLite = currentMode === 'lite';
        const hasModelConfigured = Boolean(s.llm?.baseURL && s.llm?.model);

        const modeSelect = el('select', {
          className: 'ptmod-hy-memory-select',
          onChange: async (e) => {
            const nextMode = e.target.value;
            state.settingsModeDraft = nextMode;
            if (nextMode === 'lite') {
              state.editingModelConfig = false;
              try {
                await api('POST', '/api/settings', { mode: 'lite' });
                notify('已切换为 lite 模式');
                await refreshAll({ silent: true });
              } catch (err) { notify(err.message); }
            } else {
              state.editingModelConfig = !hasModelConfigured;
              render();
            }
          },
        },
          el('option', { value: 'lite', selected: currentMode === 'lite' }, 'lite（免 Key 本地运行）'),
          el('option', { value: 'pro', selected: currentMode === 'pro' }, 'pro（独立模型自动提炼）'),
          el('option', { value: 'ultra', selected: currentMode === 'ultra' }, 'ultra（深度提炼）')
        );

        const baseUrlInput = el('input', { className: 'ptmod-hy-memory-input', placeholder: 'OpenAI 兼容 Base URL', value: s.llm?.baseURL || '' });
        const modelInput = el('input', { className: 'ptmod-hy-memory-input', placeholder: '模型名（如 deepseek-chat / gpt-4.1-mini）', value: s.llm?.model || '' });
        const apiKeyInput = el('input', { className: 'ptmod-hy-memory-input', type: 'password', placeholder: s.llm?.hasApiKey ? '已保存独立 API Key（留空保持不变）' : '独立 API Key（0600 隔离存储）' });
        const apiKeyEnvInput = el('input', { className: 'ptmod-hy-memory-input', placeholder: '或填环境变量名（如 OPENAI_API_KEY）', value: s.llm?.apiKeyEnv || '' });

        const presetSelect = providers.length > 0
          ? el('select', {
              className: 'ptmod-hy-memory-select',
              onChange: (e) => {
                const picked = providers.find((p) => p.id === e.target.value);
                if (picked) {
                  baseUrlInput.value = picked.baseUrl || '';
                  if (picked.models?.[0]) modelInput.value = picked.models[0];
                  if (picked.protocol && !picked.protocol.startsWith('openai')) {
                    notify('提示：该供应商为 ' + picked.protocol + ' 协议，Hy-Memory SDK 需 OpenAI 兼容端点');
                  }
                }
              },
            },
              el('option', { value: '' }, '从 Powertools 元数据带入 Base URL（只读，不含密钥）…'),
              providers.map((p) => el('option', { value: p.id }, p.name + ' · ' + p.protocol + (p.protocol?.startsWith('openai') ? ' ✓' : '')))
            )
          : null;

        let modelSection = null;
        if (!isLite) {
          if (hasModelConfigured && !state.editingModelConfig) {
            modelSection = el('div', { className: 'ptmod-hy-memory-modelcard' },
              el('div', { className: 'ptmod-hy-memory-grow', style: 'min-width:0;display:flex;flex-direction:column;gap:3px;' },
                el('div', { className: 'ptmod-hy-memory-nowrap' },
                  el('span', { className: 'ptmod-hy-memory-section-title ptmod-hy-memory-ellipsis' }, s.llm.model),
                  el('span', { className: 'ptmod-hy-memory-pill ok' }, s.llm.hasApiKey ? '已配 Key' : (s.llm.apiKeyEnv || '环境变量'))
                ),
                el('div', { className: 'ptmod-hy-memory-muted ptmod-hy-memory-ellipsis', title: s.llm.baseURL }, s.llm.baseURL)
              ),
              el('div', { className: 'ptmod-hy-memory-row', style: 'flex-shrink:0;' },
                el('button', {
                  className: 'ptmod-hy-memory-btn sm',
                  onClick: () => { state.editingModelConfig = true; render(); },
                }, '修改'),
                el('button', {
                  className: 'ptmod-hy-memory-btn sm danger',
                  onClick: async () => {
                    try {
                      await api('POST', '/api/settings', {
                        mode: 'lite',
                        llm: { baseURL: '', model: '', apiKeyEnv: '', clearApiKey: true },
                      });
                      state.settingsModeDraft = 'lite';
                      state.editingModelConfig = false;
                      notify('已删除模型配置并切回 lite 模式');
                      await refreshAll({ silent: true });
                    } catch (e) { notify(e.message); }
                  },
                }, '删除')
              )
            );
          } else {
            modelSection = el('div', { style: 'display:flex;flex-direction:column;gap:7px;padding-top:2px;' },
              presetSelect ? el('div', { className: 'ptmod-hy-memory-field' }, el('span', { className: 'ptmod-hy-memory-label' }, 'Powertools 供应商元数据'), presetSelect) : null,
              el('div', { className: 'ptmod-hy-memory-field' }, el('span', { className: 'ptmod-hy-memory-label' }, 'Base URL'), baseUrlInput),
              el('div', { className: 'ptmod-hy-memory-field' }, el('span', { className: 'ptmod-hy-memory-label' }, '模型名称'), modelInput),
              el('div', { className: 'ptmod-hy-memory-field' }, el('span', { className: 'ptmod-hy-memory-label' }, '独立 API Key / 环境变量'), apiKeyInput, apiKeyEnvInput),
              el('div', { className: 'ptmod-hy-memory-row' },
                hasModelConfigured
                  ? el('button', { className: 'ptmod-hy-memory-btn sm', onClick: () => { state.editingModelConfig = false; render(); } }, '取消')
                  : null,
                el('button', {
                  className: 'ptmod-hy-memory-btn sm primary',
                  onClick: async () => {
                    const baseURL = baseUrlInput.value.trim();
                    const model = modelInput.value.trim();
                    if (!baseURL || !model) { notify('请填写 Base URL 与模型名称'); return; }
                    try {
                      await api('POST', '/api/settings', {
                        mode: currentMode,
                        llm: {
                          baseURL,
                          model,
                          ...(apiKeyInput.value.trim() ? { apiKey: apiKeyInput.value.trim() } : {}),
                          apiKeyEnv: apiKeyEnvInput.value.trim(),
                        },
                      });
                      state.editingModelConfig = false;
                      notify('模型配置已保存');
                      await refreshAll({ silent: true });
                    } catch (e) { notify(e.message); }
                  },
                }, '保存模型配置')
              )
            );
          }
        }

        return el('div', { className: 'ptmod-hy-memory-sheet' },
          el('header', { className: 'ptmod-hy-memory-topbar' },
            el('div', { className: 'ptmod-hy-memory-brand' }, '设置'),
            el('button', {
              className: 'ptmod-hy-memory-btn sm',
              onClick: async () => { state.settingsOpen = false; await refreshAll({ silent: true }); },
            }, '完成')
          ),
          el('div', { className: 'ptmod-hy-memory-body' },
            el('div', { className: 'ptmod-hy-memory-card' },
              el('span', { className: 'ptmod-hy-memory-section-title' }, '项目范围'),
              projKeys.length > 0
                ? el('div', { className: 'ptmod-hy-memory-nowrap' },
                    el('select', {
                      className: 'ptmod-hy-memory-select ptmod-hy-memory-grow',
                      onChange: (e) => { state.selectedProject = e.target.value; state.page = 1; render(); },
                    },
                      projKeys.map((k) => el('option', { value: k, selected: k === state.selectedProject }, projects[k]?.title || k))
                    ),
                    el('button', {
                      className: 'ptmod-hy-memory-btn sm' + (isExcluded ? ' danger' : ''),
                      onClick: async () => {
                        const next = isExcluded ? disabled.filter((x) => x !== state.selectedProject) : [...disabled, state.selectedProject];
                        await api('POST', '/api/settings', { permissions: { disabledCaptureProjects: next } });
                        notify(isExcluded ? '已恢复该项目捕获' : '已暂停该项目捕获');
                        await refreshAll({ silent: true });
                      },
                    }, isExcluded ? '恢复记忆' : '本项目不记忆')
                  )
                : el('div', { className: 'ptmod-hy-memory-muted' }, '对话后将自动绑定当前工作区。')
            ),
            el('div', { className: 'ptmod-hy-memory-card' },
              el('span', { className: 'ptmod-hy-memory-section-title' }, '运行模式'),
              modeSelect,
              modelSection
            ),
            el('div', { className: 'ptmod-hy-memory-card' },
              el('span', { className: 'ptmod-hy-memory-section-title' }, '数据与快照'),
              el('div', { className: 'ptmod-hy-memory-muted ptmod-hy-memory-ellipsis', title: state.status?.storagePath || '' }, '隔离目录：' + (state.status?.storagePath || '')),
              el('div', { className: 'ptmod-hy-memory-muted ptmod-hy-memory-num' }, '存储占用：' + mb + ' MB（全层级独立存储）'),
              el('div', { className: 'ptmod-hy-memory-row' },
                el('button', {
                  className: 'ptmod-hy-memory-btn sm primary',
                  onClick: async () => {
                    try {
                      const r = await api('POST', '/api/snapshots/export');
                      notify('已导出快照（' + r.count + ' 条）');
                      await refreshAll({ silent: true });
                    } catch (e) { notify(e.message); }
                  },
                }, '导出无损快照')
              ),
              state.snapshots.length > 0
                ? state.snapshots.slice(0, 6).map((sn) =>
                    el('div', { className: 'ptmod-hy-memory-nowrap' },
                      el('span', { className: 'ptmod-hy-memory-muted ptmod-hy-memory-ellipsis ptmod-hy-memory-grow', title: sn.name }, sn.name),
                      el('button', {
                        className: 'ptmod-hy-memory-btn sm',
                        onClick: async () => {
                          try { await api('POST', '/api/snapshots/restore', { name: sn.name, requireEmpty: false }); notify('已恢复快照'); }
                          catch (e) { notify(e.message); }
                        },
                      }, '恢复')
                    )
                  )
                : el('div', { className: 'ptmod-hy-memory-muted' }, '暂无快照。')
            ),
            el('div', { className: 'ptmod-hy-memory-card' },
              el('span', { className: 'ptmod-hy-memory-section-title', style: 'color:var(--pt-error);' }, '清空数据'),
              !state.confirmEraseOpen
                ? el('div', { className: 'ptmod-hy-memory-row' },
                    el('button', {
                      className: 'ptmod-hy-memory-btn sm danger',
                      onClick: () => { state.confirmEraseOpen = true; render(); },
                    }, '清空全部记忆数据')
                  )
                : el('div', { className: 'ptmod-hy-memory-confirm' },
                    el('span', null, '确认清空全部本地记忆（不可恢复）？'),
                    el('div', { className: 'ptmod-hy-memory-row' },
                      el('button', { className: 'ptmod-hy-memory-btn sm', onClick: () => { state.confirmEraseOpen = false; render(); } }, '取消'),
                      el('button', {
                        className: 'ptmod-hy-memory-btn sm danger',
                        onClick: async () => {
                          try {
                            await api('POST', '/api/danger/erase', { confirm: 'ERASE' });
                            state.confirmEraseOpen = false;
                            notify('已清空全部记忆数据');
                            await refreshAll({ silent: true });
                          } catch (e) { notify(e.message); }
                        },
                      }, '确认清空')
                    )
                  )
            ),
            el('div', { className: 'ptmod-hy-memory-meta', style: 'padding:2px 4px;' },
              el('span', { className: 'ptmod-hy-memory-grow' }, 'Hy-Memory v' + VERSION + ' · SDK ' + (state.status?.sidecar?.sdkVersion || '2.0.17')),
              el('button', {
                className: 'ptmod-hy-memory-btn ghost',
                onClick: async () => {
                  try { await api('POST', '/api/sidecar/stop'); await api('POST', '/api/sidecar/start'); notify('引擎已重启'); await refreshAll({ silent: true }); }
                  catch (e) { notify(e.message); }
                },
              }, '重启引擎')
            )
          )
        );
      }

      function renderToasts() {
        if (!state.toast && !state.pendingUndo) return null;
        return el('div', { className: 'ptmod-hy-memory-toast-wrap' },
          state.pendingUndo
            ? el('div', { className: 'ptmod-hy-memory-toast' },
                el('span', null, '已删除 1 条记忆（5 秒内可撤销）'),
                el('button', { className: 'ptmod-hy-memory-btn sm primary', onClick: undoDelete }, '撤销')
              )
            : null,
          state.toast
            ? el('div', { className: 'ptmod-hy-memory-toast' }, el('span', null, state.toast))
            : null
        );
      }

      function render() {
        const root = document.getElementById('app');
        const children = [
          renderTopbar(),
          el('main', { className: 'ptmod-hy-memory-body' }, renderMainView()),
          state.settingsOpen ? renderSettingsSheet() : null,
          renderToasts(),
        ].filter(Boolean);
        root.replaceChildren(...children);
      }

      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && state.settingsOpen) {
          state.settingsOpen = false;
          void refreshAll({ silent: true });
        }
      });

      setInterval(() => {
        if (document.hidden || state.settingsOpen || state.composerOpen || state.editingId || state.busy) return;
        void refreshAll({ silent: true });
      }, 15000);

      document.addEventListener('visibilitychange', () => {
        if (!document.hidden && !state.settingsOpen && !state.editingId) {
          void refreshAll({ silent: true });
        }
      });

      void refreshAll();
    })();
  </script>
</body>
</html>`
}
