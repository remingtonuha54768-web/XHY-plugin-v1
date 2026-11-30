# DeepSeek Harness 原生 `.dsh-plugin` 适配壳与任务界面（P6）

本目录为 `shanghuiyi-admin-tools` 提供 **DeepSeek Harness (`dsh` 0.2.x)** 原生插件适配壳与 Web UI 任务控制台，复用 `@xhy/framework` 和 12 个隔离域插件。

## 一、在 DeepSeek Harness 中安装

DSH 通过 PATH 使用电脑已安装的 Windows x64 Node 24 或更新版本。离线文章转换通过 PATH 或 Windows Python Launcher 选择兼容的 64 位 Python 3.10–3.x。其余业务域使用 Node。`xhy_domains` 显示实际选择的 Node 路径与版本。

### 在桌面版按包名或 GitHub 地址安装

打开 **插件 → 添加插件**，填写 GitHub 地址 `https://github.com/remingtonuha54768-web/XHY-plugin-v1.git#dsh-v0.1.2`。该标签指向包含构建产物的完整发行快照。npm 尚未发布此包，因此请使用 GitHub 地址。安装完成后选择 **立即启用**，再用 `xhy_domains` 核对执行就绪状态。

发布包已包含 Windows x64 框架、JobHost 和框架锁定依赖。Harness 安装包所声明的其余 npm 依赖。业务请求沿用电脑本地的协会会话，写操作默认预览。

### 安装已构建的分发目录

```powershell
dsh plugin --profile web add 'D:\Releases\xhy-dsh'
dsh web
```

分发目录包含构建产物、原生 JobHost、锁定 npm 依赖及版本核验所需的源码和契约。桌面版可用 Windows 安装包完成链接和启用。系统 PATH 更新后，完整退出并重新启动 DSH。

### 从源码安装或构建分发目录

```powershell
git clone https://github.com/remingtonuha54768-web/XHY-plugin-v1.git D:\XHY-plugin-v1
cd D:\XHY-plugin-v1
npm ci --no-audit --no-fund
npm --prefix framework ci --ignore-scripts --no-audit --no-fund
npm --prefix framework run build

# 链接已构建的源码目录
dsh plugin --profile web add 'D:\XHY-plugin-v1'
dsh web
```

构建独立分发目录时，保留 npm 安装缓存，使用系统 Node 创建 DSH 安装目录。框架的独立解包验收使用单独命令。

```powershell
$frameworkEvidence = Join-Path (Get-Location).Path 'outputs/framework-package'
$dshRelease = Join-Path (Get-Location).Path 'outputs/xhy-dsh'
New-Item -ItemType Directory -Force -Path 'outputs' | Out-Null
npm run dsh:package -- --out $dshRelease
npm --prefix framework run test:package -- --out $frameworkEvidence
```

两个输出目录都使用新路径。可通过 `dsh:package -- --framework-evidence <已通过验收的目录> --out <新目录>` 复用独立框架包。`dsh-release.json` 记录插件文件和实际框架摘要。

### 构建发布包

完成前面的依赖安装和构建后，可生成供 npm 和 GitHub 共用的发布目录。

```powershell
$output = Join-Path (Get-Location).Path 'outputs'
$publish = Join-Path $output 'dsh-publish-0.1.2'
npm run dsh:package -- --out $publish --publish-version 0.1.2
Push-Location $publish
npm pack --ignore-scripts --pack-destination $output
Pop-Location
```

可加 `--framework-evidence $frameworkEvidence` 使用同一次构建对应的验收产物。打包会收集发布范围内的 Git 跟踪文件和依赖快照已登记的新增文件，并校验新增文件摘要。归档检查涵盖框架、锁文件、JobHost 和依赖。GitHub 安装标签必须指向包含构建产物的完整发行快照；同时可把 `.tgz` 附加到 GitHub Release。npm 发布需另行发布同版本包，当前安装说明不依赖 npm 包。

> 也可以用独立预览服务器在浏览器直接体验同一套任务控制台（仅监听 `127.0.0.1:18910`）：
> `npm run dsh:ui`

---

## 二、模型可用的 10 个工具

先选域和操作，再按需展开 Schema。工具覆盖 12 域的 205 项操作。

| 工具名 | 并发安全 | 作用 |
| --- | :---: | --- |
| `xhy_domains` | ✅ | 列出业务域与 `@xhy/framework` 就绪状态 |
| `xhy_ops` | ✅ | 第 1 级：按域、读/写、分组或关键词筛选操作摘要 |
| `xhy_op_schema` | ✅ | 第 2 级：展开单操作的输入/输出 JSON Schema 与限额 |
| `xhy_sessions` | ✅ | 只读查看本机 DPAPI 会话元数据与超管/SSL 凭据存在性（绝不输出令牌） |
| `xhy_task_submit` | ❌ | 向框架提交任务。实际写入须显式设置 `submit: true` |
| `xhy_task_status` | 视动作 | 查询 `status`、协作取消 `cancel`、或只读核验恢复 `reconcile`（绝不重发写入） |
| `xhy_api_search` | ✅ | 离线搜索 1,897 条前端接口记录，查看证据状态和对应域操作 |
| `xhy_verified_read` | ✅ | 以普通协会身份执行已纳入试点的精确只读契约 |
| `xhy_task_batch_read` | ✅ | 为同一身份和目标异步提交同一只读操作，返回批次 ID |
| `xhy_batch_status` | 视动作 | 分页查询子任务、取消整批及查看取消回执 |

`xhy_domains.framework.distReady` 表示 CLI 文件可读。`executionReady` 汇总系统 Node、运行依赖、JobHost 和框架文件的核验。缺件和错配见 `issues`。发票标记默认提交只读逐单预检，需要框架就绪和普通协会会话。实际标记同时要求 `submit: true` 和 `input.args.dryRun: false`。含无需开票订单的批次还需用户在当前对话的 Harness 授权卡片核对并选择「允许一次」。详情见 [发票域使用说明](../plugins/invoice/README.md)。

开票授权由宿主保存到插件数据目录，有效期 5 分钟，和原提交、协会身份、已核对的目标及参数绑定。对话与 HTTP 提交都使用同一预检和派发保护。开票任务的写入受理与业务核验各有回执。通过原任务 ID 执行 `reconcile` 时，`invoiceReadback` 展示只读核验结果，`recovery.sentRequests` 记录复核期间的写请求数。

接口搜索支持关键词、路径前缀、服务、编码、路径类型和契约状态筛选，最多每页 50 条。服务、HTTP 方法、编码和路径共同匹配契约。历史在线证据记录决定 `verified-read` 与 `verified-write`，静态发现用 `static-candidate-only` 表示。返回的 `domainOpRefs` 可以直接用于查操作 Schema。

结果带有 `verifiedReadPilot` 时，可把该对象中的契约 ID、方法和路径用于 `xhy_verified_read`。再通过 `xhy_op_schema` 查看 `verified-read.query` 的参数要求。首批契约和结果产物格式见 [只读试点说明](../plugins/verified-read/README.md)。

只读批次接收 1–100 项 `items`，每项包含 `input` 和可选 `key`。`sharedInput` 可提供共同的目标、身份和参数，单项可以补充 `args`。并发上限为 4，调用最多短等 15 秒。结果可用 `pickFields` 按路径裁剪。导出使用插件数据目录 `batch-exports` 下绝对路径指定的新 JSON 文件。

通过 `xhy_batch_status` 的 `action: "cancel"` 停止继续派发，并按原任务记录向已受理、受理待核对和运行中的子任务请求取消。遇到受理未确认或控制通道暂时不可用时，调度器继续回查原任务并重试取消，确认终止前显示 `cancelling`。宿主重启后可用原批次 ID 查询已派发任务，尚未派发的任务记为 `interrupted`。关键词查询返回的记录需要结合业务明细核对归属。

离线验收可用 [合成文章输入](../test-fixtures/dsh-article-convert.json) 调 `xhy_task_submit`，设置 `domain=article-convert`、`operation=convert`、`waitMs=0`。用回执的任务 ID 调 `xhy_task_status`，等待 `completed`，按对应回执核对 `articles.json` 与正文 HTML 的 SHA-256。

已安装域运行前只核对对应 ID 和精确版本。模块仓库按所选系统解释器区分，升级解释器后新任务会安装到对应仓库。已有任务沿用其原仓库与解释器绑定。任务受理未知或已有写入回执时，用原任务 ID 和运行目录查询或核验。框架也支持 `task submission-status --store <仓库> --submission-id <原键> --run-dir <原目录>`。

操作浏览地址支持模块和操作 ID 中的点号。DSH 业务运行使用已登记的标准域。`local.*` 开发包的快照评审和无平台服务的单任务验收由框架 CLI 提供。见 [本地扩展离线评审](../framework/README.md#本地扩展离线评审)。

升级或回退时保留已验收的安装目录和任务数据。让新任务使用所选发布版，已有任务的恢复由原框架摘要对应的安装目录处理。框架的 `--runtime` 仍指定模块工作进程解释器。

---

## 三、Web UI 任务控制台（`client.js` + `/api/xhy-admin`）

浏览器半身（[client.js](client.js)）通过 DSH 标准 `window.__ModuleLoader__.load` 加载，挂载到：
- `settings.section`（id：`xhy-admin`，导航名：**协会易工作台**）：
  1. **总览与会话**展示框架就绪状态、操作统计及本机会话；
  2. **域与操作浏览器**：按读/写与关键词筛选，查看完整 Schema 并一键生成任务输入模板；
  3. **提交任务**：内置只读锁（`allowEffects: ["externalRead"]`）与写操作二次勾选确认（`--submit`）；
  4. **任务监控与回执**：经 SSE（`/api/xhy-admin/events`）实时刷新任务状态、醒目展示 `businessWriteAccepted: true`（写后失败防重发警告）与 `acceptedWrites` 回执，支持一键取消与只读 `reconcile`。
  5. **接口搜索**支持查询接口快照和对应域操作。
  6. **只读批次**按批次 ID 查询进度、分页查看子项或请求取消。
- `tool.call.toolview`（`xhy_task_submit`、`xhy_task_status`）：在对话流中直接渲染结构化任务状态与未决回执警告卡片。
