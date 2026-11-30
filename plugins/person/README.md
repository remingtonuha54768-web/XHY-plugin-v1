# 个人档案域插件（`person@2.0.0`，原生 `isolated` 读写 + COS 寸照上传域）

原生 `isolated` 协议域插件，整合个人列表、详情、个人字段及免冠寸照批次预检/上传/回查，共 **6 个操作**（只读 5 / 写入 1），全部彻底脱离 `person-cli.cjs` / `person-fields-cli.cjs` 旧 CLI 壳与本地凭证访问：

- **零旧 CLI 与云凭证隔离**：Worker 内无 `child_process`，不读取会话缓存或 COS 临时凭证。
- **最小权限受控服务代理**：
  - 5 个只读操作（`list`、`detail`、`fields.list`、`photos.preview`、`photos.verify`）仅获授 `xhy.identity/v1` + `xhy.admin.read/v1`（宿主自动省略 `xhy.admin.write/v1` 与 `xhy.admin.upload/v1`）；
  - 写入操作（`photos.upload`）通过 `xhy.admin.upload/v1`（`kind: "cos"`、`typeName: "form"`、`registerCosInfo: true`）完成 COS 上传与登记，再经 `xhy.admin.write/v1` 调用 `/form/updateSingleFieldAns` 并独立回查个人详情与字段答案，每次上传与保存均记录持久化副作用回执。
- **只读硬拦截与显式提交**：使用 [profile.readonly.example.json](profile.readonly.example.json)（`allowEffects: ["externalRead"]`）硬拦截 `photos.upload`；写入提交须显式 `--submit` 与 `--identity <身份.json>`。

## 快速发现（两级渐进）

```powershell
# 第 1 级：查看本域操作列表（支持 --effect read|write 与 --group）
node plugins/person/cli.cjs ops
# 第 2 级：按需展开单个操作的输入/输出 Schema 与生效限额
node plugins/person/cli.cjs op-schema --operation photos.preview
```

## 原生执行示例

```powershell
# 1. 安装模块到框架仓库
node plugins/person/cli.cjs install --framework framework --store <storeDir>

# 2. 只读查询（list / detail / fields.list / photos.preview / photos.verify）
node plugins/person/cli.cjs submit --framework framework --store <storeDir> --profile plugins/person/profile.readonly.example.json --identity <identity.json> --operation list --input <input.json> --run-dir <runDir>

# 3. 免冠寸照上传（必须显式 --submit 且 Profile 允许 externalWrite）
node plugins/person/cli.cjs submit --framework framework --store <storeDir> --profile plugins/person/profile.example.json --identity <identity.json> --operation photos.upload --input <input.json> --run-dir <runDir> --submit

# 4. 查询状态与导出报告产物
node plugins/person/cli.cjs status --framework framework --run-dir <runDir>
node plugins/person/cli.cjs export --framework framework --run-dir <runDir> --out <out.json>
```

## 操作清单

| 操作 ID | 读写 | 执行边界 | 分组 | 并发 / 超时 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `detail` | READ | `isolated` | `core` | 4 / 120s | 个人详情只读（`GET /user/manage/getUserInfo`） |
| `fields.list` | READ | `isolated` | `fields` | 4 / 120s | 个人表单字段只读（`GET /user/manage/userFields`） |
| `list` | READ | `isolated` | `core` | 4 / 120s | 个人列表只读（`POST /user/manage/getPersonList`） |
| `photos.preview` | READ | `isolated` | `photos` | 2 / 180s | 个人免冠寸照批量预检（纯只读匹配与格式/字段核对） |
| `photos.upload` | WRITE | `isolated` | `photos` | 1 / 300s | 个人免冠寸照批量上传与登记（COS 上传 + `/form/updateSingleFieldAns` + 回查） |
| `photos.verify` | READ | `isolated` | `photos` | 2 / 180s | 个人免冠寸照上传结果只读回查 |
