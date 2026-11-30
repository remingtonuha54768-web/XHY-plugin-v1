# 活动管理域插件（`activity@2.0.0`，原生 `isolated`）

原生运行在 `@xhy/framework` 隔离协议上，共 **54 个操作**（只读 29 / 写入 25），零旧 CLI 依赖、Worker 侧零凭据。

- **平台服务依赖**：`xhy.identity/v1`、`xhy.admin.read/v1`、`xhy.admin.write/v1`（由宿主 `xhy-admin` Provider 提供，29 项只读操作按最小权限自动剔除写服务）。

## 快速发现（两级渐进）

```powershell
# 第 1 级：查看本域操作列表（支持 --effect read|write 与 --group）
node plugins/activity/cli.cjs ops
# 第 2 级：按需展开单个操作的输入/输出 Schema 与生效限额
node plugins/activity/cli.cjs op-schema --operation checkin.update
```

## 调用与安全约定

```powershell
# 只读查询（使用只读 Profile 在框架 prepare 阶段硬拦截所有写操作）
node plugins/activity/cli.cjs submit --framework framework --store outputs/store --profile plugins/activity/profile.readonly.example.json --operation list --input input.json --run-dir outputs/run-activity-list

# 写操作必须显式附加 --submit（直接调用 framework task submit 时同样受 Profile allowEffects/allowOperations/denyOperations 约束）
node plugins/activity/cli.cjs submit --framework framework --store outputs/store --profile plugins/activity/profile.example.json --operation checkin.update --input input.json --run-dir outputs/run-activity-checkin --submit
```

## 操作清单

| 操作 ID | 读写 | 分组 | 并发 / 超时 | 说明 |
| --- | --- | --- | --- | --- |
| `checkin.update` | WRITE | `checkin` | 1 / 240s | 活动签到模块 |
| `checkin.batch-checkin` | WRITE | `checkin` | 1 / 240s | 活动签到模块 |
| `create` | WRITE | `core` | 1 / 120s | 活动创建模块（activity.create） |
| `detail` | READ | `core` | 4 / 60s | 活动详情只读模块（activity.detail.inspect） |
| `list` | READ | `core` | 4 / 60s | 活动列表只读模块（activity.list） |
| `participants.list` | READ | `participants` | 4 / 60s | 活动参会者列表只读模块（activity.participants.list） |
| `payment.order` | READ | `payment` | 4 / 240s | 活动报名订单、收费统计和收费项目 |
| `payment.fees` | READ | `payment` | 4 / 240s | 活动报名订单、收费统计和收费项目 |
| `payment.fee-items` | READ | `payment` | 4 / 240s | 活动报名订单、收费统计和收费项目 |
| `print.inspect` | READ | `print` | 4 / 240s | 活动打印配置 |
| `print.card-inspect` | READ | `print` | 4 / 240s | 活动打印配置 |
| `print.update` | WRITE | `print` | 1 / 240s | 活动打印配置 |
| `print.card-update` | WRITE | `print` | 1 / 240s | 活动打印配置 |
| `registrations.agendas.update` | WRITE | `registrations` | 1 / 240s | 活动报名环节分配 |
| `registration.answers.inspect` | READ | `registration` | 4 / 240s | 活动报名答案 |
| `registration.answers.expert-inspect` | READ | `registration` | 4 / 240s | 活动报名答案 |
| `registration.answers.update-text` | WRITE | `registration` | 1 / 240s | 活动报名答案 |
| `registration.config` | READ | `registration` | 4 / 240s | 活动报名辅助查询 |
| `registration.agendas` | READ | `registration` | 4 / 240s | 活动报名辅助查询 |
| `registration.records` | READ | `registration` | 4 / 240s | 活动报名辅助查询 |
| `registration.logs` | READ | `registration` | 4 / 240s | 活动报名辅助查询 |
| `registration.experts` | READ | `registration` | 4 / 240s | 活动报名辅助查询 |
| `registration.pass-card` | READ | `registration` | 4 / 240s | 活动报名辅助查询 |
| `registration.pass-card-update` | WRITE | `registration` | 1 / 240s | 活动报名辅助查询 |
| `registration.print-fields` | READ | `registration` | 4 / 240s | 活动报名辅助查询 |
| `registration.print-info` | READ | `registration` | 4 / 240s | 活动报名辅助查询 |
| `registration.resources` | READ | `registration` | 4 / 240s | 活动报名辅助查询 |
| `registration.resource-allocation` | READ | `registration` | 4 / 240s | 活动报名辅助查询 |
| `registration.resource-detail` | READ | `registration` | 4 / 240s | 活动报名辅助查询 |
| `registration.resource-tables` | READ | `registration` | 4 / 240s | 活动报名辅助查询 |
| `registration.table-users` | READ | `registration` | 4 / 240s | 活动报名辅助查询 |
| `registration.resource-customers` | READ | `registration` | 4 / 240s | 活动报名辅助查询 |
| `registration.table-capacity-update` | WRITE | `registration` | 1 / 240s | 活动报名辅助查询 |
| `registration.table-name-update` | WRITE | `registration` | 1 / 240s | 活动报名辅助查询 |
| `registration.unallocated-seat-update` | WRITE | `registration` | 1 / 240s | 活动报名辅助查询 |
| `registration.resource-display-update` | WRITE | `registration` | 1 / 240s | 活动报名辅助查询 |
| `registration.resource-group-visibility-update` | WRITE | `registration` | 1 / 240s | 活动报名辅助查询 |
| `registration.resource-name-update` | WRITE | `registration` | 1 / 240s | 活动报名辅助查询 |
| `registration.resource-associations-update` | WRITE | `registration` | 1 / 240s | 活动报名辅助查询 |
| `registration.resource-location-update` | WRITE | `registration` | 1 / 240s | 活动报名辅助查询 |
| `registration.table-order-update` | WRITE | `registration` | 1 / 240s | 活动报名辅助查询 |
| `registration.note.update` | WRITE | `registration` | 1 / 240s | 活动报名管理员备注 |
| `registration.note.batch-update` | WRITE | `registration` | 1 / 240s | 活动报名管理员备注 |
| `registrations.reminder.update` | WRITE | `registrations` | 1 / 240s | 活动报名温馨提示 |
| `registration.review.list` | READ | `registration` | 4 / 240s | 活动报名审核查询 |
| `registration.review.detail` | READ | `registration` | 4 / 240s | 活动报名审核查询 |
| `registration.review.audit-preview` | READ | `registration` | 4 / 240s | 活动报名审核查询 |
| `registration.tags.list` | READ | `registration` | 4 / 240s | 活动报名标签 |
| `registration.tags.add` | WRITE | `registration` | 1 / 240s | 活动报名标签 |
| `registration.tags.remove` | WRITE | `registration` | 1 / 240s | 活动报名标签 |
| `registrations.export` | WRITE | `registrations` | 1 / 120s | 活动报名名单导出模块（activity.registrations.export） |
| `remove` | WRITE | `core` | 1 / 120s | 活动删除模块（activity.remove） |
| `stats` | READ | `core` | 4 / 60s | 活动签到统计只读模块（activity.stats.inspect） |
| `update` | WRITE | `core` | 1 / 120s | 活动编辑模块（activity.update） |
