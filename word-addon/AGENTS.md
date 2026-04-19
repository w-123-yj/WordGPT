# AGENTS.md

本文件只约束 `word-addon/` 目录。

## 目录职责

这里是 Word 任务窗格前端源码，直接运行在 Office WebView 中。

主要职责：

- 渲染会话与操作界面
- 读取 Word 当前选区、段落、页、全文
- 向本地服务发请求
- 展示浏览器桥接状态
- 把 AI 结果回插到 Word 文档

## 关键文件

- `taskpane.html`
  - 任务窗格 DOM 结构。

- `taskpane.js`
  - 核心逻辑主文件。
  - 包含状态管理、菜单、对话、轮询、Office API 调用、Prompt 管理、导出等逻辑。

- `styles.css`
  - 主样式文件。

- `commands.html`
  - Office 命令入口页面。

## 修改规则

1. 这是原生前端，不要默认拆成框架工程。

2. 网络请求默认走同源 `window.location.origin`，也就是本地桥接服务。
   如果改接口路径，要同步检查 `app/server.js`。

3. `taskpane.js` 是单文件大模块。
   增改逻辑时尽量沿用现有分区，不要把相近逻辑打散到很远的位置。

4. 涉及 Word 文档操作时，优先保持“失败可提示、成功可恢复”的行为。
   不要为了简化代码牺牲用户文档内容安全。

5. UI 文案当前以中文为主。
   新增界面文案保持同一语言风格。

## 典型联动

### 改发送/轮询/会话状态

同步检查：

- `taskpane.js`
- `app/server.js`

### 改浏览器连接状态展示

同步检查：

- `taskpane.js`
- `app/server.js`
- `browser/chatgpt_bridge.user.js`

### 改导出会话/保存到桌面

同步检查：

- `taskpane.js`
- `app/server.js`

## Office 环境注意事项

1. 代码运行环境不是普通浏览器页，部分 API 依赖 `Office.onReady()`。

2. 文档 URL、选区、页内容等能力，在不同 Word 版本上的稳定性可能不同。
   修改相关逻辑时，尽量保留当前的降级处理与错误提示。
