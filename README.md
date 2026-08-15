# dsh-file-browser

> DSH（DeepSeek Harness）插件：在 Web 界面里浏览工作区文件——**单击预览文本/图片/代码，双击用本地默认程序打开**（Word、Excel、PDF 等由你的本地 Office 直接接管，插件不做内容解析）。

## 功能

- **工作区目录树**：会话标题栏 📁 打开右侧文件面板，根目录为当前会话的工作目录；懒加载子目录，↑ 可上溯，⟳ 刷新
- **单击预览**：文本/代码（UTF-8，≤512KB）、图片（PNG/JPG/GIF/WebP/SVG 等，≤4MB，Host 读取转 data URL，不依赖网络）
- **双击打开**：调用 DSH 内置的 `openPath`（Windows `Invoke-Item` / macOS `open` / Linux `xdg-open`）——`.docx` 用 Word、`.xlsx` 用 Excel、`.pdf` 用本地阅读器，由操作系统默认程序接管
- **可固定侧栏**：面板接管官方右侧 `details` 列（flex 布局）——打开时**聊天框自动向左让位**，和左侧会话框同一机制；宽度可用悬浮把手拖拽；面板状态在开关之间保留
- **主题自适应**：使用 DSH 官方主题 token（`--dsw-alias-*`），浅色/深色自动跟随；字号跟随系统
- **安全**：预览读取有大小上限，不会把大文件读进内存；打开外部程序由用户主动触发

## 工作原理

```
浏览器端（lib/client.js）                      Host 端（lib/index.js）
┌─────────────────────────────┐   POST /fbr   ┌───────────────────────────────┐
│ 📁 标题栏按钮 + details 面板  │ ─────────────▶ │ connection.rpc.handle('/fbr') │
│ connection.rpc.call('/fbr',  │ ◀───────────── │  - fs-tree: 目录列举           │
│   'fs-tree' / 'fs-read')     │  { ok, value } │  - fs-read: 文本/图片预览读取    │
│ workspaces.openPath(path)   │                │ （打开外部程序走官方 openPath） │
└─────────────────────────────┘                └───────────────────────────────┘
```

- 通信：DSH 的 Connection RPC 通道机制（`/fbr`，`authority: loopback`，仅接受本机回环页面）
- 文件访问：Host `fs` 服务（`resolve` / `stat` / `listDir` / `readBytes`），读取有界（文本 512KB、图片 4MB）
- 外部打开：客户端 `workspaces.openPath`（官方 API，Windows 用 `Invoke-Item` 调系统默认程序）
- 布局：接管官方 `details` 槽位（single），不重新声明其子槽位，因此官方 ToolDetails 不会挂载出错；**停用本插件后详情栏自动还原为官方"工具调用详情"视图**（这是本插件唯一的功能取舍）

## 安装

> 前提：DSH Web 部署（`dsh --profile web`）。

1. 克隆 / 复制本项目到 DSH profile 的 node_modules：

   ```bash
   git clone https://github.com/<你的用户名>/dsh-file-browser.git
   cp -r dsh-file-browser "$HOME/.dsh/profiles/web/node_modules/"
   # 或：在 profiles/web 下执行 pnpm add <本地路径>
   ```

2. 在 `$HOME/.dsh/profiles/web/cordis.patch.yml` 追加一行（`name` 为包名）：

   ```yaml
   - id: file-browser
     name: 'dsh-file-browser'
   ```

3. 重启 DSH（`dsh --profile web`）。

> 若发布到 npm，把 `package.json` 的 `name` 改为带 scope 的包名（如 `@you/dsh-file-browser`），
> 并同步修改 `cordis.patch.yml` 中的 `name` 与 `lib/client.js` 里的 bundle `id`。

## 使用

1. 点击会话标题栏的 **📁**（打开后变为 🗂）→ 右侧出现文件面板，聊天框自动左移让位
2. 点击文件夹展开/折叠；点击文件在底部预览
3. **双击文件** → 本地默认程序打开（Word/Excel/PDF…）
4. 再点 📁 或面板 **✕** 关闭，聊天框恢复全宽

## 依赖

| 依赖 | 用途 |
|---|---|
| `@deepseek-ai/cordis` | 插件框架 |
| `@deepseek-ai/dsh-client-connection` | Host↔Client RPC 通道 + `host.openPath` 兜底 |
| `@deepseek-ai/dsh-client-runtime` | 客户端 `useSessions`（cwd）、`workspaces.openPath` |
| `@deepseek-ai/dsh-client-ui-layout` | `layout.openDetails/closeDetails`（details 列开关） |
| `@deepseek-ai/dsh-client-ui-slots` | 客户端 Slot 系统 |
| `react` | 客户端渲染 |

全部为 peerDependencies，由 DSH 宿主提供，插件本身零运行时依赖。

## 许可

MIT
