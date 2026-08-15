// dsh-file-browser — Client half（浏览器 bundle）
//
// 本文件是预构建的客户端 bundle：以 window.__ModuleLoader__.load({ id, factory })
// 注册，由 DSH 的 client-modules 节点扫描（package.json 的 dsh.client 字段）纳入
// window.__DSH_BOOT__ 并在 /plugins/<id>/client.js 提供。
//
// UI：
//   - 会话标题栏右侧新增 📁 按钮（conversation.session.header.actions）
//   - 接管官方右侧 details 栏（flex 布局：打开时聊天框自动让位，宽度可拖拽），
//     渲染工作区目录树：单击预览文本/图片/代码，双击调用 openPath 用本地默认
//     程序打开（Word/Excel/PDF 由操作系统接管，插件不做内容解析）。
//
// 取舍：details 栏原本是"工具调用详情"视图；停用本插件后自动还原。

window.__ModuleLoader__.load({
  id: 'dsh-file-browser',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports

    const React = require('react')

    // ── 工具 ──────────────────────────────────────────────────────────────

    function fmtSize(n) {
      if (typeof n !== 'number' || n < 0) return ''
      if (n < 1024) return n + ' B'
      if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB'
      return (n / (1024 * 1024)).toFixed(2) + ' MB'
    }

    function dirname(p) {
      if (typeof p !== 'string' || !p) return null
      const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'))
      if (i <= 0) return null
      const d = p.slice(0, i)
      return d.length >= 2 ? d : null
    }

    let ctxRef = null

    /** 调用 Host RPC（connection 通道 /fbr），失败时抛错。 */
    async function rpc(endpoint, payload) {
      const conn = ctxRef ? ctxRef.get('connection') : null
      if (!conn || !conn.rpc || typeof conn.rpc.call !== 'function') {
        throw new Error('connection service unavailable')
      }
      const res = await conn.rpc.call('/fbr', endpoint, payload || {})
      if (res && res.ok) return res.value
      throw new Error((res && res.error && res.error.message) || 'rpc failed')
    }

    /** 用操作系统默认程序打开路径（Windows: Invoke-Item；macOS: open；Linux: xdg-open）。 */
    function openExternal(path) {
      if (ctxRef) {
        const workspaces = ctxRef.get('workspaces')
        if (workspaces && typeof workspaces.openPath === 'function') {
          return workspaces.openPath(path).catch((e) => console.error('openPath failed', e))
        }
        const conn = ctxRef.get('connection')
        if (conn && conn.api && conn.api.host && typeof conn.api.host.openPath === 'function') {
          return conn.api.host.openPath({ path }).catch((e) => console.error('host.openPath failed', e))
        }
      }
      console.error('no openPath capability')
      return Promise.resolve()
    }

    // ── 面板开关（标题栏按钮与 details 面板共享）────────────────────────

    let panelState = { open: false }
    const panelSubs = new Set()
    function setPanel(next) {
      panelState = next
      for (const fn of panelSubs) fn(panelState)
    }
    function usePanel() {
      const [s, setS] = React.useState(panelState)
      React.useEffect(() => {
        panelSubs.add(setS)
        return () => {
          panelSubs.delete(setS)
        }
      }, [])
      return s
    }

    // ── 标题栏按钮 ────────────────────────────────────────────────────────

    function FileBrowserButton(props) {
      const sessionId = props && props.props ? props.props.sessionId : undefined
      const useSessions =
        props && props.props && typeof props.props.useSessions === 'function' ? props.props.useSessions : null
      const cwd = useSessions
        ? useSessions((s) =>
            sessionId && s && s.byId && s.byId[sessionId] ? s.byId[sessionId].cwd : undefined,
          ) || undefined
        : undefined
      const state = usePanel()
      const layout = ctxRef ? ctxRef.get('layout') : null
      return React.createElement(
        'button',
        {
          className: 'fbr-btn',
          type: 'button',
          title: '文件浏览器：单击预览，双击用本地默认程序打开',
          onClick: () => {
            if (state.open) {
              setPanel({ open: false })
              if (layout && layout.closeDetails) layout.closeDetails()
            } else {
              setPanel({ open: true })
              if (layout && layout.openDetails) layout.openDetails()
            }
          },
        },
        state.open ? '🗂' : '📁',
      )
    }

    // ── 文件树 + 预览 ─────────────────────────────────────────────────────

    function FileDrawerBody(props) {
      const cwd = props.cwd
      const onClose = props.onClose
      const [base, setBase] = React.useState(cwd)
      const [dirs, setDirs] = React.useState({})
      const [expanded, setExpanded] = React.useState({})
      const [selected, setSelected] = React.useState(null)
      const [preview, setPreview] = React.useState(null)

      async function loadDir(path) {
        setDirs((d) => ({ ...d, [path]: { entries: [], loading: true, error: null } }))
        let res
        try {
          res = await rpc('fs-tree', { path })
        } catch (e) {
          setDirs((d) => ({ ...d, [path]: { entries: [], loading: false, error: String((e && e.message) || e) } }))
          return
        }
        if (res && res.error) {
          setDirs((d) => ({ ...d, [path]: { entries: [], loading: false, error: res.error } }))
          return
        }
        setDirs((d) => ({ ...d, [path]: { entries: (res && res.entries) || [], loading: false, error: null } }))
      }

      React.useEffect(() => {
        setBase(cwd)
        setDirs({})
        setExpanded({})
        setSelected(null)
        setPreview(null)
        if (cwd) loadDir(cwd)
      }, [cwd])

      function toggleDir(path) {
        if (expanded[path]) {
          const next = { ...expanded }
          delete next[path]
          setExpanded(next)
          return
        }
        setExpanded((e) => ({ ...e, [path]: true }))
        if (!dirs[path] || !dirs[path].entries) loadDir(path)
      }

      async function selectFile(path, name) {
        setSelected({ path, name })
        setPreview({ loading: true })
        let res
        try {
          res = await rpc('fs-read', { path })
        } catch (e) {
          setPreview({ loading: false, kind: 'error', message: String((e && e.message) || e) })
          return
        }
        setPreview({ loading: false, ...(res && typeof res === 'object' ? res : { kind: 'error', message: '无响应' }) })
      }

      function renderRows(path, depth) {
        const d = dirs[path]
        const rows = []
        if (!d) {
          rows.push(React.createElement('div', { className: 'fbr-note', key: 'init' }, '加载中…'))
          return rows
        }
        if (d.loading && !d.entries.length) rows.push(React.createElement('div', { className: 'fbr-note', key: 'load' }, '加载中…'))
        if (d.error) rows.push(React.createElement('div', { className: 'fbr-note', key: 'err' }, d.error))
        for (const e of d.entries || []) {
          const indent = { paddingLeft: 8 + depth * 14 }
          if (e.type === 'directory') {
            const isOpen = !!expanded[e.path]
            rows.push(
              React.createElement(
                'div',
                { className: 'fbr-row', style: indent, key: e.path, onClick: () => toggleDir(e.path), title: e.name },
                React.createElement('span', { className: 'fbr-arrow' }, isOpen ? '▾' : '▸'),
                React.createElement('span', { className: 'fbr-ic' }, '📁'),
                React.createElement('span', { className: 'fbr-name' }, e.name),
              ),
            )
            if (isOpen) rows.push(...renderRows(e.path, depth + 1))
          } else {
            const isSel = selected && selected.path === e.path
            rows.push(
              React.createElement(
                'div',
                {
                  className: 'fbr-row' + (isSel ? ' fbr-row-selected' : ''),
                  style: indent,
                  key: e.path,
                  onClick: () => selectFile(e.path, e.name),
                  onDoubleClick: () => openExternal(e.path),
                  title: e.name + '（双击用本地默认程序打开）',
                },
                React.createElement('span', { className: 'fbr-arrow' }, ''),
                React.createElement('span', { className: 'fbr-ic' }, '📄'),
                React.createElement('span', { className: 'fbr-name' }, e.name),
                React.createElement('span', { className: 'fbr-size' }, fmtSize(e.size)),
              ),
            )
          }
        }
        return rows
      }

      const head = React.createElement(
        'div',
        { className: 'fbr-head' },
        React.createElement(
          'button',
          {
            className: 'fbr-btn2',
            type: 'button',
            title: '上级目录',
            disabled: !dirname(base),
            onClick: () => {
              const up = dirname(base)
              if (up) {
                setBase(up)
                setDirs({})
                setExpanded({})
                setSelected(null)
                setPreview(null)
                loadDir(up)
              }
            },
          },
          '↑',
        ),
        React.createElement(
          'button',
          {
            className: 'fbr-btn2',
            type: 'button',
            title: '刷新',
            onClick: () => {
              setDirs({})
              setExpanded({})
              loadDir(base)
            },
          },
          '⟳',
        ),
        React.createElement('span', { className: 'fbr-path', title: base || '' }, base || (cwd ? '工作目录不可用' : '当前会话没有工作目录')),
        React.createElement(
          'button',
          { className: 'fbr-btn2', type: 'button', title: '关闭面板', onClick: () => onClose && onClose() },
          '✕',
        ),
      )

      const tree = React.createElement(
        'div',
        { className: 'fbr-tree' },
        base ? renderRows(base, 0) : React.createElement('div', { className: 'fbr-note' }, '当前会话没有工作目录'),
      )

      let pv = null
      if (preview && preview.loading) {
        pv = React.createElement('div', { className: 'fbr-pv' }, React.createElement('div', { className: 'fbr-note' }, '加载预览…'))
      } else if (preview) {
        const titleRow = React.createElement(
          'div',
          { className: 'fbr-pv-title' },
          React.createElement('span', { className: 'fbr-pv-name' }, selected ? selected.name : ''),
          React.createElement(
            'button',
            { className: 'fbr-btn2', type: 'button', onClick: () => selected && openExternal(selected.path) },
            '默认程序打开',
          ),
        )
        let body = null
        if (preview.kind === 'text') body = React.createElement('pre', { className: 'fbr-pre' }, preview.content)
        else if (preview.kind === 'image')
          body = React.createElement('img', { className: 'fbr-img', src: preview.dataUrl, alt: selected ? selected.name : '' })
        else if (preview.kind === 'binary')
          body = React.createElement('div', { className: 'fbr-note' }, '二进制文件，无法在浏览器中预览。双击文件或点击“默认程序打开”。')
        else if (preview.kind === 'too-large')
          body = React.createElement(
            'div',
            { className: 'fbr-note' },
            '文件过大（' + fmtSize(preview.size) + '），已跳过浏览器预览。双击文件或点击“默认程序打开”。',
          )
        else if (preview.kind === 'error') body = React.createElement('div', { className: 'fbr-note' }, preview.message || '读取失败')
        pv = React.createElement('div', { className: 'fbr-pv' }, titleRow, body)
      }

      return React.createElement('div', { className: 'fbr-body' }, head, tree, pv)
    }

    // ── details 栏面板（可固定右侧栏）───────────────────────────────────

    function DetailsPanel(props) {
      const sessionId = props && props.sessionId
      const useSessions = props && typeof props.useSessions === 'function' ? props.useSessions : null
      const cwd = useSessions
        ? useSessions((s) =>
            sessionId && s && s.byId && s.byId[sessionId] ? s.byId[sessionId].cwd : undefined,
          ) || undefined
        : undefined
      const layout = ctxRef ? ctxRef.get('layout') : null
      const close = () => {
        setPanel({ open: false })
        if (layout && layout.closeDetails) layout.closeDetails()
      }
      return React.createElement(
        'div',
        { className: 'fbr-col' },
        React.createElement(FileDrawerBody, { key: cwd || sessionId || 'none', cwd: cwd || null, onClose: close }),
      )
    }

    // ── 插件入口 ──────────────────────────────────────────────────────────

    const CSS =
      '.fbr-col{height:100%;display:flex;flex-direction:column;min-height:0;background:var(--dsw-alias-bg-base,#ffffff);color:var(--dsw-alias-label-primary,#1c1c22)}.fbr-body{display:flex;flex-direction:column;height:100%;min-height:0}.fbr-head{display:flex;align-items:center;gap:6px;padding:10px 12px;border-bottom:1px solid var(--dsw-alias-border-l1,#e4e4ea);flex:none}.fbr-path{flex:1;min-width:0;font-size:.85em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--dsw-alias-label-secondary,#5c5c66)}.fbr-tree{flex:1;overflow:auto;padding:4px 0;min-height:120px}.fbr-row{display:flex;align-items:center;gap:4px;padding:4px 8px;cursor:pointer;white-space:nowrap;border-radius:6px;user-select:none}.fbr-row:hover{background:var(--dsw-alias-bg-layer-2,#f0f0f4)}.fbr-row-selected{background:var(--dsw-alias-bg-overlay,#e8e8ee)}.fbr-arrow{width:14px;flex:none;color:var(--dsw-alias-label-secondary,#5c5c66);font-size:.7em;text-align:center}.fbr-ic{flex:none;font-size:1em}.fbr-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis}.fbr-size{flex:none;color:var(--dsw-alias-label-secondary,#5c5c66);font-size:.8em;margin-left:6px}.fbr-pv{border-top:1px solid var(--dsw-alias-border-l1,#e4e4ea);max-height:40%;overflow:auto;padding:8px 10px;background:var(--dsw-alias-bg-base,#f7f7fa)}.fbr-pv-title{font-size:.85em;color:var(--dsw-alias-label-secondary,#5c5c66);margin-bottom:6px;display:flex;justify-content:space-between;gap:8px;align-items:center}.fbr-pv-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.fbr-pre{margin:0;font-family:ui-monospace,Consolas,monospace;font-size:.875em;line-height:1.5;white-space:pre-wrap;word-break:break-all;max-height:30vh;overflow:auto;color:var(--dsw-alias-label-primary,#1c1c22)}.fbr-img{max-width:100%;max-height:30vh;object-fit:contain;display:block;margin:0 auto}.fbr-note{color:var(--dsw-alias-label-secondary,#5c5c66);font-size:.85em;line-height:1.6;padding:6px 4px}.fbr-btn{cursor:pointer;border:none;background:none;color:var(--dsw-alias-label-secondary,#5c5c66);font-size:1em;padding:4px 6px;border-radius:6px}.fbr-btn:hover{background:var(--dsw-alias-bg-layer-2,#f0f0f4);color:var(--dsw-alias-label-primary,#1c1c22)}.fbr-btn2{cursor:pointer;border-radius:6px;border:1px solid var(--dsw-alias-border-l2,#d0d0d8);background:transparent;color:var(--dsw-alias-label-secondary,#5c5c66);padding:2px 8px;font-size:.85em;flex:none}.fbr-btn2:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2,#f0f0f4);color:var(--dsw-alias-label-primary,#1c1c22)}.fbr-btn2:disabled{cursor:default;opacity:.5}'

    function apply(ctx) {
      ctxRef = ctx
      // 注入样式并随插件卸载自动移除。
      ctx.effect(() => {
        const el = document.createElement('style')
        el.id = 'dsh-fbr-css'
        el.textContent = CSS
        document.head.appendChild(el)
        return () => {
          el.remove()
        }
      })
      const slots = ctx.get('slots')
      if (slots === undefined) return
      slots.inject('conversation.session.header.actions', () =>
        slots.register(
          { name: 'conversation.session.header.actions', id: 'file-browser', order: 30, label: '文件' },
          (props) => React.createElement(FileBrowserButton, { props }),
        ),
      )
      slots.inject('details', () => slots.register({ name: 'details', priority: -1 }, DetailsPanel))
    }

    exports.name = 'file-browser'
    exports.apply = apply
    return module.exports
  },
})
