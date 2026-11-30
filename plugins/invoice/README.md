# 会费发票域插件（`invoice@2.1.7`）

模块在 `@xhy/framework` 中运行，提供 **4 个只读操作和 1 个写入操作**。宿主以普通协会身份签发服务授权。

- 只读操作仅获 `xhy.identity/v1` 和 `xhy.admin.read/v1`。标记操作还使用 `xhy.admin.write/v1` 和 `xhy.admin.ledger/v1`。
- CLI 提交时传入 `--identity <identity.json>`，文件包含 `kind: "association"`、`shId`、`branchId` 和 `adminId`。可参考 [只读 Profile 示例](profile.example.json) 配置 `platformProviders`。

## 快速发现（两级渐进）

```powershell
# 第 1 级：查看本域操作列表（支持 --effect read|write 与 --group）
node plugins/invoice/cli.cjs ops
# 第 2 级：按需展开单个操作的输入/输出 Schema 与生效限额
node plugins/invoice/cli.cjs op-schema --operation orders.list
```

## 操作清单

| 操作 ID | 读写 | 分组 | 执行器 | 并发 / 超时 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `detail` | READ | `core` | `isolated` | 4 / 60s | 发票详情原生只读模块（invoice.detail.inspect） |
| `orders.list` | READ | `orders` | `isolated` | 4 / 60s | 服务订单/开票状态原生只读模块（invoice.orders.list） |
| `orders.export` | READ | `orders` | `isolated` | 4 / 60s | 会费/发票订单原生只读导出模块（invoice.orders.export） |
| `orders.mark-invoiced.preview` | READ | `orders` | `isolated` | 2 / 300s | 逐单预检目标订单和开票资格 |
| `orders.mark-invoiced` | WRITE | `orders` | `isolated` | 1 / 300s | 标记已开票，回查每笔订单状态 |

## 开票预检与回查

DSH 使用 `xhy_task_submit`，传入 `domain: "invoice"`、`operation: "orders.mark-invoiced"` 和输入对象。输入包含 `target.shId`、`target.branchId`（总会可填 `"0"`）、`identity.adminId`，以及 `args.outTradeNos` 或 `args.notifyIds` 其中一组。每批接受 1–100 个唯一字符串。按记录 ID 查询会最多读取 50 页，每页 100 条，超过范围可用平台业务订单号直接定位。

默认运行只读预检。实际标记需用户授权，并同时传入 `submit: true` 和 `args.dryRun: false`。CLI 可用 `orders.mark-invoiced.preview` 预检，实际标记需 `--submit`、允许 `externalWrite` 的 Profile 和 `args.dryRun: false`。任一订单无法唯一定位、归属或状态异常时，整批不发送。

预检保留订单的开票状态码。`0` 为待开票，`1` 为已开票，`-1` 为无需开票。已支付且为 `-1` 的订单会返回 `requiresApproval: true`。整批符合提交条件时，预检状态为 `approvalRequired`。

在 DeepSeek Harness 对话提交含 `-1` 的批次时，原生授权卡片会列出协会、分支、管理员、整批订单号、记录 ID 和当前状态。核对后选择「允许一次」。宿主将授权保存到插件数据目录 `approvals/`，绑定提交 ID、完整身份、写契约、整批目标和参数，有效期 5 分钟。宿主在重新查询每笔订单并核对归属、支付和开票状态后，原子地记录授权已消费，再派发一次写请求。拒绝、超时或当前对话无法发起授权时，批次停止。任务台 HTTP 入口会返回逐单预检结果，含 `-1` 的实际提交需通过对话授权。批次只有待开票订单时，按普通提交和回查流程处理。

标记操作在发送前按订单写入防重账本，可另传 `args.batchKey` 绑定同一批订单。账本分平台、协会、分支和本地任务仓库保存。平台受理看 `writeAccepted`，逐单确认已开票看 `businessVerified`。宿主先落盘 `effect.receipt`，再用任务冻结的只读契约逐单查询，另记 `effect.verified`。

遇到 `needsReview` 时，通过 `xhy_task_status` 的 `reconcile` 操作核验原任务。宿主使用原来的协会身份、订单目标和只读契约，逐单结果见 `invoiceReadback`。响应丢失时，回查可确认订单已开票，原写请求的受理状态仍保留为 `unknown`。回查报告的 `recovery.sentRequests` 为 `0`。

2026-11-29 在协会 225 使用普通会话提交一笔待开票订单，取得一条受理回执，独立回查确认开票状态由 `0` 变为 `1`。另一笔无需开票订单的真实预检返回待授权。`-1` 的授权、拒绝和状态变化路径由离线测试覆盖。

2026-11-30 在已安装的 Harness 授权服务中记录用户对一次操作的明确许可。对一笔已支付的无需开票订单提交一次标记，取得受理回执，独立回查确认状态由 `-1` 变为 `1`。验证范围和复跑方式见 [跨机交接](../../docs/未收录能力扩展与逃生舱-交接.md)。

同日使用 `2.1.7` 的任务台 HTTP 提交入口，在协会 225 对一笔待开票的测试订单标记一次。宿主分别记录 `accepted` 和 `passed`，独立只读任务确认 `0 → 1`。持久化授权的过期、篡改、并发消费和超时回查使用离线传输验收。
