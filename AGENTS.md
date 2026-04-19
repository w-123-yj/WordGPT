# AGENTS.md

本文件给进入本项目的 AI / 自动化修改工具提供项目级约束，目标是让修改可落地、可维护、可交付。

## 项目定位

这是一个桌面 Word 外接程序项目，不是纯前端网页项目，也不是纯 Node 服务项目。

完整链路是：

`Word -> manifest.xml -> 本地服务(app/server.js) -> Word 前端(word-addon/) -> 浏览器用户脚本(browser/) -> ChatGPT`

源码默认可直接运行。

术语约定：

- 源码版
  - 指整个 `WordGPT` 项目目录
- 发布版
  - 指 `WordGPT-Release/` 这个交付目录

## 先看哪些文件

第一次接手时，建议按这个顺序读：

1. `README.md`
2. `manifest.xml`
3. `app/server.js`
4. `word-addon/taskpane.js`
5. `browser/chatgpt_bridge.user.js`
6. `docs/详细操作指南.md`

## 目录职责

### 根目录

- `manifest.xml`
  - Word 外接程序清单。
  - 改端口、资源路径、按钮标题时要检查这里。

### `word-addon/`

- Word 任务窗格前端源码。
- 主文件是 `taskpane.js`，页面和样式分别是 `taskpane.html`、`styles.css`。
- 这里处理 UI、Word 文档读写、Prompt 管理、轮询展示等。

### `browser/`

- Tampermonkey 用户脚本源码。
- 负责 ChatGPT 网页自动化、跨标签页锁、轮询、结果抓取和控制命令执行。

### `app/`

- 本地桥接服务和发布工具。
- `server.js` 是核心服务。
- `tools/` 是构建、打包工具。
- `tests/` 是当前最小测试目录。

### `docs/`

- 人类维护者说明。
- 修改项目结构、开发流程、发布流程时，要同步更新文档。

## 修改原则

1. 优先修改源码目录，不要直接修改构建产物。
   源码目录是 `word-addon/`、`browser/`、`app/`。
   `app/runtime/` 和 `WordGPT-Release/` 如果存在，应视为构建输出。

2. 涉及桥接协议时，默认检查两端。
   凡是 `/zoterogpt` 的 `action`、任务状态、控制命令、字段名发生变化，至少同步检查：
   - `app/server.js`
   - `browser/chatgpt_bridge.user.js`
   - 必要时 `word-addon/taskpane.js`

3. 涉及端口和静态资源路径时，默认检查三处。
   - `manifest.xml`
   - `app/server.js`
   - 启动说明文档

4. 这是原生 JS 项目。
   不要默认引入 React、TypeScript、打包器或新的运行时依赖，除非用户明确要求进行架构升级。

## 推荐的改动落点

### 需求：改 Word 面板 UI / 交互

优先看：

- `word-addon/taskpane.html`
- `word-addon/taskpane.js`
- `word-addon/styles.css`

### 需求：改 Word 文档读取、插入、回填逻辑

优先看：

- `word-addon/taskpane.js`

### 需求：改浏览器自动发送、抓取回复、切换聊天

优先看：

- `browser/chatgpt_bridge.user.js`
- `app/server.js`

### 需求：改发布内容

优先看：

- `app/tools/build-runtime-assets.js`
- `app/tools/prepare-delivery.js`
- `README.md`
- `docs/详细操作指南.md`

### 需求：补测试或回归验证

优先看：

- `app/tests/server.test.js`
- `app/package.json`

## 提交前自查

如果改的是功能代码，至少确认这些问题：

1. 这次改动是否误改到了构建产物，而没有改源码？
2. 这次改动是否破坏了 `Word -> 本地服务 -> 浏览器` 之间的字段约定？
3. 这次改动是否需要同步更新 `README.md` 或 `docs/` 下的说明？
4. 如果改了启动或发布行为，命令文档是否仍然成立？

## 文档维护要求

以下情况应同步更新说明文档：

- 目录结构变化
- 启动步骤变化
- 发布步骤变化
- 入口文件变化
- AI 修改边界发生变化

如果只改了内部实现，但不影响阅读与接手，可以不更新文档。
