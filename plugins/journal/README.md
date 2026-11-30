# 电子会刊域插件（`journal@2.0.0`，原生 `isolated` 读写 + COS 受控上传域）

首个集成 **受控文件/COS 上传（`xhy.admin.upload/v1`）** 的原生 `isolated` 业务域插件（2 只读 / 3 写入），全部 5 个操作均彻底脱离 `journal*-cli.cjs` 旧 CLI 壳与本地凭证访问：

- **零旧 CLI 与云凭证隔离**：Worker 内不访问会话缓存、不接触 `cos-nodejs-sdk-v5` 或 COS 临时密钥（`tmpSecretId`/`tmpSecretKey`/`sessionToken` 严格隔离在宿主 `ServiceBroker` 内）。
- **最小权限受控服务代理**：
  - 只读操作（`list`、`categories`）仅获授 `xhy.identity/v1` + `xhy.admin.read/v1`（宿主自动省略 `xhy.admin.write/v1` 与 `xhy.admin.upload/v1`）；
  - 写入操作（`publish`、`edit`、`delete`）获授读写及受控上传服务，每次上传与写入均携带唯一 `effectId` 记录持久化副作用回执（含 ETag/MD5 校验与网络异常保留 `unknown`），并在写后独立回查 `/periodical/getList`。
- **只读硬拦截与显式提交**：[profile.readonly.example.json](profile.readonly.example.json)（`allowEffects: ["externalRead"]`）硬拦截所有写操作；写入须显式 `--submit` 与 `--identity <身份.json>`。

## 快速发现（两级渐进）

```powershell
# 第 1 级：查看本域操作列表（支持 --effect read|write 与 --group）
node plugins/journal/cli.cjs ops
# 第 2 级：按需展开单个操作的输入/输出 Schema 与生效限额
node plugins/journal/cli.cjs op-schema --operation publish
```

## 原生执行示例

```powershell
# 1. 安装模块到框架仓库
node plugins/journal/cli.cjs install --framework framework --store <storeDir>

# 2. 只读查询（list / categories）
node plugins/journal/cli.cjs submit --framework framework --store <storeDir> --profile plugins/journal/profile.readonly.example.json --identity <identity.json> --operation list --input <input.json> --run-dir <runDir>

# 3. 写入执行（publish / edit / delete，必须显式 --submit）
node plugins/journal/cli.cjs submit --framework framework --store <storeDir> --profile plugins/journal/profile.example.json --identity <identity.json> --operation publish --input <input.json> --run-dir <runDir> --submit

# 4. 查询状态与导出报告产物
node plugins/journal/cli.cjs status --framework framework --run-dir <runDir>
node plugins/journal/cli.cjs export --framework framework --run-dir <runDir> --out <out.json>
```

## 操作清单

| 操作 ID | 读写 | 执行边界 | 分组 | 并发 / 超时 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `categories` | READ | `isolated` | `categories` | 4 / 120s | 电子会刊分类只读（`GET /classification/getList`） |
| `list` | READ | `isolated` | `core` | 4 / 120s | 电子会刊列表只读（`GET /periodical/getList`） |
| `publish` | WRITE | `isolated` | `core` | 1 / 300s | 电子会刊新增（去重 + 封面渲染 + `xhy.admin.upload/v1` COS 上传 + `addPeriodical` + 回查） |
| `edit` | WRITE | `isolated` | `core` | 1 / 120s | 电子会刊编辑（`POST /periodical/updatePeriodical` + 回查） |
| `delete` | WRITE | `isolated` | `core` | 1 / 120s | 电子会刊删除（写前核对 + `POST /periodical/deletePeriodical` + 回查消失） |
