# WordGPT

## 项目介绍

WordGPT 是一个基于 Word 外接程序的本地 AI 写作辅助项目，完整链路如下：

`Word 插件 -> 本地桥接服务 -> Tampermonkey 脚本 -> ChatGPT 网页`

Word 面板本身不直接访问 ChatGPT，而是先把任务发给本地桥接服务，再由浏览器里的 Tampermonkey 脚本操作 ChatGPT 页面，最后把结果回传给 Word。

这个项目最大的优势，不是把 Word 接到某个 API 上，而是直接把本地 Word 和已经登录的网页 ChatGPT 连起来。

也就是说：

- 不需要 OpenAI API Key
- 不走 API 调用链路
- 直接复用你浏览器里正在使用的 ChatGPT 网页能力
- 在 Word 侧栏里就能和网页 GPT 持续对话，并把结果丝滑回填到文档

如果你平时就是在网页里用 ChatGPT，这套方案的价值就在于：把 Word 软件和网页 GPT 真正打通了，而不是另起一套接口调用体系。

## 界面预览

### 主面板

![WordGPT 主面板](assets/wordgpt-panel.png)

### Prompt 与菜单

![WordGPT Prompt 菜单](assets/wordgpt-prompt.png)

![WordGPT 更多操作菜单](assets/wordgpt-menu.png)

### 插入与历史

![WordGPT 插入菜单](assets/wordgpt-insert.png)

![WordGPT 历史会话](assets/wordgpt-history.png)

本文档里有两个很重要的术语：

- 源码版
  - 指整个项目目录，也就是你克隆或下载下来的完整仓库
  - 里面包含 `manifest.xml`、`word-addon/`、`browser/`、`app/`、`assets/` 等全部源码、脚本和项目素材
  - 适合开发、调试、修改功能和重新打包
- 发布版
  - 指 `WordGPT-Release/` 这个交付目录
  - 里面通常只包含 `WordGPT-Bridge.exe`、`manifest.xml`、`browser\chatgpt_bridge.user.js` 和交付说明
  - 适合终端用户直接安装使用

为了避免把本机目录写死，下面统一使用这些占位符：

- `<项目根目录>`
  - 指源码版根目录
  - 目录名建议直接使用 `WordGPT`
- `<发布包目录>`
  - 指发布版目录，通常就是源码目录下的 `WordGPT-Release`，或单独分发后的同名目录
- `<清单共享目录>`
  - 指你专门拿来共享 `manifest.xml` 的本地目录

## 目录结构

```text
.
├─ manifest.xml                # Word 外接程序清单
├─ 00启动桥接.bat              # Windows 启动入口
├─ assets/                     # README 中使用的界面预览图
├─ word-addon/                 # Word 任务窗格前端源码
├─ browser/                    # Tampermonkey 用户脚本源码
├─ app/                        # 本地桥接服务、构建脚本、测试
└─ WordGPT-Release/            # 当前发布包目录
```

重点目录说明：

- `word-addon/`
  - `taskpane.html` / `taskpane.js` / `styles.css` 是主界面
  - `commands.html` 是 Office 命令面板入口
- `browser/`
  - `chatgpt_bridge.user.js` 是浏览器桥接脚本源码
- `app/`
  - `server.js` 是本地 HTTP 服务主入口
  - `tools/` 包含构建运行时资源、准备交付包等脚本
  - `tests/` 包含当前最小测试
- `assets/`
  - README 中使用的界面预览图
- `WordGPT-Release/`
  - 当前打包出的交付目录

## 核心架构

### 1. Word 外接程序

`manifest.xml` 把 Word 按钮和任务窗格入口都指向 `http://localhost:3000/word-addon/...`。

Word 本身不直接读取源码文件，而是依赖本地桥接服务提供页面和脚本。

### 2. 本地桥接服务

`app/server.js` 负责：

- 提供 `word-addon/` 与 `browser/` 的静态资源
- 管理本地会话和消息缓存
- 把 Word 发起的问题排队后交给浏览器侧脚本处理
- 接收浏览器脚本回传的流式结果
- 提供保存会话、导出会话、浏览器状态等接口

### 3. 浏览器桥接脚本

`browser/chatgpt_bridge.user.js` 负责：

- 在 ChatGPT 页面和本地服务之间建立轮询通信
- 自动提交 Prompt
- 监听页面输出并回传增量文本
- 处理“新建聊天”“删除当前聊天”“打开指定聊天”等控制指令

## 源码版使用说明

### 一、源码版是什么

源码版指整个 `WordGPT` 项目目录，也就是 `<项目根目录>`。

它包含：

- `manifest.xml`
- `word-addon/`
- `browser/`
- `app/`
- `assets/`
- 以及其他构建、测试和辅助文件

源码版适合以下情况：

- 需要二次开发或改界面、改桥接协议
- 需要调试 Word 面板、本地服务或浏览器脚本
- 需要自己构建 `WordGPT-Release`
- 需要运行测试或排查打包问题

源码版的实际运行链路是：

`Word 插件 -> 本地桥接服务 -> Tampermonkey 脚本 -> ChatGPT 网页`

### 二、源码版依赖

源码版至少需要这些环境：

- Windows
- 桌面版 Microsoft Word
- Node.js 18.x
- npm
- 一个支持 Tampermonkey 的浏览器
- 已登录的 `https://chatgpt.com`
- 可访问 `https://appsforoffice.microsoft.com/lib/1/hosted/office.js`

建议额外具备：

- Git
- 能修改 Windows 文件共享设置的权限

说明：

- 源码版需要 Node.js，因为本地桥接服务通过 `app/server.js` 启动
- 如果 `office.js` 无法访问，Word 任务窗格会空白或加载失败
- 浏览器必须允许 Tampermonkey 脚本运行，否则 Word 面板能打开，但无法拿到 ChatGPT 返回结果

### 三、源码版首次安装步骤

#### 1. 获取源码

把整个 `WordGPT` 项目目录放到本机固定位置，目录名建议直接使用 `WordGPT`，后文统一称为：

`<项目根目录>`

#### 2. 安装 Node 依赖

```powershell
cd "<项目根目录>\app"
npm.cmd install
```

安装完成后，会得到：

- 运行服务所需依赖
- 测试所需依赖
- 打包发布所需依赖，例如 `pkg`、`javascript-obfuscator`

#### 3. 启动本地桥接服务

有两种方式，任选其一。

方式 A：直接启动服务

```powershell
cd "<项目根目录>\app"
npm.cmd start
```

方式 B：运行项目根目录批处理

```text
<项目根目录>\00启动桥接.bat
```

源码目录下通常没有 `WordGPT-Bridge.exe`，因此这个批处理会自动检查 Node 环境并启动 `app/server.js`。

服务启动后，可在浏览器打开：

`http://127.0.0.1:3000/health`

如果能看到 JSON 返回，说明桥接服务已经正常工作。

#### 4. 安装浏览器脚本

把下面这个文件导入 Tampermonkey：

`<项目根目录>\browser\chatgpt_bridge.user.js`

安装完成后确认以下几点：

- 脚本名称显示为 `WordGPT`
- 脚本已启用
- 浏览器里已经登录 `https://chatgpt.com`
- 当前网络能正常打开 ChatGPT 页面

#### 5. 侧载 `manifest.xml` 到 Word

[参考链接](https://github.com/Kuingsmile/word-GPT-Plus#add-in-installation-guide)

源码版使用的是 `<项目根目录>` 根目录下的：

`manifest.xml`

推荐通过 Word 的 `Trusted Add-in Catalog` 方式侧载。

##### 5.1 新建一个仅用于清单共享的目录

新建一个目录，后文统一称为：

`<清单共享目录>`

把 `<项目根目录>\manifest.xml` 复制进去。

##### 5.2 共享这个目录

右键文件夹，进入：

`属性 -> 共享 -> 共享`

把当前 Windows 用户加入共享权限，并记住共享路径，例如：

`\\你的电脑名\共享目录名`

如果普通共享失败，可以改走“高级共享”。

##### 5.3 在 Word 中添加 Trusted Add-in Catalog

打开 Word，进入：

`文件 -> 选项 -> 信任中心 -> 信任中心设置 -> Trusted Add-in Catalogs`

填入刚才的共享路径，然后：

- 点击 `Add catalog`
- 勾选 `Show in Menu`
- 确定
- 完全关闭并重新打开 Word

##### 5.4 在 Word 中加载外接程序

重开 Word 后，进入：

`主页 -> 加载项 -> 共享文件夹`

选择 `manifest.xml` 对应的加载项进行添加。

成功后，Word 功能区里会出现 `WordGPT` 按钮。

### 四、源码版使用顺序

每次使用建议按下面顺序：

1. 启动本地桥接服务
2. 打开浏览器并确认 ChatGPT 已登录
3. 确认 Tampermonkey 脚本已启用
4. 打开 Word
5. 点击 `WordGPT` 按钮打开任务窗格
6. 在面板中发送内容并等待结果回填

如果顺序错了，最常见的问题是：

- 先开 Word，但桥接服务没启动，导致面板空白或请求失败
- 服务已启动，但浏览器脚本没连上，导致任务一直排队

### 五、源码版维护者常用命令

#### 1. 启动服务

```powershell
cd "<项目根目录>\app"
npm.cmd start
```

#### 2. 运行测试

```powershell
cd "<项目根目录>\app"
npm.cmd test
```

#### 3. 重新生成运行时资源

```powershell
cd "<项目根目录>\app"
npm.cmd run build:assets
```

适用场景：

- 改了 `word-addon/` 的 JS
- 改了 `browser/` 用户脚本
- 需要更新 `app/runtime/` 里的运行时文件

#### 4. 构建发布包

```powershell
cd "<项目根目录>\app"
npm.cmd run build:release
```

执行后会：

1. 基于源码生成 `app/runtime/`
2. 准备 `WordGPT-Release/` 目录
3. 使用 `pkg` 打出 `WordGPT-Bridge.exe`

最终发布包输出到：

`<项目根目录>\WordGPT-Release`

### 六、源码版常见问题排查

#### 1. Word 面板空白

优先检查：

- 本地桥接服务是否已启动
- `http://127.0.0.1:3000/health` 是否可访问
- `office.js` 是否可访问
- `manifest.xml` 是否仍然指向 `http://localhost:3000`

#### 2. 面板能打开，但一直没有结果

优先检查：

- Tampermonkey 脚本是否已启用
- 浏览器是否已登录 ChatGPT
- 浏览器当前是否能访问 `https://chatgpt.com`
- `/health` 是否返回正常状态

#### 3. `npm install` 或 `npm start` 失败

优先检查：

- Node.js 是否为 18.x
- `npm.cmd` 是否在 PATH 中
- 是否在 `app/` 目录执行命令

#### 4. 构建发布包失败

优先检查：

- 是否先执行过 `npm.cmd install`
- `pkg` 是否已成功安装到 `app/node_modules`
- 是否有其他程序占用 `WordGPT-Release/` 中已有文件

## 发布版使用说明

### 一、发布版是什么

发布版指 `<发布包目录>`，通常就是目录名为 `WordGPT-Release` 的交付目录。

它通常包含：

- `WordGPT-Bridge.exe`
- `manifest.xml`
- `browser\chatgpt_bridge.user.js`
- `交付说明.txt`

发布版适合终端用户直接使用，不需要改代码，也不需要自己打包。

发布版的实际运行链路仍然是：

`Word 插件 -> 本地桥接程序 -> Tampermonkey 脚本 -> ChatGPT 网页`

如果缺少前三项中的任意一项，发布包就是不完整的。

### 二、发布版依赖

使用发布版前，需要满足这些条件：

- Windows
- 桌面版 Microsoft Word
- 一个支持 Tampermonkey 的浏览器
- 浏览器中已安装并启用 Tampermonkey
- 可以正常打开并登录 `https://chatgpt.com`
- 可以访问 `https://appsforoffice.microsoft.com/lib/1/hosted/office.js`

说明：

- 发布版不需要安装 Node.js
- 如果 `office.js` 无法访问，Word 面板会直接空白
- 如果浏览器没有 Tampermonkey 或脚本被禁用，Word 面板可以打开，但不会得到 ChatGPT 返回内容

### 三、发布版首次安装步骤

#### 1. 放置整个发布包

把整个 `WordGPT-Release` 文件夹放到本地固定位置，建议保持目录名不变，后文统一称为：

`<发布包目录>`

注意：

- 不要只拿出 `WordGPT-Bridge.exe` 单独运行
- 不要随意改掉目录结构
- 后续升级时也应以整个文件夹为单位替换

#### 2. 启动本地桥接程序

双击：

`<发布包目录>\WordGPT-Bridge.exe`

这一步必须先做，因为 `manifest.xml` 中的 Word 页面地址固定指向：

`http://localhost:3000`

只有桥接程序在本机运行时，Word 任务窗格才能正常加载。

可用下面的方法确认启动成功：

在浏览器打开：

`http://127.0.0.1:3000/health`

如果能看到 JSON 返回，说明桥接程序已经成功启动。

#### 3. 安装 Tampermonkey 用户脚本

在浏览器中打开发布包里的：

`<发布包目录>\browser\chatgpt_bridge.user.js`

然后按 Tampermonkey 提示完成安装。

安装后请确认：

- 脚本名称是 `WordGPT`
- 脚本处于启用状态
- 浏览器里已经登录 ChatGPT

如果以后收到新版本发布包，且其中的脚本版本号更高，建议重新导入一次脚本以完成更新。

#### 4. 侧载 `manifest.xml` 到 Word

推荐使用 Word 的 `Trusted Add-in Catalog` 方式。[参考链接](https://github.com/Kuingsmile/word-GPT-Plus#add-in-installation-guide)

##### 4.1 新建一个只放清单文件的目录

新建一个目录，后文统一称为：

`<清单共享目录>`

把 `<发布包目录>\manifest.xml` 复制进去。

##### 4.2 共享这个目录

右键目录，进入：

`属性 -> 共享 -> 共享`

共享给当前 Windows 用户，并记下共享路径，例如：

`\\你的电脑名\共享目录名`

如果普通共享失败，可以改用“高级共享”。

##### 4.3 在 Word 中添加 Trusted Add-in Catalog

打开 Word，进入：

`文件 -> 选项 -> 信任中心 -> 信任中心设置 -> Trusted Add-in Catalogs`

填入刚才的共享路径，然后：

- 点击 `Add catalog`
- 勾选 `Show in Menu`
- 确定
- 完全关闭并重新打开 Word

##### 4.4 在 Word 中加载插件

重新打开 Word 后，进入：

`主页 -> 加载项 -> 共享文件夹`

找到 `WordGPT` 对应加载项并添加。

成功后，Word 功能区里会出现 `WordGPT` 按钮。

### 四、发布版使用顺序

每次正常使用都建议按这个顺序：

1. 双击 `WordGPT-Bridge.exe`
2. 打开浏览器并确认 ChatGPT 已登录
3. 确认 Tampermonkey 的 `WordGPT` 脚本处于启用状态
4. 打开 Word 文档
5. 点击 `WordGPT` 按钮打开任务窗格
6. 在面板中输入或选中文档内容后发送

只要桥接程序没启动，Word 面板就无法正常连接本地服务。

### 五、发布版常见问题排查

#### 1. Word 面板空白

优先检查：

- `WordGPT-Bridge.exe` 是否已经启动
- `http://127.0.0.1:3000/health` 是否能打开
- `office.js` 是否能访问

#### 2. 能打开面板，但发出去没有结果

优先检查：

- Tampermonkey 是否已安装
- `WordGPT` 脚本是否已启用
- 浏览器是否已登录 ChatGPT
- ChatGPT 页面是否可正常访问

#### 3. 双击 `WordGPT-Bridge.exe` 没反应

优先检查：

- 安全软件是否拦截了程序
- 3000 端口是否已被其他程序占用
- 是否只拷贝了 exe，而没有保留完整目录

#### 4. Word 里看不到 `WordGPT` 按钮

优先检查：

- `manifest.xml` 是否已通过共享目录侧载
- Word 是否已经完全重启
- Trusted Add-in Catalog 是否配置到了正确的共享路径

## 注意事项

### 1. 可能无法设置文件夹共享

共享 `manifest.xml` 所在目录时，如果系统不允许普通共享，需要进入“高级共享”处理权限。可参考这个教程：

[修改教程](https://www.aichunjing.com/xtjc/23078.html)

### 2. 可能无法访问 `office.js`

一定先确认下面这个地址能正常打开：

[https://appsforoffice.microsoft.com/lib/1/hosted/office.js](https://appsforoffice.microsoft.com/lib/1/hosted/office.js)

如果打不开，需要在代理或网络工具里设置绕过规则，常见做法是把 `*appsforoffice*` 和 `*microsoft*` 加入绕过名单。这个问题不解决，Word 插件会直接空白或加载失败。

### 3. PowerShell 执行策略可能阻止 `npm` 运行

在部分机器上，PowerShell 会拦截 `npm` 或脚本执行。需要时可以执行：

```powershell
Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned
```

### 4. 浏览器要允许用户脚本

这套方案依赖 Tampermonkey 用户脚本与 ChatGPT 网页通信。浏览器里必须安装并启用 Tampermonkey，且脚本不能被浏览器策略或扩展管理禁用。

### 5. 3000 端口不能被占用

本项目默认使用：

`http://127.0.0.1:3000`

如果该端口被其他程序占用，Word 面板、本地服务和浏览器桥接都会连接失败。

## 致谢

本项目受到以下开源项目的启发：

- [word-GPT-Plus](https://github.com/Kuingsmile/word-GPT-Plus#add-in-installation-guide)
- [zotero-gpt](https://github.com/MuiseDestiny/zotero-gpt#readme)

同时，也感谢 Codex 在本项目整理、联调与实现过程中的协助。
