# 已核验只读试点

`verified-read.query` 使用普通协会会话，从三条已有生产只读证据的契约中选择接口。DSH 工具为 `xhy_verified_read`，三条试点查询均已在协会 225 使用实际插件调用验证。

| 契约 ID | 查询内容 | `args.params` 必填项 |
| --- | --- | --- |
| `admin.cert.template.defaults.inspect.v1` | 默认证书模板完整配置 | 无，传入 `{}` |
| `admin.member.tags.batch.v1` | 已知会员记录的标签 | `subjectType: 1`，逗号分隔的字符串 `subjectIds` |
| `admin.site.slides.list.v1` | 协会共享的官网轮播列表 | `page`、`limit`（1–100）、`slideType: 1` |

通过 `xhy_api_search` 查对应条目的 `verifiedReadPilot`，或打开 `xhy_op_schema` 的 `verified-read.query`。CLI 可查看相同契约。

```powershell
node xhy.cjs op-schema verified-read query
```

提交时填入已核对的 `target.shId`、`target.branchId` 和 `identity.adminId`。总会身份的 `branchId` 可省略。将查询契约的 `contractId`、`method`、`path` 和参数放入 `args`。首批接口的 `method` 均为 `get`，路径以 `/` 起始，省略 `/admin` 前缀。协会和分支由冻结身份注入，请求参数若重复提供这些标识须与所选身份一致。

调用直接发起只读请求，使用 `xhy_task_status` 查询返回的任务 ID。可选的 `allowedErrnos` 仅用于已知业务状态，响应中保留原 `errno`，仅 `errno: 0` 对应 `ok: true`。登录过期和控制台版本错误由宿主继续拒绝。返回数据在 8 KiB 以内直接显示，较大的结果由任务产物保存，并返回产物 ID、字节数与 SHA-256。

官网轮播接口在协会 225 接收 `limit: 2` 后返回了 11 条。调用方应按实际响应核对条数。

试点入口支持确切的已登记接口方法和路径。试点清单、接口契约和历史证据经 `npm run catalog:check` 核对，模块仅授予协会身份和后台只读服务。CLI 提交使用 [只读 Profile 示例](profile.example.json) 并传入匹配的 `--identity` 文件。
