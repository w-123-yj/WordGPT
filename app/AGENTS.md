# AGENTS.md

本文件只约束 `app/` 目录。

## 目录职责

`app/` 是本地桥接服务与发布工具目录，负责：

- 提供本地 HTTP 服务
- 托管 `word-addon/` 与 `browser/` 的静态资源
- 管理会话、任务和浏览器控制命令
- 构建运行时资源与交付包

## 关键文件

- `server.js`
  - 本地服务入口。
  - 包含接口定义、静态资源分发、会话缓存、任务队列、浏览器桥接协议。

- `tools/build-runtime-assets.js`
  - 从源码目录复制并混淆前端运行时资源到 `app/runtime/`。

- `tools/prepare-delivery.js`
  - 组装发布目录 `WordGPT-Release/`，也就是发布版交付目录。

- `tests/server.test.js`
  - 当前最小 smoke test，验证服务启动后的基础行为。

## 修改规则

1. `server.js` 改接口时，要假设 `word-addon/` 和 `browser/` 都可能需要同步。

2. `app/runtime/` 如果存在，属于构建产物。
   不要把它当源码长期维护。

3. 这是 CommonJS 项目。
   除非用户明确要求升级，否则继续使用 `require` / `module.exports` 风格。

4. 发布脚本目前默认 Windows 交付。
   `build:release` 里已经固定了 `pkg` 的目标平台和输出位置，修改前先确认是否真要改变交付方式。

## 高风险改动提醒

### 改 `/zoterogpt`

这是浏览器桥接的核心接口。
只要修改：

- `action` 名称
- 返回 JSON 字段
- 任务状态
- 控制命令类型

就必须同步检查：

- `browser/chatgpt_bridge.user.js`
- 相关文档

### 改静态资源加载

`STATIC_DIRS` 同时支持运行时目录和源码目录回退。
如果修改这里，要确认：

- 开发态还能直接跑源码
- 发布态还能读取 `runtime/`
- `manifest.xml` 指向的页面还能访问

### 改测试环境

当前测试会用独立环境变量启动服务，避免被本机已有配置干扰。
如果修改启动方式或端口读取逻辑，要同步检查 `tests/server.test.js` 是否仍能独立运行。
