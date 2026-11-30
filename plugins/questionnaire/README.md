# 问卷调查域插件（`questionnaire@2.0.0`，原生 `isolated` 读写域）

原生 `isolated` 协议域插件，整合问卷增删改查、复制、发布状态、题目查询/新增/编辑/必填/排序及答卷查询/统计/导出，共 **14 个操作**（只读 5 / 写入 9），全部彻底脱离 `questionnaire*-cli.cjs` 旧 CLI 壳与本地凭证访问：

- **零旧 CLI 与凭证隔离**：Worker 内无 `child_process`，不读取会话缓存或签名密钥。
- **最小权限受控服务代理**：
  - 5 个只读操作（`list`、`detail`、`questions.inspect`、`form.answers`、`form.stats`）仅获授 `xhy.identity/v1` + `xhy.admin.read/v1`（宿主自动省略 `xhy.admin.write/v1`）；
  - 9 个写入操作（`create`、`update`、`publish`、`copy`、`delete`、`field.required`、`field.sort`、`form.save`、`answers.export`）经 `xhy.admin.write/v1` 执行并携带唯一 `effectId` 记录持久化副作用回执，写后独立回查并提交框架 artifact。
- **只读硬拦截与显式提交**：使用 [profile.readonly.example.json](profile.readonly.example.json)（`allowEffects: ["externalRead"]`）硬拦截所有写操作；写入须显式 `--submit` 与 `--identity <身份.json>`。

## 快速发现（两级渐进）

```powershell
# 第 1 级：查看本域操作列表（支持 --effect read|write 与 --group）
node plugins/questionnaire/cli.cjs ops
# 第 2 级：按需展开单个操作的输入/输出 Schema 与生效限额
node plugins/questionnaire/cli.cjs op-schema --operation form.save
```

## 原生执行示例

```powershell
# 1. 安装模块到框架仓库
node plugins/questionnaire/cli.cjs install --framework framework --store <storeDir>

# 2. 只读查询（list / detail / questions.inspect / form.answers / form.stats）
node plugins/questionnaire/cli.cjs submit --framework framework --store <storeDir> --profile plugins/questionnaire/profile.readonly.example.json --identity <identity.json> --operation list --input <input.json> --run-dir <runDir>

# 3. 写入执行（create / update / publish / copy / delete / field.* / form.save / answers.export，必须显式 --submit）
node plugins/questionnaire/cli.cjs submit --framework framework --store <storeDir> --profile plugins/questionnaire/profile.example.json --identity <identity.json> --operation create --input <input.json> --run-dir <runDir> --submit

# 4. 查询状态与导出报告产物
node plugins/questionnaire/cli.cjs status --framework framework --run-dir <runDir>
node plugins/questionnaire/cli.cjs export --framework framework --run-dir <runDir> --out <out.json>
```

## 操作清单

| 操作 ID | 读写 | 执行边界 | 分组 | 并发 / 超时 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `list` | READ | `isolated` | `core` | 4 / 60s | 问卷列表只读（`GET /questionnaire/questionnaireList`） |
| `detail` | READ | `isolated` | `core` | 4 / 60s | 问卷详情只读（`GET /questionnaire/questionnaireDetail`） |
| `questions.inspect` | READ | `isolated` | `questions` | 4 / 60s | 问卷题目只读（`GET /form/pageWithAnswer`） |
| `form.answers` | READ | `isolated` | `form` | 4 / 240s | 问卷答卷列表只读（`POST /questionnaire/getUserListByQuestionnaireId`） |
| `form.stats` | READ | `isolated` | `form` | 4 / 240s | 问卷答卷统计只读（`GET /form/answerStat`） |
| `create` | WRITE | `isolated` | `core` | 1 / 120s | 问卷新增草稿（`POST /questionnaire/addQuestionnaire` + 回查） |
| `update` | WRITE | `isolated` | `core` | 1 / 120s | 问卷标题编辑（`POST /questionnaire/updateQuestionnaire` + 回查） |
| `publish` | WRITE | `isolated` | `core` | 1 / 120s | 问卷发布状态切换（`POST /questionnaire/publish` + 回查） |
| `copy` | WRITE | `isolated` | `core` | 1 / 120s | 问卷复制（`POST /questionnaire/copyQuestionnaire` + 回查） |
| `delete` | WRITE | `isolated` | `core` | 1 / 120s | 问卷删除（写前核对 + `POST /questionnaire/{id}/questionnaireDelete` + 回查消失） |
| `field.required` | WRITE | `isolated` | `field` | 1 / 120s | 问卷题目必填设置（`POST /form/isRequired` + 回查） |
| `field.sort` | WRITE | `isolated` | `field` | 1 / 120s | 问卷题目排序（`POST /form/move` + 回查） |
| `form.save` | WRITE | `isolated` | `form` | 1 / 240s | 问卷题目新增与编辑（`POST /form/save` + 选项/限额保留与回查） |
| `answers.export` | WRITE | `isolated` | `answers` | 1 / 120s | 问卷答卷异步导出请求（`POST /questionnaire/exportCommitRecordWithSearch`） |
