# 证书与模板域插件（`cert@2.0.0`，原生 `isolated`）

原生运行在 `@xhy/framework` 隔离协议上，共 **24 个操作**（只读 6 / 写入 18），零旧 CLI 依赖、Worker 侧零凭据。

- **平台服务依赖**：`xhy.identity/v1`、`xhy.admin.read/v1`、`xhy.admin.write/v1`（由宿主 `xhy-admin` Provider 提供，6 项只读操作按最小权限自动剔除写服务）。

## 快速发现（两级渐进）

```powershell
# 第 1 级：查看本域操作列表（支持 --effect read|write 与 --group）
node plugins/cert/cli.cjs ops
# 第 2 级：按需展开单个操作的输入/输出 Schema 与生效限额
node plugins/cert/cli.cjs op-schema --operation records.detail
```

## 调用与安全约定

```powershell
# 只读查询 / 图片预检（images.preview 仅只读核验，不写入；只读 Profile 在框架层硬拦截写操作）
node plugins/cert/cli.cjs submit --framework framework --store outputs/store --profile plugins/cert/profile.readonly.example.json --operation images.preview --input input.json --run-dir outputs/run-cert-preview

# 写操作必须显式附加 --submit（如 records.remove、images.update）
node plugins/cert/cli.cjs submit --framework framework --store outputs/store --profile plugins/cert/profile.example.json --operation records.remove --input input.json --run-dir outputs/run-cert-remove --submit
```

## 操作清单

| 操作 ID | 读写 | 分组 | 并发 / 超时 | 说明 |
| --- | --- | --- | --- | --- |
| `records.detail` | READ | `records` | 4 / 120s | 持证记录详情只读查询（cert.records.detail） |
| `records.image.clear` | WRITE | `records` | 1 / 120s | 持证记录证书图片清除（cert.records.image.clear） |
| `images.preview` | READ | `images` | 4 / 180s | 证书图片更新预检（cert.images.preview） |
| `images.update` | WRITE | `images` | 1 / 300s | 证书图片更新与全量审计（cert.images.update） |
| `records.field.update` | WRITE | `records` | 1 / 120s | 持证记录单字段更新（cert.records.field.update） |
| `records.status.update` | WRITE | `records` | 1 / 120s | 持证记录颁发状态更新（cert.records.status.update） |
| `records.list` | READ | `records` | 4 / 120s | 持证记录列表只读查询（cert.records.list） |
| `records.batch.delete` | WRITE | `records` | 1 / 120s | 持证记录批量删除（cert.records.batch.delete） |
| `records.batch.online` | WRITE | `records` | 1 / 120s | 持证记录批量上线/下线（cert.records.batch.online） |
| `records.remove` | WRITE | `records` | 1 / 120s | 持证记录单条删除（cert.records.remove） |
| `template.create` | WRITE | `template` | 1 / 120s | 证书模板创建（cert.template.create） |
| `template.default` | WRITE | `template` | 1 / 120s | 个人会员默认证书模板设置（cert.template.default） |
| `templates.detail` | READ | `templates` | 4 / 120s | 证书模板详情只读查询（cert.templates.detail） |
| `template.field.remove` | WRITE | `template` | 1 / 120s | 证书模板字段删除（cert.template.field.remove） |
| `template.field.required` | WRITE | `template` | 1 / 120s | 证书模板字段必填设置（cert.template.field.required） |
| `template.field.save` | WRITE | `template` | 1 / 120s | 证书模板字段新增（cert.template.field.save） |
| `template.field.update` | WRITE | `template` | 1 / 120s | 证书模板字段编辑（cert.template.field.update） |
| `template.fields.inspect` | READ | `template` | 4 / 60s | 证书模板字段配置只读查询（cert.template.fields.inspect） |
| `template.page.add` | WRITE | `template` | 1 / 120s | 证书模板页面新增（cert.template.page.add） |
| `template.page.remove` | WRITE | `template` | 1 / 120s | 证书模板页面删除（cert.template.page.remove） |
| `template.page.update` | WRITE | `template` | 1 / 120s | 证书模板页面改名（cert.template.page.update） |
| `template.remove` | WRITE | `template` | 1 / 120s | 证书模板删除（cert.template.remove） |
| `template.update` | WRITE | `template` | 1 / 120s | 证书模板编辑（cert.template.update） |
| `templates.list` | READ | `templates` | 4 / 120s | 证书模板列表只读查询（cert.templates.list） |
