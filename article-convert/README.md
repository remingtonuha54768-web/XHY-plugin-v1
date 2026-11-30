# 文章输入转换模块（Python 离线插件）

模块 `article.wechat-input@1.0.1` 提供 `article.input-export/v1`，使用系统 64 位 Python 3.10–3.x 及 `-I -S -B`，业务代码使用标准库。本模块存在两个入口，框架版本定位不同：
- **统一域入口（推荐，当前基线）**：`node xhy.cjs domain article-convert <ops|op-schema|install|submit|status|export|help>`，经 `packages/core/domain-cli.cjs` 运行在当前 **`@xhy/framework@0.12.0`**。
- **独立历史试迁移入口（冻结兼容）**：`node article-convert-cli.cjs ...` / `node xhy.cjs article-convert ...`（调用 `article-convert/cli.cjs`），为保持 I20 历史证据可复现，显式要求并校验 **`@xhy/framework@0.10.0`**。

## 输入与结果

来源是原 `wechat-article/scripts/export_article_input.py` 接受的文章数组。转换函数按原文件逐字节预打包为 module/conversion.py，来源摘要在 module/source.json；执行时不导入仓库里的原脚本。输出为原布局的 articles.json 和 html/<来源摘要>.html，沿用正文、日期、来源去重、长 ID、发布意向及部分抓取标记。

每次最多 15 篇、准备后的 JSON 请求最多 512 KiB、单个正文最多 200,000 个字符。最多提交 16 个产物，单个不超过 1 MiB。大输入请拆批。shId/categoryIds/branchId/adminId 必须是字符串；它们仅是输出元数据，模块身份要求是 none。publication=published 不会发布文章；封面和正文链接不会下载。

```powershell
node article-convert-cli.cjs prepare --input 文章数组.json --sh-id 目标协会ID --category-id 已核对栏目ID --out-dir outputs/新转换请求
node article-convert-cli.cjs install --framework framework --store outputs/转换模块仓库 --python C:/明确路径/python.exe
node article-convert-cli.cjs submit --framework framework --store outputs/转换模块仓库 --request outputs/新转换请求 --run-dir outputs/新转换任务 --submission-id 唯一提交标识
node article-convert-cli.cjs status --framework framework --run-dir outputs/新转换任务
node article-convert-cli.cjs export --framework framework --run-dir outputs/新转换任务 --out-dir outputs/新文章输入
```

prepare 是本地输入冻结，不启动 worker。相邻的 <输入名>.errors.json 非空时，需要核对并显式 --accept-partial；模块再次检查 partial/acceptPartial，防止绕过准备步骤。日期、重复来源等业务错误会使任务失败；通用 Python 引导将未分类业务异常报告为 workerCrashed，不冒充已完成转换。

install 仅初始化不存在的仓库并安装精确版本；已有仓库不重置。submit 使用框架的 submissionId 去重与原任务绑定。status/reconcile/cancel 查询、核验或取消原任务，reconcile 不重新执行。任务已接受后更改来源文件不会改变冻结输入；请求清单摘要变化会拒绝新提交。

export 必须同时满足 completed、cleanupStatus=verified 和无未决效果，逐个核对产物摘要、引用及文章与 HTML 的对应关系，然后占用全新输出目录，最后发布已完整落盘的 articles.json。导出目录须位于支持硬链接的本地 NTFS 卷；发布操作不替换并发出现的同名文件。失败/取消/产物损坏不能导出。导出中断可能留下临时文件和部分 HTML；保留检查，重新导出使用新目录。已存在的目录一律不覆盖。

## 独立交付与验证

试迁移发布包由 article-convert-cli.cjs 和整个 article-convert/ 目录组成，另行指定独立框架安装路径。业务包 module/ 可直接交给原 framework module install。没有 npm 安装脚本、site-packages、会话文件或网络依赖。

```powershell
python -I -S -B article-convert/module/selftest.py
node scripts/check-article-module.cjs --baseline outputs/framework-f4f-20261108/release-evidence.json --out outputs/新模块验证
```

验证使用合成数据，覆盖实际 CLI、独立任务、跨语言工作流、旧脚本字节对照、重复提交、取消、缺少依赖、产物篡改及导出故障。中断测试只在测试副本插入停顿；正式 worker 没有故障开关。运行报告区分当前源码、仓库外双闭包副本与既有框架基线。正式 F5 退出仍需完整门槛审查及根 CLI 集成，不能以这个试迁移替代 I20。
