# 协会官网域插件（`site@2.0.0`）

纯原生隔离域插件（`executor: "isolated"`，零遗留 CLI 依赖、Worker 内零凭证），通过 `@xhy/framework` `ServiceBroker` 分别访问协会生产服务（`xhy-admin`：`xhy.identity/v1`、`xhy.admin.read/v1`、`xhy.admin.write/v1`、`xhy.admin.upload/v1`）与超管生产服务（`xhy-super`：`xhy.super.read/v1`、`xhy.super.write/v1`），按操作 `identityType` 实施严格最小权限隔离（协会操作永不授予超管服务，超管操作永不授予协会服务，只读操作永不授予写服务）。

共 **29 个操作**（只读 6 / 写入 23；协会身份 24 / 超管身份 5）。

## 快速发现（两级渐进）

```powershell
# 第 1 级：查看本域操作列表（支持 --effect read|write 与 --group）
node plugins/site/cli.cjs ops
# 第 2 级：按需展开单个操作的输入/输出 Schema 与生效限额
node plugins/site/cli.cjs op-schema --operation footer.bgcolor
```

## Profile 配置

- 完整读写模板：[profile.example.json](profile.example.json)（同时绑定 `xhy-admin` 与 `xhy-super`，也可按需只绑定其中之一：仅执行 24 个协会官网操作只需 `xhy-admin`，仅执行 5 个超管官网/SSL 操作只需 `xhy-super`）
- 只读策略模板：[profile.readonly.example.json](profile.readonly.example.json)（`allowEffects: ["externalRead"]`，所有 23 个写操作在框架层硬拦截）
- 超管 SSL 部署口令：**推荐**在 `xhy-super` Provider 中配置 DPAPI 加密文件 `deployPasswordFile`（由宿主调用 `protect.ps1` 解密，适配 `cleanEnvironment()` 守护进程；非守护进程直接调用可回退 `XHY_DEPLOY_PASSWORD`），口令绝不进入 Worker 或报告输出；可选配置 `allowedUploadDirs` 限定证书/私钥与图片上传源目录。

## 调用与安全约定

```powershell
# 只读盘点 / SSL 线上核验（只读 Profile 硬拦截所有 23 项写操作）
node plugins/site/cli.cjs submit --framework framework --store outputs/store --profile plugins/site/profile.readonly.example.json --operation inspect --input input.json --run-dir outputs/run-site-inspect

# 写操作必须显式附加 --submit（如 footer.update、website.ssl.deploy）
node plugins/site/cli.cjs submit --framework framework --store outputs/store --profile plugins/site/profile.example.json --operation footer.update --input input.json --run-dir outputs/run-site-footer --submit
```

## 操作清单

| 操作 ID | 读写 | 身份 | 分组 | 并发 / 超时 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `footer.bgcolor` | WRITE | `association` | `footer` | 1 / 120s | 官网页尾背景色模块（site.footer.bgcolor） |
| `footer.contact` | WRITE | `association` | `footer` | 1 / 120s | 官网页尾联系方式开关模块（site.footer.contact） |
| `footer.contact-info` | WRITE | `association` | `footer` | 1 / 120s | 官网页尾联系方式内容模块（site.footer.contact-info） |
| `footer.inspect` | READ | `association` | `footer` | 4 / 60s | 官网页尾配置只读模块（site.footer.inspect） |
| `footer.meta` | WRITE | `association` | `footer` | 1 / 120s | 官网页尾备案号模块（site.footer.meta） |
| `footer.qr` | WRITE | `association` | `footer` | 1 / 120s | 官网页尾二维码标题模块（site.footer.qr） |
| `footer.qr-images` | WRITE | `association` | `footer` | 1 / 120s | 官网页尾二维码图片地址模块（site.footer.qr-images） |
| `footer.update` | WRITE | `association` | `footer` | 1 / 120s | 官网页尾版权文字更新模块（site.footer.update） |
| `global.inspect` | READ | `association` | `global` | 4 / 60s | 官网全局配置只读模块（site.global.inspect） |
| `global.update` | WRITE | `association` | `global` | 1 / 120s | 官网全局主题色更新模块（site.global.update） |
| `head.bgcolor` | WRITE | `association` | `head` | 1 / 120s | 官网页头背景色模块（site.head.bgcolor） |
| `head.display` | WRITE | `association` | `head` | 1 / 120s | 官网页头显示开关模块（site.head.display） |
| `head.logo` | WRITE | `association` | `head` | 1 / 120s | 官网页头 Logo 地址模块（site.head.logo） |
| `head.nav` | WRITE | `association` | `head` | 1 / 120s | 官网页头导航样式模块（site.head.nav） |
| `head.style` | WRITE | `association` | `head` | 1 / 120s | 官网页头字体色/高度模块（site.head.style） |
| `head.update` | WRITE | `association` | `head` | 1 / 120s | 官网页头搜索开关模块（site.head.update） |
| `inspect` | READ | `association` | `core` | 4 / 180s | 官网只读盘点模块（site.inspect） |
| `module.create` | WRITE | `association` | `module` | 1 / 120s | 官网功能模块新增模块（site.module.create） |
| `module.online` | WRITE | `association` | `module` | 1 / 120s | 官网功能模块上线状态模块（site.module.online） |
| `module.remove` | WRITE | `association` | `module` | 1 / 120s | 官网功能模块删除模块（site.module.remove） |
| `module.settings` | WRITE | `association` | `module` | 1 / 120s | 官网功能模块设置扩展模块（site.module.settings） |
| `module.update` | WRITE | `association` | `module` | 1 / 120s | 官网功能模块编辑模块（site.module.update） |
| `nav.update` | WRITE | `association` | `nav` | 1 / 120s | 官网导航栏模块（site.nav.update） |
| `build` | WRITE | `association` | `build` | 1 / 300s | 官网构建框架模块（site.build） |
| `website.list` | READ | `super` | `website-super` | 4 / 60s | 超管官网站点列表查询（site.website.list） |
| `website.baidu-code.get` | READ | `super` | `website-super` | 4 / 60s | 超管官网站点百度验证码查询（site.website.baidu-code.get） |
| `website.config.update` | WRITE | `super` | `website-super` | 1 / 90s | 超管官网 HTTPS/百度/域名配置修改（site.website.config.update） |
| `website.ssl.deploy` | WRITE | `super` | `website-super` | 1 / 180s | 超管官网 SSL 证书校验与部署（site.website.ssl.deploy） |
| `website.ssl.verify` | READ | `super` | `website-super` | 4 / 60s | 官网线上 TLS 证书指纹核验（site.website.ssl.verify） |
