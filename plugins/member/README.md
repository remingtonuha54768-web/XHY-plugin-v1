# 会员与任职域插件（`member@2.0.0`）

纯原生 `isolated` 域插件，彻底脱离旧版根 CLI 与 Python 外部脚本依赖，涵盖会员管理、批量操作、会费/导入导出、字段/标签/跟进/区域、任职、入会申请审核、超管字段池与专家申请表全链路，共 **40 个操作**（只读 16 / 写入 24；普通协会身份 37 / 超管身份 3）。

## 服务依赖与最小权限隔离

本域插件声明了 `xhy-admin` 与 `xhy-super` 两类可选宿主受控服务接口（Worker 内零凭据、零外部 npm 依赖、零 `child_process`）：

- **普通协会操作（37 项）**：经 `xhy.identity/v1`、`xhy.admin.read/v1`、`xhy.admin.write/v1`、`xhy.admin.upload/v1` 执行，**永不获授 `xhy.super.*`**；其中 15 项只读操作自动剔除写/上传服务。
- **超管字段池操作（3 项：`pool.read`、`pool.create`、`pool.delete`）**：经 `xhy.super.read/v1`、`xhy.super.write/v1`（`apiGroup: "admin"`，白名单锁定 4 个字段池接口并强制校验目标 `shId`）执行，**永不获授 `xhy.admin.*`**；`pool.read` 自动剔除写服务。
- **按需单提供者部署**：Profile 可同时绑定 `xhy-admin` 与 `xhy-super`（参见 [profile.example.json](profile.example.json) / [profile.readonly.example.json](profile.readonly.example.json)），也可按业务场景仅绑定其中一个提供者（调用另一身份操作时 fail-closed 拒绝）。
- **身份边界保护**：`expert.apply` 仅使用普通协会身份，不跨越提权至超管；如计划包含 `poolFill` 缺口，将明确报错并指引先通过 `pool.create`（超管身份）补齐字段池。DOCX 申请表模板占位符回填由内置纯 JS 零依赖 ZIP/OOXML 模块完成，无需 Python。

## 快速发现（两级渐进）

```powershell
# 第 1 级：查看本域操作列表（支持 --effect read|write 与 --group）
node plugins/member/cli.cjs ops
# 第 2 级：按需展开单个操作的输入/输出 Schema 与生效限额
node plugins/member/cli.cjs op-schema --operation applications.list
```

## 调用与安全约定

```powershell
# 只读查询 / 专家表单预检（只读 Profile 在框架层硬拦截所有 24 项写操作）
node plugins/member/cli.cjs submit --framework framework --store outputs/store --profile plugins/member/profile.readonly.example.json --operation expert.check --input input.json --run-dir outputs/run-member-check

# 写操作必须显式附加 --submit（如 create、import、pool.create、expert.apply；上传类操作可在 provider 中配置 allowedUploadDirs）
node plugins/member/cli.cjs submit --framework framework --store outputs/store --profile plugins/member/profile.example.json --operation create --input input.json --run-dir outputs/run-member-create --submit
```

## 操作清单

| 操作 ID | 读写 | 身份 | 分组 | 并发 / 超时 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `applications.list` | READ | association | `applications` | 4 / 200s | 入会申请查询与单节点审核（列表） |
| `applications.detail` | READ | association | `applications` | 4 / 200s | 入会申请查询与单节点审核（详情） |
| `applications.audit` | WRITE | association | `applications` | 1 / 200s | 入会申请查询与单节点审核（单节点审核） |
| `batch.allocate-admin` | WRITE | association | `batch` | 1 / 120s | 批量分配会员管理员 |
| `batch.depart` | WRITE | association | `batch` | 1 / 120s | 批量会员退会 |
| `batch.expire` | WRITE | association | `batch` | 1 / 120s | 批量会员会籍到期时间 |
| `batch.member-no` | WRITE | association | `batch` | 1 / 120s | 批量生成会员编号 |
| `batch.payed-to` | WRITE | association | `batch` | 1 / 120s | 批量会员已缴费至 |
| `create` | WRITE | association | `core` | 1 / 180s | 会员新增（支持动态查表单与等级） |
| `depart` | WRITE | association | `depart` | 1 / 180s | 单个会员退会 |
| `export` | WRITE | association | `export` | 1 / 180s | 会员导出任务 |
| `fees.import` | WRITE | association | `fees` | 1 / 300s | 会员缴费记录 Excel 导入（受控 multipart 上传） |
| `fees.inspect` | READ | association | `fees` | 4 / 120s | 会员缴费记录只读查询 |
| `fields.list` | READ | association | `fields` | 4 / 120s | 会员字段元数据只读查询 |
| `fields.update` | WRITE | association | `fields` | 1 / 180s | 会员动态字段更新与回查 |
| `follows.create` | WRITE | association | `follows` | 1 / 120s | 会员跟进新建 |
| `follows.delete` | WRITE | association | `follows` | 1 / 120s | 会员跟进删除 |
| `follows.types.list` | READ | association | `follows` | 4 / 60s | 会员跟进类型列表 |
| `follows.update` | WRITE | association | `follows` | 1 / 120s | 会员跟进更新 |
| `follows.list` | READ | association | `follows` | 4 / 60s | 会员跟进记录列表 |
| `import` | WRITE | association | `import` | 1 / 300s | 会员 Excel 导入（受控 multipart 上传） |
| `inspect` | READ | association | `core` | 4 / 120s | 会员详情只读查询 |
| `list` | READ | association | `core` | 4 / 120s | 会员列表只读查询 |
| `offers.batch.depart` | WRITE | association | `offers` | 1 / 120s | 批量任职离任 |
| `offers.delete` | WRITE | association | `offers` | 1 / 120s | 删除会员任职 |
| `offers.depart` | WRITE | association | `offers` | 1 / 120s | 单个会员任职离任 |
| `offers.detail` | READ | association | `offers` | 4 / 120s | 会员任职详情只读查询 |
| `offers.quick.create` | WRITE | association | `offers` | 1 / 120s | 快速添加会员任职 |
| `offers.transfer` | WRITE | association | `offers` | 1 / 120s | 任职机构/职务修改 |
| `offers.list` | READ | association | `offers` | 4 / 120s | 会员任职列表只读查询 |
| `regions.list` | READ | association | `regions` | 4 / 60s | 会员区域树查询 |
| `tags.list` | READ | association | `tags` | 4 / 120s | 会员标签组查询 |
| `tags.update` | WRITE | association | `tags` | 1 / 120s | 会员标签更新 |
| `pool.read` | READ | super | `field-pool` | 4 / 60s | 超管字段池只读查询（userPool/memberPool/companyPool） |
| `pool.create` | WRITE | super | `field-pool` | 1 / 90s | 超管字段池新增字段 |
| `pool.delete` | WRITE | super | `field-pool` | 1 / 90s | 超管字段池删除字段 |
| `expert.inspect` | READ | association | `expert-form` | 4 / 120s | 专家字段与申请表模板只读盘点 |
| `expert.check` | READ | association | `expert-form` | 4 / 120s | 专家表单计划只读预检 |
| `expert.apply` | WRITE | association | `expert-form` | 1 / 300s | 专家表单计划执行与 DOCX 模板纯 JS 回填上传 |
| `expert.verify` | READ | association | `expert-form` | 4 / 120s | 专家表单落地只读核验 |
