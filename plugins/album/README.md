# 相册视频域插件（`album@2.0.0`，原生 `isolated` 读写域）

首个 **原生读写混合域** 协议插件（2 只读 / 3 写入），全部 5 个操作均运行在 `executor: "isolated"` 隔离工作进程中，**彻底脱离 `album-cli.cjs` / `xhy.cjs` 旧 CLI 壳与本地凭证访问**：

- **零旧 CLI 依赖**：Worker 内无 `child_process`，不读取会话缓存或签名密钥。
- **最小权限受控服务代理**：通过 `@xhy/framework` `ServiceBroker` 的 `xhy-admin` 提供者调用受控接口：
  - 只读操作（`list`、`detail`）仅获授 `xhy.identity/v1` + `xhy.admin.read/v1`（宿主不授予 `xhy.admin.write/v1`）；
  - 写入操作（`create`、`publish`、`unpublish`）获授 `xhy.identity/v1` + `xhy.admin.read/v1` + `xhy.admin.write/v1`，每次写入必须携带唯一 `effectId`，由宿主记录 `effect.prepared` / `effect.authorized` / `effect.receipt` / `effect.closed` 持久化副作用日志，禁止静默重放，并执行独立写后回查。
- **只读硬拦截与显式提交**：使用 [profile.readonly.example.json](profile.readonly.example.json)（`allowEffects: ["externalRead"]`）可在框架层硬拦截所有写操作；写入提交仍须显式 `--submit` 与 `--identity <身份.json>`。

## 快速发现（两级渐进）

```powershell
# 第 1 级：查看本域操作列表（支持 --effect read|write 与 --group）
node plugins/album/cli.cjs ops
# 第 2 级：按需展开单个操作的输入/输出 Schema 与生效限额
node plugins/album/cli.cjs op-schema --operation publish
```

## 原生执行示例

```powershell
# 1. 安装模块到框架仓库
node plugins/album/cli.cjs install --framework framework --store <storeDir>

# 2. 只读查询（list / detail）
node plugins/album/cli.cjs submit --framework framework --store <storeDir> --profile plugins/album/profile.readonly.example.json --identity <identity.json> --operation list --input <input.json> --run-dir <runDir>

# 3. 写入执行（create / publish / unpublish，必须显式 --submit 且 Profile 允许 externalWrite）
node plugins/album/cli.cjs submit --framework framework --store <storeDir> --profile plugins/album/profile.example.json --identity <identity.json> --operation publish --input <input.json> --run-dir <runDir> --submit

# 4. 查询状态与导出报告产物
node plugins/album/cli.cjs status --framework framework --run-dir <runDir>
node plugins/album/cli.cjs export --framework framework --run-dir <runDir> --out <out.json>
```

## 操作清单

| 操作 ID | 读写 | 执行边界 | 分组 | 并发 / 超时 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `detail` | READ | `isolated` | `core` | 4 / 120s | 相册详情只读模块（`GET /album/{id}/detail`） |
| `list` | READ | `isolated` | `core` | 4 / 120s | 相册列表只读模块（`GET /album/list`） |
| `publish` | WRITE | `isolated` | `core` | 1 / 180s | 相册上线（`POST /album/publish` + 写后回查） |
| `unpublish` | WRITE | `isolated` | `core` | 1 / 180s | 相册下线（`POST /album/publish` + 写后回查） |
| `create` | WRITE | `isolated` | `core` | 1 / 180s | 相册创建（标题查重 + `/album_photo/add` + `/album/addV2` + 回查） |
