# Remote Lite — ds-harness-remote 的本地优先轻量 WebUI

仓库：<https://github.com/bot-for-imitoy/ds-harness-remote-lite>

在原版 [`ds-harness-remote`](https://github.com/liguobao/ds-harness-remote) **0.6.12** 的浏览器客户端上增加一套 **工作区 / 会话 / 模型管理 + 基础对话（附件、下载、本地 Markdown 与图片）** 的轻量界面，并把远程数据做成“本机缓存优先 + 空闲预取 + 乐观交互”。远程主机列表和连接流程复用原插件的设备发现与 `mode.set` 控制路由。

![Remote Lite 基础对话](docs/remote-lite-chat-demo.jpg)

> 截图使用示例数据。

![选择远程主机](docs/remote-lite-host-demo.jpg)

## 1. 改动内容

### 1.1 新的轻量 WebUI

- 侧边栏面板列表新增 **轻量远程**，点击后进入全局页面（`main` panel）。
- 原有的 **Remote** 弹窗右上角新增 **轻量界面** 按钮，可一键跳转。
- 三个标签：
  - **工作区**：工作区卡片、路径、会话数、搜索、复制路径、打开工作区、查看会话。
  - **会话**：工作区筛选、搜索、会话行、运行/空白状态、当前模型、相对时间、详情、新建会话。
  - **模型**：按提供方分组、模型搜索、当前会话模型勾选、推理强度选择；切换只影响当前会话。
- 页面标题旁的 **主机胶囊** 是按钮，点击打开 **选择远程主机** 弹窗。
- 支持窄屏：移动端隐藏左栏、在会话区提供工作区下拉、详情面板改为底部抽屉；对话视图自动占满中间区域。
- 诊断入口：`window.__DSH_REMOTE_LITE__.open() / close() / runtime`。

### 1.2 基础对话

点会话行即可在 Lite 页面内打开对话，不离开轻量界面：

- 加载并渲染当前会话历史：用户消息、Assistant 文本、思考过程（默认折叠）、工具调用（可展开）、轮次失败和压缩提示。
- 支持 **新建会话**（在当前选中工作区创建空白会话并进入对话）。
- 支持发送文本：Enter 发送、Shift+Enter 换行；发送前立即显示本地用户气泡，Host 接单后由真实历史替换。
- **附件上传**：输入框旁“＋ 添加附件”支持多选文件，也支持直接粘贴剪贴板文件；附件立即显示名称、图片/文件类型、上传百分比和移除按钮。图片走原插件的图片上传通道，其他文件走原插件的 Remote 文件上传载体。所有附件就绪后才允许发送，发送文本和附件由官方 `conversation.sendSession` 一次准入。
- **下载远端产物**：消息里的文件附件、工具产生的文件路径（如 `write` / `edit` / `present` 的参数路径）以及 Markdown 本地文件链接都会显示“下载”按钮；点击后通过 `workspaceFiles.readBytes` 拉取字节，写入本机 IndexedDB 并保存到浏览器下载目录。远程模式下的消息附件沿原插件的 message-file 路径读取。
- **本地 Markdown 渲染**：标题、段落、列表、引用、代码围栏、行内代码、粗体/斜体、链接和图片都在浏览器内解析为 React 元素；不拼接 HTML，不依赖 Host 渲染，也没有 HTML 注入面。
- **图片延迟传输与缓存**：聊天图片使用 `IntersectionObserver` 延迟加载；可见图片触发时以最高优先级（0）进入空闲队列，先于会话详情等后台数据。字节写入本机 IndexedDB，刷新或重新打开会话时直接复用；未滚入视口的图片不会提前占用带宽。
- 运行中的会话显示 **停止**；支持 **加载更早的消息**；会话历史分页通过官方 Session retain/history API。
- 对话头部可切换当前会话模型、返回会话列表，或点 **完整界面** 回到原版 UI 处理审批、终端和完整文件树等高级能力。
- 自动贴底滚动：用户停留在底部时跟随新内容；手动上滚后不抢滚动位置。

### 1.3 选择远程主机

- 复用原插件已有的 `devices` 控制路由获取远程 Host 列表，复用 `mode.set { mode: 'remote', targetDeviceId }` 切换连接。
- 弹窗同时列出 **本机** 与远程 Host，显示在线状态；当前目标有标记。
- 切换后按原插件行为重载页面，并用 `sessionStorage` 标记让 Lite 面板自动重新打开；切回本机同理。
- 需要在原 **Remote** 面板完成登录或设备配对时，弹窗内提供 **登录 / 配对远程账号** 按钮直接打开原面板。
- 远程 Web 隧道（hostc）页面不能切换 Host，会显示原因；远程主机发现不可用时显示官方错误。

### 1.4 本机缓存

缓存分为三层，互不阻塞：

| 层 | 存储 | 内容 | 作用 |
| --- | --- | --- | --- |
| 同步索引 | `localStorage`（约 1～2 MB） | 工作区、会话摘要、会话详情 id、模型目录、归档/置顶集合 | 刷新页面后**首帧同步**给出列表，不等待网络 |
| 详情 | `IndexedDB` | 每个会话的完整 projection（`modelSelection`、`lastTurn` 等） | 打开会话详情不再先等 Host |
| 文件 | `IndexedDB` | 交付产物、消息附件、聊天图片的字节与版本 | 右键菜单/下载按钮直接读取本地副本，图片按可见性延迟取回 |

- 缓存按 Host 隔离：客户端模式使用 `remote:<targetDeviceId>`，本机/隧道页面使用 `local:<origin>`。
- 页面每次收到官方 `workspaces.list` / `sessions.list` / 模型目录的新快照都会镜像到缓存；刷新时先画缓存，再合并实时快照。
- 缓存只保存元数据，不保存对话正文、Prompt、终端输出或工具内容；文件上限 **单文件 32 MiB**、总量 **192 MiB**、最多 **240 个**，超限时按最旧优先淘汰。

### 1.5 空闲预取与优先级

新增一个单并发、可抢占的后台泵：

- 只在**页面可见、用户约 700 ms 无指针/键盘/输入事件**时启动，通过 `requestIdleCallback` 等待空闲；隐藏标签页自动停。
- 任务按优先级运行，低优先级正在跑时若来了更高优先级任务，会中止当前任务并把它放回队列（单测覆盖）。
- 典型优先级：

| 优先级 | 任务 |
| --- | --- |
| 0 | 当前页面可见的聊天图片 / 用户刚选中的会话详情 |
| 1 | 模型目录（缓存 10 分钟内不重复拉取） |
| 2 | 当前工作区中的会话详情 |
| 3 | 最近 40 个会话 |
| 4～5 | 其余会话 |
| 4～6 | 可见交付产物 / 当前会话文件 |

- 已缓存详情通过 `detailIds` 持久化；刷新后不会重复拉取。被删除或不再列出的会话返回永久失败，不会反复重试。
- 底部状态条显示“正在缓存 / 队列 N / 上次同步”，可**暂停/继续**、**立即缓存**、**清除缓存**。
- 用户点击“暂停”会同时中止当前低优先级任务；继续后从队列头继续。

### 1.6 即时反馈

- 标签切换、工作区筛选、搜索、会话选中全部只改本地状态，不发请求、不 await。
- 会话/工作区列表先渲染缓存，实时快照到达后原地替换；只有完全无缓存时才显示加载态。
- 模型切换先写入 `pendingModel` 并立刻打勾、禁用行；Host 拒绝时回滚并弹出 toast。
- 发送消息立即出现用户气泡和“发送中”，不等待 Host 回显；附件上传百分比和可发送状态即时更新，失败时保留附件并提示。
- Markdown 与图片渲染都在本机完成；图片占位符立即出现，字节到达后原位替换。
- 打开会话、打开工作区立即更新选中态并调用官方导航；失败才提示。
- 所有按钮有 `:active`、悬停、焦点可见样式；忙碌行显示即时 spinner，而不是等网络返回后才变化。
- 全局 toast 挂在 `shell.overlay`，即使轻量页面未打开也能显示菜单操作结果。

### 1.7 交付产物右键菜单

`workspace-download` 的菜单贡献改为**本地访问**：

- **打开本地副本 / 打开并缓存到本机**
- **保存本地副本 / 缓存并保存到本机**

菜单的 `resolve()` 是同步的：只读内存索引，不等待 Host、不等待文件读取，所以右键菜单本身**零网络延迟**。未命中时点击后立即 toast“已加入本地缓存队列”，再在后台读取并打开；已命中时直接打开 Blob，不再经过远端。

该菜单同时安装在普通页面和 HostC 隧道页面；本地缓存读写走官方 `ctx.remote.workspaceFiles`，不新增宿主路由。

### 1.8 不改 Host 侧

只替换浏览器 bundle `dist/client.js`，**没有修改** `dist/index.js`，因此：

- 不需要重启 DSH/Host 进程；
- 刷新 Web 页面即可生效；
- Remote 连接、加密、权限、Host 路由白名单等既有逻辑不变。

## 2. 已安装位置与验证

当前机器已经安装到：

```text
~/.dsh/profiles/web/node_modules/ds-harness-remote/dist/client.js
```

原文件备份在 `dist/client.js.bak.<时间戳>`（安装脚本自动生成）；本次原版 0.6.12 另存为 `dist/client.js.bak.original-0.6.12`。

已完成的验证：

- `npm test`：调度器优先级、抢占/重新入队、缓存镜像/恢复、Host 隔离、对话节点投影测试通过。
- `npm run build`：从本仓库 `source/` 重新构建成功（约 1.0 MiB）。
- 本机对话：
  - 通过 Lite 新建了一个临时会话，发送“请只回复 OK”，收到并渲染 Assistant 回复 `OK`，随后归档该临时会话；
  - 会话历史、用户气泡、Assistant 文本、发送/停止、输入框和模型选择均可用。
- 远程主机：
  - **选择远程主机** 弹窗通过原插件 `devices` 发现了在线远程 Host；
  - 点击连接后切换为 `remote` 模式，页面重载并自动回到 Lite；
  - 远程 Host 的工作区和会话列表正常加载；
  - 打开远程会话后加载了完整历史消息和工具行；
  - 随后切回本机，页面重载并自动回到 Lite。
- 缓存与交互：
  - 刷新后 `runtime.cachedIndex()` 在 **0～1 ms** 内返回完整缓存；
  - 空闲泵可完成数百个会话详情缓存，底部状态实时更新；
  - 模型切换先立刻出现 pending，再成功/回滚并 toast；
  - 交付产物右键菜单出现“打开并缓存到本机 / 缓存并保存到本机”，点击立即 toast；
  - 单文件缓存实测成功（数 KB 的 JSON，内容校验通过）。
- 附件与产物：
  - 本机新建临时会话，通过 Lite 的上传控件发送 42 字节文本附件，消息显示 `[文件]` 与下载按钮，Host 回复正常；
  - 切换到在线远程 Host 后再次上传 32 字节附件，远程消息回传并下载成功（保存 32 字节到浏览器下载目录）；
  - 图片附件上传后，聊天滚动到图片时本地缓存 82 字节并渲染，未滚入视口前不下载；
  - Markdown 回复在本地生成 heading、代码围栏、行内代码和粗体节点，均由 React 渲染；
  - 归档的验证会话不会出现在 Lite 列表中。

## 3. 构建、测试与安装

```bash
git clone https://github.com/bot-for-imitoy/ds-harness-remote-lite.git
cd ds-harness-remote-lite
npm install
npm test          # 调度器 / 缓存 / 对话投影单测
npm run build     # 输出 dist/client.js
npm run install:client
```

安装脚本默认目标为 `~/.dsh/profiles/web/node_modules/ds-harness-remote`；其他 profile 用环境变量覆盖：

```bash
DSH_REMOTE_PLUGIN_DIR=/path/to/ds-harness-remote npm run install:client
```

安装后刷新 DSH Web 页面即可。若浏览器有强缓存，强制刷新一次（Ctrl/Cmd+Shift+R）。

## 4. 源码补丁

`source/` 是从 upstream 复制并修改后的完整 `packages/plugin/src`，可直接用于构建。

`patch/ds-harness-remote-lite.patch` 是对 upstream **`6824dfd`（v0.6.12）** 的完整 diff（含新增文件），在仓库根目录应用：

```bash
git clone https://github.com/liguobao/ds-harness-remote.git
cd ds-harness-remote
git checkout 6824dfd150424836baed18084ff431b996478987
git apply /path/to/patch/ds-harness-remote-lite.patch
```

然后按 upstream 的构建流程重建 `packages/plugin/dist/client.js`（或直接使用本仓库的 `dist/client.js`）。

## 5. 文件清单

```text
README.md
dist/client.js                         # 可直接安装的构建产物
docs/remote-lite-chat-demo.jpg         # 基础对话脱敏示意
docs/remote-lite-host-demo.jpg         # 主机选择脱敏示意
docs/remote-lite-demo.jpg              # 会话列表脱敏示意
source/packages/plugin/src/            # 修改后的完整客户端源码
  client.ts                            # 注册 Lite 页面、toast、右键菜单
  client-locale.ts                     # “轻量界面”入口文案
  client/shell.ts                      # 弹窗按钮样式
  client/workspaces.ts                 # Remote 弹窗里的轻量界面入口
  client/workspace-download.ts         # 本地缓存右键菜单
  client/lite/runtime.ts               # 缓存、预取、对话、主机切换、模型状态
  client/lite/chat.ts                  # 对话快照投影（文本/文件/图片）
  client/lite/markdown.ts              # 本地 Markdown 解析
  client/lite/app.ts                   # 页面、基础对话、主机选择与样式
  client/lite/cache.ts                 # localStorage / IndexedDB 缓存
  client/lite/scheduler.ts             # 空闲优先级泵
  client/lite/file-cache.ts            # 文件缓存
patch/ds-harness-remote-lite.patch     # upstream diff
scripts/build-client.mjs               # 重建浏览器 bundle
scripts/test-lite.mjs                  # 运行单测
scripts/install-client.sh              # 安装到 profile（带备份）
tests/lite.test.ts                     # 调度器/缓存/对话投影测试
```

## 6. 已知限制

- Markdown 渲染覆盖常用语法（标题、段落、列表、引用、代码围栏、行内代码、粗体/斜体、链接、图片），不覆盖表格、脚注、数学公式和嵌套列表等完整 CommonMark 子集。
- 基础对话不提供审批卡片、slash commands、终端和完整文件树；这些操作请点“完整界面”回原版。
- 本机模式下，已上传消息附件的伪路径能否重新读取取决于当前 Host 的 `workspaceFiles` 实现；远程模式走原插件的 message-file 路径已验证。遇到本机读取失败时可用“完整界面”打开附件。
- 对话历史不写入本机元数据缓存，打开会话仍需从 Host 拉取一次历史；缓存覆盖的是列表、详情 projection、模型目录和文件。
- 首次打开一个从未缓存过的大文件仍需下载字节；菜单和点击反馈不等待下载；超过 32 MiB 的文件不进入本地文件缓存。
- 远程主机切换沿用原插件行为会整页重载；Lite 会自动重新打开，但当前输入框草稿和滚动位置不会跨重载保留。
- 无第二台真机/高延迟链路可用于独立测量，本次验证覆盖本机与已配对在线 Host；真实高延迟体感建议在远程设备上再复验。
- 模型目录与模型切换沿用官方服务；提供方/模型被移除时显示保留的 ID，不伪造名称。

## 7. 与原版的关系

本项目是 `ds-harness-remote` 0.6.12 的本地修改版，遵循原项目 MIT License；未改变其协议、加密、身份或权限策略，只增加浏览器端缓存、基础对话与轻量页面。
