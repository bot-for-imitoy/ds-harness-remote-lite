# Remote Lite — ds-harness-remote 的本地优先轻量 WebUI

仓库：<https://github.com/bot-for-imitoy/ds-harness-remote-lite>

在原版 [`ds-harness-remote`](https://github.com/liguobao/ds-harness-remote) **0.6.12** 的浏览器客户端上增加了一套只展示 **工作区 / 会话 / 模型管理** 的轻量界面，并把远程数据做成“本机缓存优先 + 空闲预取 + 乐观交互”。

![Remote Lite 移动端布局](docs/remote-lite-demo.jpg)

> 截图使用示例数据。

## 1. 改动内容

### 1.1 新的轻量 WebUI

- 侧边栏面板列表新增 **轻量远程**，点击后进入全局页面（`main` panel）。
- 原有的 **Remote** 弹窗右上角新增 **轻量界面** 按钮，可一键跳转。
- 页面只有三个标签：
  - **工作区**：工作区卡片、路径、会话数、搜索、复制路径、打开工作区、查看会话。
  - **会话**：按工作区筛选、搜索、会话行、运行/空白状态、当前模型、相对时间、详情、打开完整对话。
  - **模型**：按提供方分组、模型搜索、当前会话模型勾选、推理强度选择；切换只影响当前会话。
- 支持窄屏：移动端隐藏左栏、在会话区提供工作区下拉、详情面板改为底部抽屉；没有选中会话时底部抽屉自动隐藏。字号、按钮和命中区域按触屏调整。
- 诊断入口：`window.__DSH_REMOTE_LITE__.open() / close() / runtime`。

### 1.2 本机缓存

缓存分为三层，互不阻塞：

| 层 | 存储 | 内容 | 作用 |
| --- | --- | --- | --- |
| 同步索引 | `localStorage`（约 1～2 MB） | 工作区、会话摘要、会话详情 id、模型目录、归档/置顶集合 | 刷新页面后**首帧同步**给出列表，不等待网络 |
| 详情 | `IndexedDB` | 每个会话的完整 projection（`modelSelection`、`lastTurn` 等） | 打开会话详情不再先等 Host |
| 文件 | `IndexedDB` | 交付产物、消息附件的字节与版本 | 右键菜单直接打开本地副本 |

- 缓存按 Host 隔离：客户端模式使用 `remote:<targetDeviceId>`，本机/隧道页面使用 `local:<origin>`。
- 页面每次收到官方 `workspaces.list` / `sessions.list` / 模型目录的新快照都会镜像到缓存；刷新时先画缓存，再合并实时快照。
- 缓存只保存元数据，不保存 Prompt、终端输出或工具内容；文件上限 **单文件 32 MiB**、总量 **192 MiB**、最多 **240 个**，超限时按最旧优先淘汰。

### 1.3 空闲预取与优先级

新增一个单并发、可抢占的后台泵：

- 只在**页面可见、用户约 700 ms 无指针/键盘/输入事件**时启动，通过 `requestIdleCallback` 等待空闲；隐藏标签页自动停。
- 任务按优先级运行，低优先级正在跑时若来了更高优先级任务，会中止当前任务并把它放回队列（单测覆盖）。
- 典型优先级：

| 优先级 | 任务 |
| --- | --- |
| 0 | 用户刚选中的会话详情 |
| 1 | 模型目录（缓存 10 分钟内不重复拉取） |
| 2 | 当前工作区中的会话详情 |
| 3 | 最近 40 个会话 |
| 4～5 | 其余会话 |
| 4～6 | 可见交付产物 / 当前会话文件 |

- 已缓存详情通过 `detailIds` 持久化；刷新后不会重复拉取。被删除或不再列出的会话返回永久失败，不会反复重试。
- 底部状态条显示“正在缓存 / 队列 N / 上次同步”，可**暂停/继续**、**立即缓存**、**清除缓存**。
- 用户点击“暂停”会同时中止当前低优先级任务；继续后从队列头继续。

### 1.4 即时反馈

- 标签切换、工作区筛选、搜索、会话选中全部只改本地状态，不发请求、不 await。
- 会话/工作区列表先渲染缓存，实时快照到达后原地替换；只有完全无缓存时才显示加载态。
- 模型切换先写入 `pendingModel` 并立刻打勾、禁用行；Host 拒绝时回滚并弹出 toast。
- 打开会话、打开工作区立即更新选中态并调用官方导航；失败才提示。
- 所有按钮有 `:active`、悬停、焦点可见样式；忙碌行显示即时 spinner，而不是等网络返回后才变化。
- 全局 toast 挂在 `shell.overlay`，即使轻量页面未打开也能显示菜单操作结果。

### 1.5 交付产物右键菜单

`workspace-download` 的菜单贡献改为**本地访问**：

- **打开本地副本 / 打开并缓存到本机**
- **保存本地副本 / 缓存并保存到本机**

菜单的 `resolve()` 是同步的：只读内存索引，不等待 Host、不等待文件读取，所以右键菜单本身**零网络延迟**。未命中时点击后立即 toast“已加入本地缓存队列”，再在后台读取并打开；已命中时直接打开 Blob，不再经过远端。

该菜单同时安装在普通页面和 HostC 隧道页面；本地缓存读写走官方 `ctx.remote.workspaceFiles`，不新增宿主路由。

### 1.6 不改 Host 侧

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

- `npm test`：调度器优先级、抢占/重新入队、缓存镜像/恢复、Host 隔离测试通过。
- `npm run build`：从本仓库 `source/` 重新构建成功（约 975 KiB）。
- 在运行中的 `http://127.0.0.1:3080` 刷新页面后：
  - 侧边栏出现 **轻量远程**，页面可打开；
  - 本地缓存命中工作区、会话详情和模型目录；
  - 刷新后 `runtime.cachedIndex()` 在 **0～1 ms** 内返回完整缓存；
  - 空闲泵可完成数百个会话详情缓存，底部状态实时更新；
  - 模型切换先立刻出现 pending，再成功/回滚并 toast；
  - 交付产物右键菜单出现“打开并缓存到本机 / 缓存并保存到本机”，点击立即 toast；
  - 单文件缓存实测成功（数 KB 的 JSON，内容校验通过）。

## 3. 构建、测试与安装

```bash
git clone https://github.com/bot-for-imitoy/ds-harness-remote-lite.git
cd ds-harness-remote-lite
npm install
npm test          # 调度器 / 缓存单测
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
docs/remote-lite-demo.jpg              # 脱敏示意截图
source/packages/plugin/src/            # 修改后的完整客户端源码
  client.ts                            # 注册 Lite 页面、toast、右键菜单
  client-locale.ts                     # “轻量界面”入口文案
  client/shell.ts                      # 弹窗按钮样式
  client/workspaces.ts                 # Remote 弹窗里的轻量界面入口
  client/workspace-download.ts         # 本地缓存右键菜单
  client/lite/                         # 缓存、空闲泵、文件缓存、页面
patch/ds-harness-remote-lite.patch     # upstream diff
scripts/build-client.mjs               # 重建浏览器 bundle
scripts/test-lite.mjs                  # 运行单测
scripts/install-client.sh              # 安装到 profile（带备份）
tests/lite.test.ts                     # 调度器/缓存测试
```

## 6. 已知限制

- 轻量页面只做“展示 + 打开 + 模型切换”，不复制官方完整对话的发送、审批、终端、文件树等能力；需要这些操作时点“打开完整对话/打开工作区”回到原版 UI。
- 首次打开一个从未缓存过的大文件仍然需要下载字节；菜单和点击反馈不等待下载，已缓存文件完全本地。超过 32 MiB 的文件不会进入本地文件缓存，只会走原有远端下载。
- 缓存元数据以 `localStorage` 约 5 MiB 配额为上限；会话超过 700 条时同步索引只保留最近 700 条，详情仍按需从 IndexedDB 读取。
- 无第二台真机/高延迟链路可用，本次验证覆盖本机与同源 HostC 路径；缓存优先、空闲调度和交互代码不依赖具体链路类型，但真实高延迟下的体感仍需在远程设备上复验。
- 模型目录与模型切换沿用官方服务；提供方/模型被移除时显示保留的 ID，不伪造名称。

## 7. 与原版的关系

本项目是 `ds-harness-remote` 0.6.12 的本地修改版，遵循原项目 MIT License；未改变其协议、加密、身份或权限策略，只增加浏览器端缓存与轻量页面。
