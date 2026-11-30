# 插件框架基础工作区

当前版本 **0.12.0** 已接入生产受控服务提供者 `xhy-admin`（`xhy.identity/v1`、`xhy.admin.read/v1`、`xhy.admin.write/v1`、`xhy.admin.upload/v1`、`xhy.admin.ledger/v1`）与 `xhy-super`（`xhy.super.read/v1`、`xhy.super.write/v1`，含 `deployPasswordFile` DPAPI 解密与可选 `allowedUploadDirs` 上传目录白名单），全仓 10 个 Node 业务域（`plugins/<domain>/`，`2.0.0`，共 201 项操作）均已迁移为纯原生 `isolated` 模块并通过宿主 `ServiceBroker` 执行与持久化写回执。

> 历史基线记录：0.12.0 初期曾使用 `legacy-write-isolated` 写业务过渡边界，0.11.0 曾使用 `legacy-isolated` 只读过渡边界（凭据/签名请求由旧执行器持有）；0.10.0 新增工作流显式合成写绑定（`--simulation`）与效果回执。下文各节保留的 0.9.0—0.12.0 过渡说明仅作历史架构与离线合成测试参考，不再代表当前生产服务能力缺失。参数、可执行示例和历史记录见[合成写工作流与后处理](../docs/插件化基础框架F4合成写工作流与后处理.md)、[只读迁移记录](../docs/插件化基础框架-只读业务迁移-个人列表.md)、[写业务迁移记录](../docs/插件化基础框架-写业务迁移-album-article-site.md)。

0.9.0 历史范围：F4 增加按上游结果选择扩展、required/observe 等待与失败语义，并持久保存选择。观察异常单独报告，主结果保持；未知状态仍待核验。继续使用独立 Node/Python 任务、作用域合成身份与固定服务实例。本批见 [动态扩展记录](../docs/插件化基础框架F4动态扩展与结果隔离.md)，前批见 [作用域服务](../docs/插件化基础框架F4作用域服务与合成身份.md)、[本地 DAG](../docs/插件化基础框架F4本地工作流与断点调度.md)、[持久服务](../docs/插件化基础框架F3独立服务与引用退役.md)与 [进程隔离](../docs/插件化基础框架F2独立执行与Windows隔离.md)。F5 和完整跨阶段退出审查仍待推进。

框架设计与阶段门槛见[设计文档](../docs/插件化基础框架与故障隔离设计.md)、[实现文档](../docs/插件化基础框架实现文档.md)；本批见[跨语言协议与 SDK 记录](../docs/插件化基础框架F1b跨语言协议与SDK.md)，此前版本管理见[F1b 安装登记](../docs/插件化基础框架F1b安装登记与版本管理.md)，首批基线见[F1 记录](../docs/插件化基础框架F1实施记录.md)。独立 framework 包不包含仓库外的设计文档，本文件提供独立使用所需说明。

## 环境与安装

F2 原生进程提供者要求 Windows 10 / Server 2016 及以上的 Job 创建属性；实际验收平台为当前 Windows x64。构建另需本机 .NET Framework 4.x 编译器，精确文件摘要见 `native.lock.json`；没有新增 npm/Python 包。构建会核对原生编译器，生成 `dist/native/` 下的 exe 及摘要。输入未变时保留已验证的原生字节；运行中不要重建框架目录。

构建和运行支持 Windows x64 上已安装的 Node 24 或更新版本。`upstream.lock.json` 记录参考构建使用的解释器摘要、上游提交和 npm 依赖锁。构建核对兼容版本、平台及锁定依赖。任务执行时记录实际解释器身份，旧任务的版本绑定继续生效。

跨语言测试使用 Windows 64 位 CPython 3.10–3.x。`python.lock.json` 记录版本范围及参考验收解释器。SDK 使用标准库，并以 `-I -S -B` 限制外部搜索路径、site 包和字节码缓存。构建只需 Node。测试默认探测 `python`，也可通过 `XHY_PYTHON` 选择电脑已有的解释器。

上游精确固定为 `@deepseek-ai/cordis@4.1.0`、Loader `1.1.0`、Include `1.1.0`，同步 Cosmokit `1.9.0`、Schemastery `3.19.0`；发布源码基线为 [60d811de43a819eb4317966845c9fc677c41b50d](https://github.com/deepseek-ai/deepseek-harness/commit/60d811de43a819eb4317966845c9fc677c41b50d)。使用 npm 发布制品，没有对上游打补丁。

在仓库源码根目录执行：

```powershell
npm.cmd --prefix framework ci --ignore-scripts --no-audit --no-fund
npm.cmd --prefix framework run build
npm.cmd --prefix framework run upstream:check
npm.cmd --prefix framework run python:check
npm.cmd --prefix framework test
```

单独解包的 framework 在包目录内去掉 `--prefix framework` 即可。`ci` 只安装 lockfile 中的版本；首次需要 npm 网络访问，已缓存依赖可追加 `--offline`。框架的依赖安装在自己的 `node_modules`，不修改旧 CJS 模块的依赖。测试包含 Windows 临时目录联接，受限环境禁止创建联接时须在正常权限下执行，不能把跳过算通过。

## 已实现的命令

以下命令从仓库根目录执行，无业务身份、appKey、登录及 `--submit` 参数。静态检查不会导入业务入口；仓库管理和 workflow prepare 修改本地元数据，task submit、workflow start/resume 实际执行已声明的本地操作。

```powershell
# 已实现命令与范围
node framework/dist/apps/cli/main.js help

# 检查一个包：schema、入口存在性、路径、版本与文件摘要
node framework/dist/apps/cli/main.js module inspect --directory framework/examples/modules/echo

# 一个坏包只显示为 unavailable，正常包继续列出
node framework/dist/apps/cli/main.js module list --directory framework/examples/modules

# 解释最终版本、提供者、依赖顺序、配置来源及摘要
node framework/dist/apps/cli/main.js profile explain --profile framework/profiles/minimal.json --modules framework/examples/modules

# 使用真实 Loader 切换 A/B 提供者；消费者不变，检查订阅和定时器清理
npm.cmd --prefix framework run demo
```

`profile explain` 可加 `--override 覆盖.json`。覆盖文件和 Profile 同 schema，但不能引入 Bundle。顺序为 Bundle → Profile → 显式覆盖；同一模块条目整体替换，未声明配置 schema 的模块只接受 `{}`。版本必须精确；多个提供者需要 `bindings` 指定，不依赖目录枚举顺序。Bundle 首期只支持同一 Profile 目录下的包内相对路径，不支持嵌套 Bundle。

模块使用 `module.json` 和操作输入/输出 schema；示例在 `examples/modules/echo`。业务入口在发现和配置编译时不会执行，测试入口也不会自动运行。示例函数自身可用以下命令独立验证，但这不是总线调用或进程隔离验收：

```powershell
node framework/examples/modules/echo/tests/run.mjs
```

静态检查首期最多 1,024 个文件、4,096 个目录项、32 层目录、32 MiB 包内容，JSON 文件最多 1 MiB；拒绝链接、目录联接、越界路径、Windows 路径别名、网络 schema 引用、未知关键字、重复操作及不安全整数。静态检查不启动进程；实际 task 执行另由 Windows Job 实施资源与时间限制。

## 本地扩展离线评审

`extension inspect` 静态检查显式指定的 `local.*` 模块。每个操作的 `executor` 须为 `isolated`，缺省值按 `isolated` 处理。检查输出包含包摘要、端点摘要、操作与服务依赖。管理员审查源码、依赖和检查结果后，在宿主管理的信任清单中记录 `id`、`version`、`packageDigest`、`extraEndpointsDigest` 及 UTC `approvedAt`。完整结构见 [信任清单 Schema](contracts/trusted-extensions.schema.json)。

```powershell
node framework/dist/apps/cli/main.js extension inspect --directory D:/Review/local.echo --endpoints D:/Review/extra-endpoints.json
node framework/dist/apps/cli/main.js extension freeze --directory D:/Review/local.echo --endpoints D:/Review/extra-endpoints.json --trust D:/Host/trusted-extensions.json --out D:/Review/echo-snapshot
node framework/dist/apps/cli/main.js extension verify --directory D:/Review/echo-snapshot --trust D:/Host/trusted-extensions.json
```

省略 `--endpoints` 时，信任清单中的 `extraEndpointsDigest` 填 `null`。端点摘要使用规范化 JSON 的 SHA-256。端点只接受精确路径，遇到内置路径、模板实例、保留前缀或重复记录即拒绝。端点声明格式见 [额外端点 Schema](contracts/extra-endpoints.schema.json)。

`freeze` 使用全新的输出目录，复制并复查模块包和端点，最后写入 `review.json`。`verify` 核对副本与当前的宿主信任清单。三条命令用于离线评审。JobHost 提供进程和资源隔离，同一 Windows 用户下运行的扩展代码拥有该用户的文件和网络访问权限。

### 提交已评审的本地任务

在 `--store` 指定的模块仓库根目录，由宿主管理 `trusted-extensions.json`。评审快照的批准记录须与该清单一致，Profile 须选择同一 ID、版本和包摘要的已安装模块。`local.*` 的单任务提交必须提供 `--extension-review`。操作须为 `isolated` 且效果为 `none` 或 `local`，身份、服务依赖和合成服务绑定须为空。

```powershell
node framework/dist/apps/cli/main.js task submit --store D:/Review/store --profile D:/Review/profile.json --module local.echo --operation echo --input D:/Review/input.json --run-dir D:/Review/echo-run --extension-review D:/Review/echo-snapshot
node framework/dist/apps/cli/main.js task status --run-dir D:/Review/echo-run
node framework/dist/apps/cli/main.js task reconcile --run-dir D:/Review/echo-run
```

任务目录保留私有模块包、`review.json` 和适用时的 `extra-endpoints.json`。`plan.json` 的 `localExtension` 固定评审摘要、模块摘要和端点摘要，幂等键也绑定该评审记录。启动前重新对照宿主信任清单和任务副本。撤回批准可阻止尚未启动的任务，原任务的 `reconcile` 继续核对冻结副本和原回执，`recovery.localExtensionVerified` 表示校验通过。端点清单用于记录评审范围，平台服务授权继续由内置端点白名单管理。

## 本地安装与引用管理

仓库必须显式指定，初始化目标必须是新目录。`module install` 只接受已准备好依赖的模块包，不联网、不执行 npm/pip 安装脚本、不导入业务代码；会执行可信解释器的版本探测。Node 默认固定当前解释器，Python 必须通过 `--runtime` 提供可信解释器路径。运行时只记录路径、版本和可执行文件 SHA-256，不复制 Node/venv，也未证明第三方依赖闭包或业务可运行性。

以下示例只创建本地版本引用，不会启动任务：

```powershell
$registryPath = 'outputs/framework-store-demo'
node framework/dist/apps/cli/main.js store init --store $registryPath
if ($LASTEXITCODE -ne 0) { throw '仓库初始化失败；请使用全新目录' }

$installed = node framework/dist/apps/cli/main.js module install --store $registryPath --directory framework/examples/modules/echo | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw '安装失败' }
node framework/dist/apps/cli/main.js module list --store $registryPath
node framework/dist/apps/cli/main.js module list --store $registryPath --id example.echo --version 1.0.0
node framework/dist/apps/cli/main.js profile explain --store $registryPath --profile framework/profiles/minimal.json

$reference = node framework/dist/apps/cli/main.js profile pin --store $registryPath --profile framework/profiles/minimal.json --owner demo-task-1 --kind task | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw '引用登记失败' }
node framework/dist/apps/cli/main.js module disable --store $registryPath --id $installed.id --version $installed.version --digest $installed.recordDigest
node framework/dist/apps/cli/main.js reference show --store $registryPath --owner demo-task-1

# 此时 remove 会返回 moduleInUse；先明确释放演示引用，再卸载。
node framework/dist/apps/cli/main.js reference release --store $registryPath --owner demo-task-1 --digest $reference.referenceDigest
if ($LASTEXITCODE -ne 0) { throw '引用未释放' }
node framework/dist/apps/cli/main.js module remove --store $registryPath --id $installed.id --version $installed.version --digest $installed.recordDigest
```

`module resolve/enable/disable/remove` 均要求精确 `id + version + recordDigest`。`packageDigest` 是包内文件摘要，安装时可用 `--package-digest` 核对；`recordDigest` 还包括解释器记录，不能混用。相同 ID/版本不能覆盖为其他内容或解释器，卸载也保留这一约束；新内容需发布新版本。重复安装不自动启用已停用版本。

`module list --directory` 的 `available` 仅表示静态检查通过；`--store` 还验证安装记录及固定解释器字节。两者都不代表业务初始化成功。坏包显示为 `unavailable`，其他正常包继续可见；共享目录损坏会报 `storeCorrupt`，不会重建为空仓库。

仓库列表可用 `--id` 与 `--version` 精确筛选，返回格式仍为数组。并发初始化可用 `store init --if-missing true`，框架会核验已发布的仓库头和目录。CLI 安装与启用在正常写锁竞争时短暂等待。配置层合并后只核验最终选择的模块，固定引用时复核对应的安装记录。

`profile pin` 冻结组合配置、提供者、包摘要及安装记录，owner 不允许改绑或在释放后复用。停用只阻止新组合选择，旧引用仍通过 `reference show` 解析原版本。卸载检查所有活动引用；坏引用也保留卸载保护。`reference release` 只释放本地的 `task` 保留声明，不是任务完成、取消或外部写入回滚。F3 假服务会从原任务派生 `pending` 精确引用，禁止手工释放。只有效果结清、任务终态及进程清理均有持久证据时，平台才自动退役派生引用；原 task 引用保持不变。物理 GC 未实现。

安装以复制、复核和原子目录提交完成。中断残留与未登记包不会被新组合选中；显式重试可复用相同的完整包。卸载先提交不可见状态，再将文件移入 `.trash`；文件移动失败会保留原包并报告，当前没有物理删除/GC 命令。元数据与临时文件有大小限制，但尚无自动仓库清理。

写操作使用本机进程互斥锁。中断后先执行 `store status --store <目录>`，只有显示原进程已退出时，才可用 `store recover-lock --store <目录> --token <原 token>` 恢复；会保存旧锁证据。存活进程、其他主机、权限导致的未知状态及无所有者记录的锁均不会自动清除。只验证了本地 Windows 文件系统和进程退出故障，未验收网络盘或断电持久性。

## 协议边界

`xhy-bus/1` 当前冻结 14 种消息：`hello/ready/invoke/result/progress/cancel/cancelled/error`、`service.request/response/revoked`、`artifact.propose/committed/rejected`。一条连接只服务一个 attempt，每个方向从 1 递增序号。握手校验模块版本、包摘要、解释器记录和操作集合，通过之前不发送业务输入或服务句柄。可选能力 `services/1`、`artifacts/1`、`effects/1` 显式协商，必要能力缺失立即失败。

服务只能使用本次 `invoke` 授予的句柄，不能自报身份或切换提供者；撤销后不接受新请求，已发请求仍可交回应答。请求 ID 跨服务/产物消息共用，已应答也不能复用；每个 attempt 最多 16 个在途请求、1,024 个累计请求。写服务必须带唯一 `effectId`，应答必须带匹配收据；未应答先保留 `unknown`。`accepted/rejected/not_sent/unknown` 与 `not_run/passed/failed/inconclusive` 分开保存，取消和通道终态不抹掉写入事实，也不授权重试。

产物提交只接受安全的暂存相对路径和摘要/大小/媒体类型，应答必须与请求一致。`result.artifacts` 只能引用本 attempt 收到确认的产物，未应答请求会阻止 `result`；`error/cancelled` 可以结束通道并保留未决状态。真实 task 会核对普通文件、链接数、读取前后状态和摘要，另存字节并 fsync，再提交 journal 才应答。单独的协议演示仍没有持久任务；消息字段本身不证明持久化。

单帧含换行最多 1 MiB；未结束帧同样限额。JSON 最多 64 层、100,000 个值，拒绝重复键、非有限数、不安全整数和不完整 Unicode；长 ID 使用字符串。错误为稳定 code/phase/公开摘要，不带 stack 或 retryable 授权。实际 task 还限制消息总数、stdout/stderr 和 OS 资源；没有全局吞吐承诺。

`packages/sdk-node/client.ts` 提供异步 `WorkerClient`，通过 `signal` 观察协作取消；`NodeChannel` 有背压并在流异常/关闭时拒绝挂起发送。调用者拥有流句柄，关闭时如仍有在途写入，错误守卫保留到写回调或流关闭，以避免迟到错误逃逸。

`packages/sdk-python/xhy_bus.py` 提供标准库 `ProtocolSession/Channel/WorkerClient`；代理顺序执行服务和产物请求，在协议接收点观察取消，不会中断占用 CPU 的 Python 代码。它对随包消息 schema 使用严格的有限关键字校验器，未知关键字会在加载时失败；它不是业务模块的通用 JSON Schema 引擎。业务输入/输出 schema 继续由宿主 Registry/Ajv 核验，SDK 不选择协会身份、重试写入或持久化结果。

SDK 接收真实流，但不启动或监督业务进程；`WorkerPin` 必须由可信启动层产生，worker 自报值不是 OS 证明。持久任务与效果核验由 task 执行器提供；生产写入仍未接入，不能使用协议合成演示代替。

## 跨语言合成演示

从仓库根目录运行以下命令；路径应指向与 `python.lock.json` 匹配的 Python。独立包在包目录内使用 `dist/apps/cli/main.js`。

```powershell
node framework/dist/apps/cli/main.js protocol demo --python 'C:\Python314\python.exe'
```

命令运行固定的 `examples/protocol/worker-node.mjs` 和 `worker-python.py`，分别通过真实 stdio 完成握手、纯本地假服务请求、UTF-8 文件提议、合成确认和结果。宿主核对实际文件字节，报告两种语言的候选输出和文件摘要一致；临时文件在测试进程退出后清理。无需登录、appKey、`--submit` 或网络，不会发布文章。

演示只使用固定合成入口，文件确认没有持久化 journal，不能作为任务产物交给真实业务；不支持传入任意插件入口。超时只终止演示创建的直接进程，这些固定夹具不创建后代；不承诺 Job 内存/进程数限制或进程树回收。不要把它当作通用 `invoke` 或 F2 隔离实现。

## 独立包验证

```powershell
# 输出目录必须全新，且位于 framework 包目录之外
node framework/scripts/package-check.mjs --out outputs/framework-package-check
```

脚本先构建，再按白名单生成带文件摘要的 `.tgz`，解压到仓库外的新临时目录，执行离线 `npm ci`、工具链检查、组合/协议演示、CLI 仓库生命周期、Node/Python 真实任务及假服务响应丢失后的核验与重复提交检查，最后运行全套框架测试。打包入口的任务检查发生在包外重建之前。清空 `NODE_PATH/NODE_OPTIONS/PYTHONPATH`，Python 还使用 `-I -S -B`。报告和日志保存在指定目录，临时验证目录可回查；解释器本身不包含在框架包内。

验收包在 `tests/fixtures/` 中携带 DPAPI 脚本和公开的 SSL 合成测试样本。两组超管测试使用包内文件和本地模拟传输。

它是框架自身的开发验证包，不是旧 `distribution.cjs` 的业务运行版本。根项目源码 ZIP 包含 framework 源码；旧自包含业务分发仅附带说明，不捎带这套新运行时。不要在已封存的旧分发目录内安装新依赖，否则会改变其文件摘要。

## 本地任务执行

先安装模块并使用明确的 Profile。已有仓库可省略 init；命令不会自动选择其他解释器或版本。下列 input.json 内容是 `{"text":"hello","sourceId":"9223372036854775807"}`：

```powershell
node framework/dist/apps/cli/main.js store init --store outputs/f2-store
node framework/dist/apps/cli/main.js module install --store outputs/f2-store --directory framework/examples/modules/echo
node framework/dist/apps/cli/main.js task submit --store outputs/f2-store --profile framework/profiles/minimal.json --module example.echo --operation echo --input input.json --run-dir outputs/f2-echo-run
node framework/dist/apps/cli/main.js task status --run-dir outputs/f2-echo-run
node framework/dist/apps/cli/main.js task cancel --run-dir outputs/f2-echo-run
```

Python 使用相同 task 命令；安装时 `module install --runtime <精确Python路径>`。可运行的样例包在 `examples/execution/node` 和 `examples/execution/python`，其 `run` 操作测试输入为 `{"mode":"normal","text":"hello 中文","sourceId":"9223372036854775807"}`，Profile 选择对应 `synthetic.execution-node` 或 `synthetic.execution-python` 1.0.0，config 为空对象。

`task submit` 支持 effect=none/local 的无身份操作，以及下节显式 synthetic 身份与受控只读服务；无生产读写服务或业务资源作用域。执行即发生本地操作，不是预览。入口按操作 ID 导出函数：Node 为 `async echo(input, config, context)`，Python 为 `echo(input, config, context)`。context 提供 progress、artifact、services 和 service；显式 simulation 授予假写服务句柄，platformProviders/identity 按声明授予合成只读句柄，两种模式不能混用。Node 另有 signal。不得把生产调用藏进 local 声明。

新提交需要新目录，固定 Profile、模块/解释器/框架摘要及版本引用。建议显式提供 `--submission-id <唯一稳定键>`；相同键和相同请求返回原 taskId，摘要或目录冲突拒绝，准备中断返回 unknown，不另起执行。CLI 在 task.accepted 落盘后返回 accepted；这不代表执行成功，最终检查 status、cleanupStatus、effects 和 artifacts。CLI 退出不会取消任务。status 只读，cancel 请求协作取消，250 ms 后可终止该调用的 Job。

报告分别记录输出、进度、产物 SHA-256、原生退出与清理。守护进程被强杀时 OS 仍会清理 Job，但确认丢失，报告保留 cleanupStatus=unknown。`task status` 在任务失败时也正常输出状态，调用者必须检查 status/error；进程退出码仅表示查询命令是否成功。

提交返回异常且已经取得原提交键和目录时，使用 `task submission-status --store <仓库> --submission-id <原键> --run-dir <原目录>`。查询从已登记的提交和任务日志读取受理状态。提交状态未知时继续查询原目录，已有任务通过 `task status` 或 `task reconcile` 回查。

当前 `journal/events.jsonl` 是事实来源，`state.json` 只是可丢弃缓存。日志记录 taskId、planDigest、序号、前一摘要与事件摘要，每次确认前 fsync。尾部残片由 reconcile 保存证据后截断；完整帧损坏直接拒绝。产物独立保存、fsync、journal 提交后才可见，孤立文件不作为已提交产物。终态查询和核验会复核产物摘要，缺失或改变时不报告 completed。

限制：单帧 1 MiB、stdout 总计 8 MiB、stderr 64 KiB、2,048 条消息；产物最多 16 个、单个 1 MiB、总计 8 MiB。Job 使用模块声明的时间/内存/进程数限制及固定 CPU 50% hard cap；同仓库同安装包在当前 Windows 会话内限制 maxParallel。没有跨会话全机任务总额承诺。

## F3 核验与本地假服务

```powershell
# 原任务必须由同一精确框架和解释器处理；不重启 worker、不重发写入。
node framework/dist/apps/cli/main.js task reconcile --run-dir outputs/f2-echo-run

# 仅初始化本地测试权威记录目录，不登录、不访问网络。
node framework/dist/apps/cli/main.js simulation init --directory outputs/f3-fake-service
# 显式启动独立服务进程；process 配置需要它，任务不会自动启动或重启服务。
node framework/dist/apps/cli/main.js simulation start --directory outputs/f3-fake-service
node framework/dist/apps/cli/main.js simulation status --directory outputs/f3-fake-service
# 测试结束后停止服务。
node framework/dist/apps/cli/main.js simulation stop --directory outputs/f3-fake-service
```

reconcile 修改原任务日志和可重建缓存，先确认原监护进程已退出，按 PID、创建时间和主机恢复写锁；存活、未知或缺所有者的锁不接管。它复核原版本、产物、原生清理回执和假服务记录，创建新的 verification-only attempt，保留原执行失败；不会重跑模块。任务返回 needsReview 时必须继续检查 effects，命令退出码 0 不表示任务成功。

`simulation start` 固定精确 Node 与框架摘要，服务通过独立 Windows named pipe 接收本地请求，实例 UUID、PID/创建时间与私有认证值共同绑定连接。status 为只读，不输出认证值。服务停机后需显式 start，再 reconcile 原任务；无回查结果时保留 unknown。start/stop 超时返回不确定状态，不自动启动替代实例。这里没有 HTTP 或生产接口。

假服务配置文件示例：`directory` 使用 init 输出的绝对路径，`serviceId` 使用其实际 UUID；scope 是测试资源名，不能填生产对象。

```json
{
  "kind": "fake-write",
  "directory": "D:/your-test/fake-service",
  "serviceId": "使用-init-返回值",
  "scope": "demo-resource",
  "transport": "process",
  "behavior": "drop-response",
  "delayMs": 0
}
```

为 `synthetic.execution-node` 或 `synthetic.execution-python` 的 `run` 输入设置 mode=effect，再向 task submit 添加 `--simulation <配置文件>`。Node 的 mode=ignore-effect-error 可演示“候选输出已返回但写入未知，因此不能成功”；reconcile 回查 accepted/passed 后才可发布原候选结果。behavior 可为 normal、drop-response、reject、verification-fails；delayMs 为 0–2000。transport 省略或 inline 保持宿主内假文件服务，process 使用上面显式启动的服务。

故障配置仅用于合成测试：processFault 只能与 transport=process 同用，可为 exit-before-write、exit-after-write、hold-after-write。前两者主动退出服务，第三个在落盘后不应答；调用超时仍保留 unknown。pauseAt 可为 after-pending、after-prepared、after-authorized、after-consumed、after-send、after-receipt、before-close、after-retirement-prepared、after-retirement-commit，让监护进程停在持久边界等待测试终止；普通调用不要设置。

本批每个任务最多一个假写意图。同资源先保留 pending 和原版本引用，再记 prepared、authorized、permit、consumed；消费记录落盘后才能发送。许可只用一次，没有重试路径。响应丢失保留 unknown，服务回查与写入结果分开记录；accepted/failed 不等于成功，取消不等于撤销。同资源未决时阻止新的写入；其他资源和本地任务可继续。

只有可证明未授权、没有许可/消费记录、没有残片或孤立 pending、进程清理确认且回查无记录时，才可判 not_sent。授权或消费之后即使假服务暂时查不到，也仍为 unknown。核验结清、任务终态和清理已确认后，退役先追加 reference.release.prepared，落盘不可变证明，再提交仓库引用 inactive，最后记录 reference.released；status 的 effectReferences 显示已确认退役。任一中断可通过原 task reconcile 补齐，不会重发。未知写入、核验失败或清理未知保留 pending 引用；原 task 引用不自动释放。不要手工删除 pending 或修改旧计划摘要。

日志上限 64 MiB / 10,000 事件，每帧最多 1 MiB；假服务回查最多 10,000 记录 / 64 MiB，连接帧最多 1 MiB，调用超时 4 秒。暂无日志压缩、轮转或多机存储支持。真实权限故障仅针对测试新建的共享目录树，自动恢复原 ACL；不是整卷磁盘满、物理断电或网络盘验收。监护进程能写诊断时报告 storageUnavailable，该诊断不能代替日志或进程清理回执。清理回执缺失时，即使回查 accepted/passed，也仍 needsReview 并保留版本引用。

业务代码仍是受信任模块，Job 不是文件/网络安全沙箱。历史任务继续使用保存的原精确执行器；0.9.0 不改绑 0.4.0—0.8.0 的旧计划。直接调用 JavaScript API 的调用方须 await reconcileTask，它需要等待独立服务回查；CLI 参数保持兼容。

## 本地 DAG 工作流

首批仅接受 effect=none/local、identityType=none、无 resourceScopes/requires 的操作。prepare 校验全图、冻结精确 Profile/接口提供者、解释器、配置、schema、输入和框架摘要，创建 task 版本引用与 workflow.accepted 日志；此时没有子任务。start 启动独立调度进程，客户端退出不取消已接受的工作流。以下路径须使用全新目录：

```powershell
$workflowStore = 'outputs/f4-workflow-store'
node framework/dist/apps/cli/main.js store init --store $workflowStore
node framework/dist/apps/cli/main.js module install --store $workflowStore --directory framework/examples/workflow/node
# 改为与 python.lock.json 一致的可信解释器路径。
node framework/dist/apps/cli/main.js module install --store $workflowStore --directory framework/examples/workflow/python --runtime C:/Python314/python.exe
# 保存 UTF-8 输入；长业务 ID 始终为字符串。
'{"text":"hello 中文","sourceId":"9223372036854775807"}' | Set-Content -Encoding utf8 outputs/f4-input.json
node framework/dist/apps/cli/main.js workflow prepare --store $workflowStore --profile framework/profiles/workflow-local.json --workflow framework/examples/workflow/chain.json --input outputs/f4-input.json --run-dir outputs/f4-workflow
node framework/dist/apps/cli/main.js workflow start --run-dir outputs/f4-workflow
node framework/dist/apps/cli/main.js workflow status --run-dir outputs/f4-workflow
# 取消请求持久保存；运行中的调度器向所属子任务传递取消。
node framework/dist/apps/cli/main.js workflow cancel --run-dir outputs/f4-workflow
# 只有原调度器确认退出后才接管；completed/failed/cancelled 返回原终态。
node framework/dist/apps/cli/main.js workflow resume --run-dir outputs/f4-workflow
```

完整定义见 `examples/workflow/chain.json`，契约见 `contracts/workflow.schema.json`。节点 select 使用 `{module, operation}`，或 `{interface}` 经 Profile 的 bindings 唯一选定提供者。needs 显式声明依赖；inputs/outputs 按字段使用 `{literal: ...}`、`{input: "/text"}` 或 `{node: "normalize", path: "/text"}`。仅接受对象字段路径，支持 JSON Pointer 的 ~0/~1 转义；不索引数组、不执行表达式。节点输入及最终输出需闭合对象 schema；节点间映射需保证源字段存在且字段 schema 等价，不做一般 JSON Schema 子类型推断、引用展开或对象级组合约束。需要转换时使用明确的转换节点。

最多 32 节点、maxParallel=1—4，单个输入/结果上限 64 KiB。并发上限属于一个工作流；节点仍受各自 Windows Job 配额约束，没有全局资源调度或性能保证。continueIndependent 只阻塞失败节点的后继，独立节点继续；failFast 停止接纳新节点并取消在途节点，已完成结果保留。下游只读取已通过 schema、产物摘要和清理核验的结果，不接收失败节点的空值。

status 只读，从不可变计划、哈希链日志及子任务证据重建，workflow-state.json 只是缓存。每个派发先持久化固定输入与稳定 submissionId，再提交子任务、记录接受确认。调度器强退时已接受子任务由自己的监护进程继续；恢复认领原 taskId，不产生新的 worker attempt。子任务自身监护进程失败仍沿用 F3 核验规则，不由工作流重启。原引用允许停用后的版本继续完成旧计划，Profile 后续修改不影响旧计划；框架或解释器变化则拒绝续接。

取消到达已退出/未启动的调度器时仅保存请求，需要显式 resume 才处理排队节点和仍在运行的子任务。取消已持久化后不会撤回；完成态调用 resume 不执行节点。状态 interrupted 表示调度器退出，needsReview 表示证据、启动或清理尚不确定。启动未知保留并发名额，容量全被未知节点占用时后续节点 blocked；修复证据后显式 resume 可重新评估未派发的 blocked 节点。已有 submissionId、目录或接受记录不完整时保守停留，不自动补造子任务。日志残片只在显式恢复时隔离，完整帧损坏不跳过。

多个工作流共享仓库时，准备、调度及派生子任务对尚未取得的元数据锁最多等待 5 秒；不会删除、接管未知锁，不重放已进入的元数据写入。等待超时保留原错误与提交证据，需检查原目录后再处理。直接调用 JavaScript API 时须 await prepareWorkflow；CLI 参数不变。

工作流及子任务的 task 引用都保留，不自动 GC。不要手工释放仍需恢复的引用或修改旧计划。0.9.0 另支持下节的合成身份、只读服务及动态扩展；没有操作自动重试、工作流版本迁移、跨节点共享业务服务句柄、真实身份、生产请求或外部写入工作流。

## 生产服务提供者与原生隔离模块（F5 当前基线）

当前 0.12.0 的 `platformProviders` 已支持三类提供者：
- `synthetic-read`：本地离线合成只读服务（`synthetic.identity/v1`、`synthetic.request/v1`）；
- `xhy-admin`：普通协会生产服务（`xhy.identity/v1`、`xhy.admin.read/v1`、`xhy.admin.write/v1`、`xhy.admin.upload/v1`、`xhy.admin.ledger/v1`），按 `(method, path, effect)` 目录白名单与 `shId`/`branchId` 作用域在宿主侧硬拦截，凭证仅在宿主内解密，Worker 零凭据；支持 `allowedUploadDirs` 限定上传源目录；
- `xhy-super`：超管生产服务（`xhy.super.read/v1`、`xhy.super.write/v1`），与 `xhy-admin` 严格隔离不自动提权，支持 `deployPasswordFile`（DPAPI 加密口令文件，适用于 `cleanEnvironment()` 守护进程）与 `allowedUploadDirs`。

`task status` 在任务失败但已有远端写入被接受时，会直接输出 `businessWriteAccepted: true`、`acceptedWriteCount` 与 `acceptedWrites` 摘要，防止将写后报告失败误读为未发送而重复提交。物理 GC 与跨机分布式锁仍未实现。

> 下文 `legacy-isolated` / `legacy-write-isolated` 与 `synthetic-read` 章节保留历史过渡边界与离线合成演练说明。

## legacy-isolated 只读业务

0.11.0 起清单操作可声明 `"executor": "legacy-isolated"`，仅允许 `effect=none|externalRead`、非合成身份、无资源作用域、无服务依赖且 `retryPolicy=never`。框架仍负责独立 worker、Windows Job、日志、输入/输出校验和清理，但不分配服务句柄；凭据、会话、签名网络请求和业务重试由原执行器持有，因此不能标记为 `isolated`。

`task status` 的 `executionBoundary` 显示该边界（旧计划缺省 `isolated`），`effect` 显示 `legacy-isolated`。`task submit` 对该操作拒绝 `--identity`。首个模块为 `person.list`：

```powershell
node framework/dist/apps/cli/main.js store init --store outputs/person-store
node framework/dist/apps/cli/main.js module install --store outputs/person-store --directory person-read/module
node framework/dist/apps/cli/main.js task submit --store outputs/person-store --profile person-read/profile.example.json --module person.list --operation list --input 输入.json --run-dir outputs/person-task
node framework/dist/apps/cli/main.js task status --run-dir outputs/person-task
```

Profile 的 `legacy.cli` 指向已安装的 `person-cli.cjs`；`legacy.env` 只允许 LOCALAPPDATA/APPDATA/USERPROFILE/HOMEDRIVE/HOMEPATH/PATH，用于旧执行器解密 DPAPI 会话，不要放凭证。旧 `person-cli.cjs` 入口保持不变。详见 [person-read](../person-read/README.md) 与 [迁移记录](../docs/插件化基础框架-只读业务迁移-个人列表.md)。

## legacy-write-isolated 写业务

0.12.0 起清单操作可声明 `"executor": "legacy-write-isolated"`，要求 `effect=externalWrite`、真实身份类型（非 none/synthetic）、非空 `resourceScopes`、`retryPolicy=never` 且无服务依赖。框架负责独立 worker、Windows Job、日志、输入/输出校验和清理，但不发放写许可、不保存框架级效果收据；会话、签名请求、写前收据、回查与恢复由旧执行器持有。`task submit` 拒绝 `--identity`/合成写绑定；`task status` 显示 `executionBoundary=legacy-write-isolated`、`writeTracking=legacy-executor`。`completed` 只表示包装任务完成，业务写入结果看 `output` 和 `output.legacyRunDir`。失败/未知不重试。

```powershell
node framework/dist/apps/cli/main.js store init --store outputs/album-store
node framework/dist/apps/cli/main.js module install --store outputs/album-store --directory album-write/module
node framework/dist/apps/cli/main.js task submit --store outputs/album-store --profile album-write/profile.example.json --module album.create --operation create --input 输入.json --run-dir outputs/album-task
node framework/dist/apps/cli/main.js task status --run-dir outputs/album-task
```

模块见 [album-write](../album-write/README.md)、[article-write](../article-write/README.md)、[site-write](../site-write/README.md)。site.build 在 225 删除重复栏目 90185 后完成模块 9979 标题更新与恢复，详见写业务迁移记录。

## 合成身份与作用域服务

`task submit` 和 `workflow prepare` 可加 `--identity <JSON>`，仅接受 `{"kind":"synthetic","tenantId":"字符串","subjectId":"字符串"}`。业务清单用 `identityType: synthetic`，通过 requires 声明合成接口与作用域。请求数据的操作用 `effect: externalRead`；其他真实身份、HTTP 或写入服务未接入。prepare 仍不启动节点；start/submit 实际执行本地测试操作，均没有 --submit。

以下在仓库根执行，所有输出路径须全新。Python 样例安装需要实际锁定解释器路径；也可以先仅安装 Node 样例。

```powershell
node framework/dist/apps/cli/main.js simulation init --directory outputs/f4b-service
node framework/dist/apps/cli/main.js simulation identities --directory outputs/f4b-service --input framework/examples/services/identities.json
node framework/dist/apps/cli/main.js simulation start --directory outputs/f4b-service
$scopedProvider = node framework/dist/apps/cli/main.js simulation provider --directory outputs/f4b-service --id synthetic-authority | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw '提供者固定失败' }
node framework/dist/apps/cli/main.js store init --store outputs/f4b-store
node framework/dist/apps/cli/main.js module install --store outputs/f4b-store --directory framework/examples/services/node
$scopedProfile = @{
  schemaVersion = 1; id = 'scoped-demo'; bindings = @{}
  modules = @(@{ id = 'synthetic.reader-node'; version = '1.0.0'; config = @{} })
  platformProviders = @($scopedProvider)
}
$scopedProfile | ConvertTo-Json -Depth 12 | Set-Content -Encoding utf8 outputs/f4b-profile.json
node framework/dist/apps/cli/main.js task submit --store outputs/f4b-store --profile outputs/f4b-profile.json --module synthetic.reader-node --operation read --input framework/examples/services/input.json --identity framework/examples/services/identity.json --run-dir outputs/f4b-read
node framework/dist/apps/cli/main.js task status --run-dir outputs/f4b-read
# 原任务结束后显式停止服务
node framework/dist/apps/cli/main.js simulation stop --directory outputs/f4b-service
```

Profile 的 platformProviders 目前只接受 synthetic-read，公开两个固定接口：synthetic.identity/v1 的输入为 `{}`；synthetic.request/v1 的输入为 `{"key":"数据键"}`。它们返回冻结身份对应的合成数据，不把连接令牌传给 worker。多提供者需要 bindings 显式选择。元数据含 serviceId/instanceId/frameworkDigest；服务重启后旧计划拒绝自动绑定新实例。`simulation provider` 必须在服务启动并配置合成身份后调用。

所有句柄都限制在 task/invocation/attempt 与完整合成身份内，声明的作用域是最大授权边界，本批不跨调用共享句柄。每次调用最多 16 个服务、64 次请求、4 个在途请求；当前任务消息队列串行处理服务请求。请求超时为 4 秒；错误会撤销失败句柄，取消或平台服务停用会中断连接。捕获服务错误不能把任务转为成功。status 显示日志重建的 serviceRequests/serviceErrors/serviceUnanswered/serviceRevoked；未应答读取不会触发新 worker。

`simulation identities` 实际写本地测试配置，可改变某身份的 allowed 或 data；fault=disconnect/stall、delayMs=0—2000 仅用于故障演练。配置最多 32 个身份，每身份 32 个字符串数据键。不要放入真实凭证或生产数据。Node/Python 样例通过相同 SDK 代理；工作流沿用原映射格式，并在 prepare 时加 --identity。无身份节点不会继承它；恢复时改写原身份输入文件或 Profile 不会改变冻结计划。

## 动态扩展工作流

节点选择器可写为以下形式；properties 的映射规则与 inputs 相同，引用的节点必须是显式 needs 的祖先。贡献仍声明在模块清单 contributes 中，不包含可执行脚本。复杂探测通过显式的、受独立任务预算约束的前置节点完成。

```json
{ "id": "chosen", "select": {
  "extension": "synthetic.decorate/v1", "mode": "required",
  "properties": { "engine": { "node": "probe", "path": "/text" } }
}, "needs": ["probe"], "inputs": {
  "text": { "node": "probe", "path": "/text" }, "sourceId": { "node": "probe", "path": "/sourceId" }
} }
```

prepare 冻结 Profile 中最多 32 个候选及其版本、配置、预算、身份和提供者实例。候选输入/输出 schema 必须等价，身份必须完全相同；所有候选均受原版本引用保护。按 match 的精确 JSON 等值条件匹配，唯一最高 priority 获选。静态歧义在准备时拒绝；动态歧义或无匹配在前置完成后记为该节点失败，不派发 worker。没有自动回退或换候选。

mode 必须显式声明：required 参与流程决定，失败/超时遵循原 failurePolicy；observe 同样等待终态和清理，但普通失败只进入 observationErrors，不触发 failFast。observe 不能作为 required 的直接或间接前置，也不能成为工作流 outputs 的数据源。串行顺序用 needs，独立节点由 maxParallel 限制并行；needs 始终要求成功，前置观察失败会阻止依赖它的后续观察。没有后台脱离监护的通知，也没有自动广播到全部贡献者；多个观察调用须显式声明多个节点。

status 的 result 从 required 节点派生，可在观察尚未完成时显示已知主结果；原 output 只在整体 completed 时返回。观察失败且清理确认后整体可 completed；观察的启动、结果或清理未知仍为 needsReview，output 为 null，不能被后处理改为成功。选择先写入 extension.resolved，再写节点输入与派发意图；显式 resume 沿用原选择、原身份和原子任务，不重新选型或重跑。

以下本地样例根据 probe 输出选择 Python 扩展，然后运行故意失败的 Node 观察扩展；最终结果为 PYTHON，observationErrors 保留观察异常。先完成环境安装和 build；使用全新 store/run-dir：

```powershell
node framework/dist/apps/cli/main.js store init --store outputs/f4c-store
node framework/dist/apps/cli/main.js module install --store outputs/f4c-store --directory framework/examples/workflow/node
node framework/dist/apps/cli/main.js module install --store outputs/f4c-store --directory framework/examples/extensions/node
node framework/dist/apps/cli/main.js module install --store outputs/f4c-store --directory framework/examples/extensions/python --runtime (Get-Command python).Source
node framework/dist/apps/cli/main.js workflow prepare --store outputs/f4c-store --profile framework/profiles/workflow-extensions.json --workflow framework/examples/extensions/chain.json --input framework/examples/extensions/input.json --run-dir outputs/f4c-flow
node framework/dist/apps/cli/main.js workflow start --run-dir outputs/f4c-flow
node framework/dist/apps/cli/main.js workflow status --run-dir outputs/f4c-flow
```

子任务已接受之后的恢复只认领原任务；选择后尚未派发的节点按原选择继续。工作流定义 schemaVersion 保持 1；0.9.0 的内部 workflow-plan v2 固定候选，0.10.0 的 v3 进一步固定合成写绑定。0.9.0 及更早计划须原精确执行器，不修改旧计划以适配新内部结构。
