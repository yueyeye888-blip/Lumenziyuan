# YorkeAI 自托管部署

这个目录包含 2026-11-20 的正式站运行代码和已经构建好的前端及 Worker。运行时用 Node.js 22.13 以上的 22.x 版本、Miniflare 和本地 SQLite/D1。新服务器可直接使用 `dist/`，无需重新构建仓库根目录的 Sites 应用。

## 公开注册与交易

访客从 `/__host/register` 通过邮箱验证码注册，注册用户和合伙人登录后进入同一个资源工作台。注册用户可查看自己的购买、续费、地址订单和交付记录。库存与驾驶证和签证模板向所有已登录账号开放，业务分组用于内部资源整理。请先授权发件邮箱，让正式域名的注册页能发出验证码。账号可从登录页使用邮箱验证码找回密码。合伙人在工作台按管理员整理的业务分组浏览。

超级管理员可在 `/__host/accounts` 的「合伙人与额度」创建合伙人账号并按账号加款，备注显示在余额流水中。普通客户在「我的钱包」充值，合伙人使用管理员分配的余额。购买和续费使用当前登录账号确认，后台核对报价和可用余额。可用余额按 1 U 抵 1 USD 计算。eSIM 套餐与续费的零售价为供应商原价的两倍，超级管理员按原价由 eSIMAccess 余额支付。已定价库存的零售价为采购价的两倍，超级管理员按采购价使用站内余额。地址生成标准价为 10 U，失败订单进入退款审核，由管理员确认退款。驾驶证和签证模板可免费预览，原文件每次下载标准价为 5 U，同一笔下载中断后 30 分钟内可继续。超级管理员可在「合伙人与额度」为合伙人或普通用户开通代理折扣，按对应商品的零售价计算。未定价库存可免费认领。

启用收款时，将本机专用的 `config/usdt.json` 放到受限配置目录。每笔充值本金至少 5 U，可自定义到两位小数。同一网络可同时有多笔待支付订单，每笔使用独立应付金额。用户按页面显示的 USDT 金额付款，钱包只增加该单本金。三条主网配置、确认规则、异常入账及故障恢复见 [收款设置](commerce/USDT.md)。

资源市场展示 eSIM 流量、手机号码和邮箱等分类；没有入库记录的分类标为待接入。默认按收藏优先排序。所有登录账号可通过邮件发送自己购买的 eSIM 附件。网站首次访问默认使用英文，页面右下角可切换简体中文，偏好保存在当前浏览器。

## Windows 新装

1. 安装 Node.js 22 LTS。下载本仓库或克隆到准备长期运行的目录。
2. 在 PowerShell 进入 `selfhost`，执行下面两条命令。首次安装会提示输入新管理员密码，初始化独立数据库与本地 TLS 证书。

```powershell
.\deploy\install-windows.ps1 -Origin 'https://resources.example.com' -AdminEmail 'admin@example.com'
.\deploy\start-windows.ps1
```

3. 把域名的 A 记录指向新服务器。参考 `deploy/Caddyfile.example` 配置 Caddy，让公网 HTTPS 指向本机 `127.0.0.1:8443`。如果修改了安装端口，也调整代理的端口。已使用 IIS 或其他反向代理时，可在现有代理中添加该域名。
4. 打开 `https://你的域名/__host/health`，确认返回 `ok: true`，然后进入首页用刚创建的管理员账号登录。生产环境可将 `deploy/start-windows.ps1` 和反向代理以各自的低权限服务账号运行，并赋予该站点的 `config/`、`data/` 和所需归档目录的访问权限。

## 迁移旧站

换服务器并保留历史时，跳过首次初始化。先运行 `npm ci --omit=dev`，再通过私有备份还原旧站状态。从旧实例取得一致的备份，停写后再切换，避免两个实例对同一批任务分别执行。

| 私有备份内容 | 用途 |
| --- | --- |
| `config/runtime.json` | 站点域名、供应商及服务绑定、加密密钥。调整新机上的 `origin`、`aliasOrigins`、`port` 和本地路径，保留原 `SETTINGS_ENCRYPTION_KEY` 以便解密旧配置。 |
| `config/usdt.json` 与 `data/commerce.sqlite` | 三链收款地址、链上扫描位置、充值金额关联、余额流水和订单预留。迁机时和 D1 一起停写备份，确保 WAL 侧文件完整。 |
| `config/accounts.json` 与 `data/site-sessions.sqlite` | 管理员、合伙人、公开注册用户及登录会话。恢复后，旧域名的会话取决于浏览器现有 Cookie 与原会话状态。 |
| `data/d1/` 与其 SQLite 侧文件 | 分组、额度、资源归属、购买、续费、通知设置与业务记录。 |
| 其他 `data/` 中的状态文件 | Outlook OAuth 授权、邮件记录及去重状态。 |
| `private-template-archive/` | 已授权模板原文件、归档目录与预览文件。私下复制到新机同一相对位置。 |
| 本机 TLS、反向代理配置与外部任务队列 | 为新域名准备 TLS 并逐一核对。原队列有待处理订单时，先在旧环境确认状态。 |

健康检查通过后，再切换域名至新实例。迁移完成后可从「我的购买」检查历史和续费记录，从账户后台检查权限与额度。

## 配置外部服务

以 `deploy/runtime.example.json` 为结构参考。修改实际文件 `config/runtime.json` 时保留安装脚本生成的加密密钥，修改后重启站点。

- **eSIMAccess** 在 `bindings.ESIM_ACCESS_CODE` 与 `bindings.ESIM_SECRET_KEY` 填入你的 API 凭据。超级管理员可在「合伙人与额度」为账号添加余额。购买和续费在供应商成本、本站零售价及用户可用余额核对通过后提交。
- **Outlook** 配置 `outlook.mailbox` 和支持个人 Microsoft 账号、允许公共客户端设备流的 `outlook.clientId`。运行 `node authorize-site-outlook.mjs start`，在 Microsoft 页面完成授权，再运行 `node authorize-site-outlook.mjs poll`。确认授权邮箱后重启服务。迁移过旧授权文件的实例可沿用其中的邮箱和 client ID。验证发件状态后再发送实际附件。
- **Telegram** 以管理员身份在站点内配置机器人、接收方并发送测试消息。恢复旧数据库的实例可沿用已保存的设置和原加密密钥。
- **Telegram 一键续订** 使用独立的 eSIM 机器人。在 `config/runtime.json` 的 `bindings` 填写 `TELEGRAM_ESIM_BOT_TOKEN`、`TELEGRAM_ESIM_CHAT_ID`、`TELEGRAM_DIRECT_ACTOR_ID`（相同的主管理员私人会话 ID），将 `TELEGRAM_DIRECT_ACTIONS` 设为 `1` 后重启站点。请先向独立机器人发送 `/start`。该机器人须有独立令牌，且无其他消息接收程序或 Webhook。独立机器人验证通过后，新提醒会包含原套餐报价及一键操作按钮；费用高于展示金额时停止本次提交。原有提醒机器人配置继续保留，独立配置不可用时仍使用网页操作入口。 监听状态可从管理员提醒接口的 `directActions` 查看（失败阶段、错误类型、最近轮询时间及重试时间，不含令牌和消息正文）。如需在中断恢复后避免自动处理积压点击，可将 `TELEGRAM_ESIM_RECOVERY_RECONFIRM` 设为 `1`：启动时只确认专用机器人已核验的积压点击、要求管理员重新点击，不重复提交原有续订；收到未知外部更新时仍停止接收。
- **地址翻译** 可选设置 `bindings.OPENAI_API_KEY` 和 `bindings.ADDRESS_TRANSLATION_MODEL`。
- **地址订单** 站内表单、通知、状态、队列投递和回调已包含。若曾运行独立的订单处理程序，请私下迁移并配置它。按需填写 `siteOrderQueueDirectory`，并通过共享的 `bindings.ADDRESS_ORDER_CALLBACK_TOKEN` 验证回调。上线前分别验证独立程序的生成、付款及邮件交付路径。
- **驾驶证与签证模板归档** 登录后的模板库和权限在站点代码里。归档索引、预览和已授权原文件从私有备份恢复，归档上传管理员默认是 `RESOURCE_ADMIN_EMAILS` 的首个账号，可通过 `archiveOwnerEmail` 指定。

## 爱沙尼亚手机号与全站购买通知

「eSIM 管理」分为流量卡和爱沙尼亚手机号两个标签。可直接打开 `/?esim=estonia`，原有的 `/?market=estonia-mobile#gg-lines` 也会进入号码管理。管理员可同步上游账户，按归属、线路状态、余额、备注、号码、ICCID 或订单筛选。购买人只能查看与导出自己的号码。「我的购买」保留订单、安装详情和管理入口。导出文件含安装密钥，请妥善保管。销售前请确认已取得上游转售授权。

号码列表和批量导出均按购买时间从新到旧排列。管理员查看上游账户时，以供应商的分配时间（`assigned_at`）为准，保留原始时钟，同一时间按线路编号降序，缺少有效时间的排在最后。购买人按本站订单时间（UTC+8）查看，同一订单内保持原交付顺序。跨页选择和不同的勾选顺序不影响导出排列。

「资源市场 → 爱沙尼亚手机号」用于选购、查资费与阅读安装指南。站内表格及地图使用 [eSIM.GG 公开资费数据](https://github.com/esimgg/rates)。服务端在访问时每小时最多检查一次更新，核验三份清单的 SHA-256、币种、单位、地区总数和可用流量地区数后再整体替换。临时失败时使用最近核验的数据，5 分钟后允许重试。离线启动可使用内置的 `commerce/gg-rate-snapshot.json`。定价按欧元、每分钟、每条短信和每 MB 读取，展示时 1 GB 按 1000 MB 换算。Type-A 仅用于查询。地图使用 [Natural Earth](https://www.naturalearthdata.com/about/terms-of-use/) 1:50m 公共领域地图单元的简化轮廓，小岛以点位示意，具体覆盖请查表格和当地运营商。

- 在受限的 `config/esim-gg.json` 保存 `apiKey`，只给管理员和本站运行身份相应的读写权限。缺少配置时关闭销售。启用授权销售还需要 `resale` 为布尔值 `true` 以及原有的 `bindings.SETTINGS_ENCRYPTION_KEY`。调整后重启本站。
- `mode` 设为 `stock` 时仅销售库存，设为 `after-stock` 时在首批全部售出且当前库存为空后自动开卡，正式站使用 `new`，只从上游钱包开新号，禁用库存上架与现货分配。指定自用线路的指纹放入 `reserved`，并将 `initial` 清空。私有配置中的 `initial` 是指定首批号码的指纹数组，每项是按 UTF-8 编码的 `号码|ICCID|LPA` 的 SHA-256 小写十六进制值。号码含 372 区号，省略加号。库存模式的新装可以留空并在后台手动上架。迁移时请保留原文件、原加密密钥及 commerce.sqlite，单独复制配置可能导致已售线路再次上架。
- 标准零售价每张 10 U，代理折扣按该价格计算。现货可一次买多张，开新卡每单一张，限定普通全球号码且选号费为零。供应商钱包支付开卡费用和 1 欧元初始话费。请保留足够的上游余额，并核对账户最低话费要求。接入依据为 [eSIM.GG Customer API](https://github.com/esimgg/api)。
- 开卡响应不确定时，保留余额预留，定期查询线路归属。请勿重新发起上游购买。长期没有分配时，由管理员核对上游扣款、线路列表与订单。该模块不会转移上游账号所有权、替换二维码或自动续费。用户使用说明见商品页和 [官方 FAQ](https://esim.gg/support/faq)。
- 自用和已售号码约每三分钟从上游同步一次，进入管理页可主动同步。安装资料加密保存在 `gg_line_cache`。上游暂不可用时，管理页注明缓存时间。Excel 含安装密钥，供应商管理密钥、回调 URL 均不导出。资料交付与充值均不转移上游所有权。
- 超级管理员在「详情与续费」输入欧元金额并确认。Telegram 对余额小于等于零的号码发送私聊提醒，每次点击「续费 €1」从 eSIM.GG 钱包给对应号码充 1 欧元。不会自动续费。经[供应商充值接口](https://github.com/esimgg/api#recharge-an-owned-number)扣款前会核对号码、ICCID、上游钱包和话费。Telegram 只接受已绑定的指定管理员私聊，且点击时已恢复正余额的号码会跳过。更换机器人、失效提醒、重复点击均不会自动补扣。重新进入零余额状态会重新提醒。
- 同一号码的网页和 Telegram 充值共用 `gg_airtime` 扣款记录。请求不确定、未查到相应话费增加时进入待核对，后台继续查询，禁止重复支付。若长期不变，请根据时间和金额向上游核实。管理员可在详情查看最近 20 条充值记录。`gg_sync.at` 和 `gg_listener.at` 分别记录上次同步与最近一次 Telegram 监听成功的毫秒时间戳。
- 全站新购买通知沿用独立提醒机器人的发送权限。接收方必须是与 `TELEGRAM_DIRECT_ACTOR_ID` 匹配的私聊 ID。按订单合并已知销售与钱包扣款，同一笔批量购买显示数量。单独结算的续订逐笔提醒。消息只含订单摘要和脱敏账号。首次启动记录起始时间，后续重启从持久化记录恢复。网络失败或限流时延迟重试，若发送成功但未收到 Telegram 回执，极少数情况下可能收到重复消息。
- 排查时检查 `sale_notice_clock.observed` 是否推进，以及 `sale_notice_queue` 中 `sent IS NULL` 的数量和下次重试时间 `due`。不要在工单里粘贴密钥、安装串或用户资料。

## TGX 商品简介与收藏

已接入 TGX 的实例支持点击商品卡片查看完整的供应商简介。简介按纯文本展示。点击爱心可收藏或取消收藏，侧栏「我的收藏」可切换 eSIM 与 TGX。TGX 商品按当前登录账号置顶，保存在 `data/commerce.sqlite` 的 `tgx_favorites` 表中，只记录用户 ID 和商品代码。价格与可售状态仍取自当前目录。迁机时随业务数据库一起迁移。

TGX 基础模块由原实例单独管理。若恢复的是未接入本次改动的旧版 TGX 模块，请先在暂存目录还原该模块以及对应的 `commerce/ui/bridge.js`，再从仓库根目录校验并应用接口和页面改动。已更新的实例无需重复应用。仓库中的新组件和 `dist/` 已配套更新，未配置 TGX 的实例会沿用原收藏页。

```sh
git apply --check --directory=selfhost selfhost/deploy/tgx-favorites.patch
git apply --directory=selfhost selfhost/deploy/tgx-favorites.patch
```

## 验证与维护

`npm test` 运行真实下单与续费接口的模拟供应商测试。`npm run smoke` 使用 OpenSSL、Node 和本机临时 HTTPS 端口启动一份干净实例，检查登录、数据库、分组、订单、续费、模板目录和邮件状态。

`dist/` 是此次正式站部署对应的前端与 Worker 构建。宿主 API、账号和数据集成位于当前目录的 `*.mjs` 与 `resource-operations/`，模板库扩展位于 `template-library-ui/`。仓库根目录保留相应 Sites 应用源码供开发，Windows 部署使用本目录。`release-manifest.json` 提供本次运行文件的 SHA-256 清单。
