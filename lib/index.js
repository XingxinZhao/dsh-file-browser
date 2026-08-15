// dsh-file-browser — Host half
//
// 功能：为浏览器端文件浏览器提供目录列举与文件读取能力，并通过 `openPath`
// 让用户双击文件后用操作系统默认程序打开（Windows 为 Invoke-Item）。
//
// 与浏览器端通过 connection RPC 通道 `/fbr` 通信（authority: loopback）。端点：
//   - fs-tree  { path: string } -> { entries: [{name, type, path, size}] }
//   - fs-read  { path: string } -> { kind, content|dataUrl|size|message }
//     kind: 'text' | 'image' | 'binary' | 'too-large' | 'error'
//
// 预览安全边界：文本 ≤512KB、图片 ≤4MB（fs.readBytes 上限），大文件提示
// "双击用默认程序打开"，不会把大文件整体读进内存。

export const name = 'file-browser'

/** 硬依赖：等待 connection 服务（client-connection 的 node 半端）就绪后再 apply，确保 RPC 通道能注册。 */
export const inject = ['connection']

// ── 工具函数 ──────────────────────────────────────────────────────────────

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/** 手写 base64（避免依赖宿主 btoa 的 UTF-8 语义，保证二进制图片字节无损）。 */
function bytesToBase64(u8) {
  let out = ''
  let i = 0
  const len = u8.length
  while (i < len) {
    const b0 = u8[i++]
    const b1 = i < len ? u8[i++] : NaN
    const b2 = i < len ? u8[i++] : NaN
    out += B64_CHARS[b0 >> 2]
    out += B64_CHARS[((b0 & 3) << 4) | (isNaN(b1) ? 0 : b1 >> 4)]
    out += isNaN(b1) ? '=' : B64_CHARS[((b1 & 15) << 2) | (isNaN(b2) ? 0 : b2 >> 6)]
    out += isNaN(b2) ? '=' : B64_CHARS[b2 & 63]
  }
  return out
}

function joinPath(dir, name) {
  if (!dir) return name
  return dir.endsWith('/') || dir.endsWith('\\') ? dir + name : dir + '\\' + name
}

function isTooLarge(e) {
  const s = String((e && (e.code || e.message)) || e)
  return s.includes('FS_TOO_LARGE') || s.includes('too large')
}

function errMsg(e) {
  return String((e && e.message) || e)
}

function numOrNull(n) {
  return typeof n === 'number' ? n : null
}

// ── RPC 端点 ──────────────────────────────────────────────────────────────

/** 列出目录（目录优先、按名称排序）。所有字段归一化为 JSON 安全值。 */
async function fsTree(ctx, payload) {
  const fs = ctx.get('fs')
  const path = payload && typeof payload.path === 'string' ? payload.path : ''
  if (!path) return { entries: [], error: '缺少路径' }
  if (!fs) return { entries: [], error: 'fs 服务不可用' }
  let target
  try {
    target = await fs.resolve(path)
  } catch (e) {
    return { entries: [], error: errMsg(e) }
  }
  let info
  try {
    info = await fs.stat(target)
  } catch (e) {
    return { entries: [], error: errMsg(e) }
  }
  if (!info) return { entries: [], error: '路径不存在' }
  if (info.type !== 'directory') return { entries: [], error: '不是目录' }
  let dirEntries
  try {
    dirEntries = await fs.listDir(target)
  } catch (e) {
    return { entries: [], error: errMsg(e) }
  }
  const entries = []
  for (const e of dirEntries) {
    entries.push({ name: String(e.name), type: String(e.type), path: joinPath(path, e.name), size: numOrNull(e.size) })
  }
  entries.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'directory' ? -1 : 1
    return a.name.localeCompare(b.name)
  })
  return { entries }
}

/** 读取单个文件用于预览：文本 / 图片(dataURL) / 二进制 / 过大。 */
async function fsRead(ctx, payload) {
  const fs = ctx.get('fs')
  const path = payload && typeof payload.path === 'string' ? payload.path : ''
  if (!path) return { kind: 'error', message: '缺少路径' }
  if (!fs) return { kind: 'error', message: 'fs 服务不可用' }
  let target
  try {
    target = await fs.resolve(path)
  } catch (e) {
    return { kind: 'error', message: errMsg(e) }
  }
  let info
  try {
    info = await fs.stat(target)
  } catch (e) {
    return { kind: 'error', message: errMsg(e) }
  }
  if (!info) return { kind: 'error', message: '路径不存在' }
  if (info.type !== 'file') return { kind: 'error', message: '不是文件' }

  const lower = path.toLowerCase()
  const isImage = /\.(png|jpe?g|gif|webp|bmp|svg|ico)$/.test(lower)
  const maxText = 512 * 1024
  const maxImage = 4 * 1024 * 1024
  const size = numOrNull(info.size)

  if (isImage) {
    let bytes
    try {
      bytes = await fs.readBytes(target, undefined, maxImage)
    } catch (e) {
      if (isTooLarge(e)) return { kind: 'too-large', size }
      return { kind: 'error', message: errMsg(e) }
    }
    const mime = {
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.gif': 'image/gif',
      '.webp': 'image/webp',
      '.bmp': 'image/bmp',
      '.svg': 'image/svg+xml',
      '.ico': 'image/x-icon',
    }
    const ext = lower.slice(lower.lastIndexOf('.'))
    return { kind: 'image', dataUrl: 'data:' + (mime[ext] || 'image/png') + ';base64,' + bytesToBase64(bytes), size }
  }

  let bytes
  try {
    bytes = await fs.readBytes(target, undefined, maxText)
  } catch (e) {
    if (isTooLarge(e)) return { kind: 'too-large', size }
    return { kind: 'error', message: errMsg(e) }
  }
  // NUL 字节探测：二进制文件（含 UTF-16、docx/xlsx 等）不做文本预览。
  let hasNul = false
  const probe = Math.min(bytes.length, 8192)
  for (let i = 0; i < probe; i++) {
    if (bytes[i] === 0) {
      hasNul = true
      break
    }
  }
  if (hasNul) return { kind: 'binary', size }
  let text
  try {
    text = new TextDecoder('utf-8').decode(bytes)
  } catch (e) {
    return { kind: 'binary', size }
  }
  return { kind: 'text', content: text, truncated: false, size }
}

// ── 插件入口 ──────────────────────────────────────────────────────────────

export function apply(ctx) {
  const connection = ctx.get('connection')
  if (!connection || !connection.rpc || typeof connection.rpc.handle !== 'function') {
    console.warn('file-browser: connection service unavailable; host RPC disabled')
    return
  }
  ctx.effect(() =>
    connection.rpc.handle(
      '/fbr',
      async (endpoint, payload) => {
        try {
          if (endpoint === 'fs-tree') return { ok: true, value: await fsTree(ctx, payload) }
          if (endpoint === 'fs-read') return { ok: true, value: await fsRead(ctx, payload) }
          return { ok: false, error: { code: 'internal', message: 'unknown endpoint: ' + endpoint, details: {} } }
        } catch (e) {
          return { ok: false, error: { code: 'internal', message: errMsg(e), details: {} } }
        }
      },
      { authority: 'loopback' },
    ),
  )
}
