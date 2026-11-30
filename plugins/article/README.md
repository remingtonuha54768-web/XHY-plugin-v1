# 文章与栏目域插件（`article@2.0.0`，原生 `isolated`）

原生运行在 `@xhy/framework` 隔离协议上，共 **21 个操作**（只读 4 / 写入 17），零旧 CLI 依赖、Worker 侧零凭据。

- **平台服务依赖**：`xhy.identity/v1`、`xhy.admin.read/v1`、`xhy.admin.write/v1`、`xhy.admin.upload/v1`、可选 `xhy.admin.ledger/v1`（由宿主 `xhy-admin` Provider 提供，只读操作按最小权限自动剥离写、上传与账本服务）。
- **直传 COS 与跨任务去重账本**：`body.upload`、`draft.create`、`drafts.create`、`migrate` 直接经 `xhy.admin.upload/v1` 上传正文（`typeName=fullInput`）及本地/内联图片附件（`typeName=ueditor`）；`migrate` 默认使用宿主受控账本 `xhy.admin.ledger/v1`（按 `origin/shId/branchId/source` 隔离落盘至 `<store>/state/ledger/`）并在复用前校验线上 `publishStatus`。

## 快速发现（两级渐进）

```powershell
# 第 1 级：查看本域操作列表（支持 --effect read|write 与 --group）
node plugins/article/cli.cjs ops
# 第 2 级：按需展开单个操作的输入/输出 Schema 与生效限额
node plugins/article/cli.cjs op-schema --operation body.upload
```

## 调用与安全约定

```powershell
# 只读查询（只读 Profile 在框架层硬拦截所有 17 项写操作）
node plugins/article/cli.cjs submit --framework framework --store outputs/store --profile plugins/article/profile.readonly.example.json --operation list --input input.json --run-dir outputs/run-article-list

# 写操作必须显式附加 --submit（也可在 xhy-admin provider 中配置 allowedUploadDirs 限定本地上传源目录）
node plugins/article/cli.cjs submit --framework framework --store outputs/store --profile plugins/article/profile.example.json --operation migrate --input input.json --run-dir outputs/run-article-migrate --submit
```

## 操作清单

| 操作 ID | 读写 | 分组 | 并发 / 超时 | 说明 |
| --- | --- | --- | --- | --- |
| `body.edit` | WRITE | `body` | 1 / 180s | 文章正文替换（article.body.edit） |
| `body.upload` | WRITE | `body` | 1 / 300s | 文章正文直传 COS 并替换（article.body.upload） |
| `categories` | READ | `categories` | 4 / 120s | 文章栏目树只读查询（article.categories） |
| `category.create` | WRITE | `category` | 1 / 120s | 文章栏目新增（article.category.create） |
| `category.online` | WRITE | `category` | 1 / 120s | 文章栏目上线/下线（article.category.online） |
| `category.remove` | WRITE | `category` | 1 / 120s | 文章栏目删除（article.category.remove） |
| `category.settings` | WRITE | `category` | 1 / 120s | 文章栏目设置（article.category.settings） |
| `category.sort` | WRITE | `category` | 1 / 120s | 文章栏目排序（article.category.sort） |
| `category.update` | WRITE | `category` | 1 / 120s | 文章栏目编辑（article.category.update） |
| `copy` | WRITE | `core` | 1 / 120s | 文章复制（article.copy） |
| `delete` | WRITE | `core` | 1 / 180s | 文章批量删除（article.delete） |
| `detail` | READ | `core` | 4 / 120s | 文章详情只读查询（article.detail） |
| `draft.create` | WRITE | `draft` | 1 / 300s | 文章草稿创建（article.draft.create） |
| `drafts.create` | WRITE | `drafts` | 1 / 300s | 文章多篇草稿创建（article.drafts.create） |
| `edit` | WRITE | `core` | 1 / 180s | 文章标题/摘要/栏目/发布时间编辑（article.edit） |
| `list` | READ | `core` | 4 / 120s | 文章列表只读查询（article.list） |
| `news.export` | READ | `news` | 4 / 300s | 新闻文章摘要导出只读（article.news.export） |
| `publish` | WRITE | `core` | 1 / 180s | 文章上线/下线（article.publish） |
| `schedules.cancel` | WRITE | `schedules` | 1 / 300s | 文章批量取消定时发布（article.schedules.cancel） |
| `schedules.create` | WRITE | `schedules` | 1 / 300s | 文章批量定时发布（article.schedules.create） |
| `migrate` | WRITE | `migrate` | 1 / 300s | 文章迁移（article.migrate） |
