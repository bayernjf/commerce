# Handoff — commerce

## 待办登记（标准）

> 本段是本产品唯一活跃待办入口；详细背景见下方原有章节。完成一项改 `[x]`，并在“最近变更 / Recently shipped”留证据。
> 最近同步：2026-12-24

<!-- tier0:todos v1 -->
| id | title | status | priority | owner | next | evidence | updated |
|---|---|---|---|---|---|---|---|
| GO-01 | G4 运营化（外部依赖） | planned | p3 | external | 后置：真实云/域名/密钥/合规（SPF/DKIM/DMARC、跨境数据评估）；本地 MVP 不依赖 | - | 2026-12-03 |
<!-- /tier0:todos -->

### 已完成（历史）

- [x] **T0-B3 Commerce 接入底座（G1 研究闭环本地验收）** — 已完成（2026-12-24）：按本地验证便利性选定 G1 为第三部分 MVP 代表链路；`npm run smoke`（6/6：health/topic/run/report/insight confirm/OpenAPI 63 paths）与 `npm run smoke:offline`（执行面全离线链）均通过；`GROWTH_PORT=3044` 手工入口验证通过（无 token 401、`/metrics` 200、online 缺搜索配置 422）；`npm run typecheck` + `npm test`（92 files / 743 tests）通过。范围与验收见 `../bayjf/docs/tier0/Tier0-第三部分MVP-Atlas-Loom-Commerce接入底座-拆解与任务书-2026-12-24.md` §4。
- [x] **legacy `GROWTH_MCP_TOKEN` 物理下线** — 已完成（2026-12-03）：`/mcp` 只接受 model-hub 签发的 service-identity JWT（`SERVICE_IDENTITY_VERIFY_KEY` 本地验签，scope `growth-os:mcp:read`）；`GROWTH_MCP_TOKEN` 已从 `src/api/mcp-http.ts`、`src/config.ts`、`boot` posture、`serve.ts`、`scripts/onboard-zeus-watch.mjs`、`scripts/smoke.mjs`、`.env.example`、README 与测试删除。onboarding 脚本改为必须 `MODEL_HUB_URL` + `MODEL_HUB_TOKEN` 并下发 `credential`，不再发送 `token`。门：typecheck 0、lint 0、91 文件 / 735 用例全绿、build 通过。提交 `34fe846`。

- [x] **T-G2-05 回访 watch 真实化** — 已完成（2026-11-22）：`scripts/onboard-zeus-watch.mjs` 修复 zeus 契约漂移（`realm` → `dataDomain`）、MCP token 必填与重复 watch 幂等；真实 E2E 跑通 `crm.listDueFollowups` → connector 握手 → `watch-tick` → `review` plan intent（参考执行体 completed），完成 followup 后 `dueCount=0`、watch 不再触发。证据 `/tmp/growth-watch-e2e/`。

> **2026-11-11 只读实测：服务健康、鉴权正确、业务库全空（零写入）。**
> 本地 `127.0.0.1:8788`（容器 healthy，Up 21h）。本轮只发 GET，未 seeding、未跑采集。
>
> - **无凭证 13 个 GET**：`/healthz` 200 `{"ok":true}`，其余 **12 个全 401**
>   `{"code":"UNAUTHORIZED","message":"missing or invalid token"}` ⇒ fail-closed 成立。
> - **带 `GROWTH_API_TOKEN`（len 31，`.env` 自述为本地一次性值）**：11 个列表口全 **200 但返回 `[]`**
>   ——crm contacts / leads / watch·due、match demands / offers / matches、research topics、
>   sales quotes / orders、outreach campaigns / suppressed，**一个业务对象都没有**；
>   仓库 `data/` 目录也是空的。第 12 个 `/api/v1/research/signals` 返回 **400
>   `topicId query is required`**（`src/api/research-http.ts:60` 显式必填，不是缺陷）。
> - **负控**：无令牌 401、伪造令牌 401、不存在的 id 404
>   `contact does-not-exist-000 not found` ⇒ 鉴权与 404 语义都对。
> - **结论口径**：不能记成"功能已验证"。**已验证的是"服务活着＋鉴权正确＋空态正确"**；
>   详情口（`/leads/:id/events`、`/sales/orders/:id/invoice`、`/match/matches/:id/introduction` 等）
>   本轮**无法覆盖**——没有真实 id 可用，造数据属写操作，超出本轮只读范围。
>   要真验业务链路，得先决定用哪条路径灌入初始数据。

> **2026-11-06 补登：dev → main 已于 2026-11-05 经 PR #12 合并（合并前 CI 全绿）；实测 origin/main 与 origin/dev 内容完全一致（git diff 为空）。**

> **2026-11-07 订单序列修复迁移化**：新增 `015_order_number_sequence_repair` 双方言迁移，把原先独立脚本的修复逻辑并入迁移 runner：`INSERT ... ON CONFLICT DO NOTHING` / `INSERT OR IGNORE` 兜底建行，`UPDATE ... GREATEST(next_value, MAX(order_no 后缀))` 只升不降，`order_no` 仅接受 `ORD-<数字>`。迁移无 schema 变更、可重复执行，由 `src/serve.ts` 启动时自动应用；不再需要人工 SQL。**审计**：部署重启前先记录旧 `next_value`（`SELECT name, next_value FROM order_number_sequence WHERE name = 'order';`）并写进发布记录。**回滚**：不回退计数器，015 视为 forward-only。原 `scripts/fix-sequence-seeds.sql` 已删除，避免两套玩法并存；`scripts/preflight-014-order-sequence.sql` 保留为只读审计/预检。`growth_event_sequence` 经跨仓检索确认在 000mycodes 全仓零代码消费方（仅旧文档提及），已从预检与 runbook 移除，不做迁移。

> **2026-11-06 上线四件套（代码侧可做部分）**：`package.json` 补 `pg@^8` 运行时依赖（不装 `@types/pg`：`src/storage/postgres/postgres-driver.ts` 保留结构化类型 + `@ts-expect-error`，装了反而会因指令未使用而 typecheck 失败）；014 双方言复核为天然幂等（`CREATE TABLE IF NOT EXISTS` + `INSERT OR IGNORE` / `ON CONFLICT DO NOTHING`），未改动。验证：迁移配对 14 对、typecheck、lint、31 文件/212 用例、build 全绿；`migrate:pg:status` 已能走到连接阶段（无库时为 `ECONNREFUSED`）。生产仍待人工：停服 → 跑 014 → 配 `SERVICE_IDENTITY_VERIFY_KEY`（原 `GROWTH_MCP_TOKEN` 已于 2026-12-03 物理下线）；种子偏小改由 015 在启动时自动修复。

> **2026-11-06 加固补登**：`scripts/migrate.mjs` 的 Postgres 连接失败改为带错误码与修复建议的可读提示（不再裸抛 `ECONNREFUSED`）；CI 新增 `migrate:pg:status` 预检步骤，无 `GROWTH_DATABASE_URL` 时跳过而非失败；新增 `scripts/preflight-014-order-sequence.sql`，并在下方补 014 执行前预检与回滚预案。

> 状态主入口。开工前先读；每完成一个工作单元立即更新（已完成划掉、待办保留）。



## 文档地图

- 文档入口：`docs/README.md`。
- 待办入口：本文件 `## 待办登记（标准）`。

## 归档惯例

- 最近 5 条变更保留在本文件；更早记录滚入 `docs/handoff-archive-YYYY-MM-DD.md`。
- 归档文件冻结只读，不再追加新决策。

## 014_order_number_sequence 执行前预检与回滚预案（2026-11-06）

**执行前预检**（只读，停服窗口内先跑）：

1. 跑 `scripts/preflight-014-order-sequence.sql`（Postgres；SQLite 用文末等价查询）。
2. P0 看 `011/013/014` 的 `schema_migrations` 记录；P5a 判断账本与 `order_number_sequence` 是否一致；P5b 判断种子值与 `MAX(order_no)`。
3. 判定口径：`next_value == max_order_seq` 健康（下一次分配 = max + 1）；`>` 只会跳号，安全；`<` 为污染，下一次分配迟早撞上已有单号。
4. `growth_event_sequence` 不是本仓迁移创建的对象，000mycodes 全仓也无任何代码消费方（2026-11-07 复核，仅旧文档提及）。已从预检与 runbook 移除，不再做 `setval`，也不纳入迁移。

**序列污染的判断与修复**：

- `order_number_sequence.next_value < MAX(order_no 的 ORD- 数字后缀)` → 污染（014 用 `COUNT(*)` 播种，删单/跳号后会偏小）。
- `orders.order_no` 出现重复行（011 的 UNIQUE 本应阻止）→ 先查是否曾绕过约束写入。
- `order_no` 不符合 `ORD-<数字>` → 预检单列 malformed 计数，不参与 MAX 计算。
- 修复只允许上调：`015_order_number_sequence_repair` 用 `GREATEST` / `MAX`，重复执行不降值，服务启动时自动应用；修完重跑 P5b 应为 `OK`。
- 审计与回滚：重启前记录旧 `next_value`；回滚不降低计数器，015 视为 forward-only（降低会重新引入撞号）。

**回滚预案**：

- 014 仅新增 `order_number_sequence` 表与种子行，未改 `orders` schema，因此回滚不涉及订单数据。
- 应用尚未切到序列分配时：停服 → `DROP TABLE IF EXISTS order_number_sequence;` → 删除 `schema_migrations` 的 `014_order_number_sequence` 行（同事务）→ 重启并确认 `/healthz`。SQLite 等价：`DROP TABLE IF EXISTS order_number_sequence; DELETE FROM schema_migrations WHERE version = '014_order_number_sequence';`
- 应用已经用序列分配过订单时：**不要 drop 表**。回退代码到 `COUNT(*)+1` 会重新引入并发/删单撞号；优先前滚（保留表 + 上调种子）。若业务强制回退，先记录 `next_value`，回退后以 `MAX(order_no)` 监控撞号，并把 014 视为不可回滚。
- 013（`idx_orders_contract_unique` 部分唯一索引）与 014 独立；若该索引写入时报冲突，说明确有历史重复，先清数据再谈回滚。
- 任何情况下都不要 `DROP TABLE orders`。

## Current state（2026-11-04，2026-11-02 评审修复批已落码并过门、已落 dev（未上 main）；此前 M1 销售闭环 OP-10~14/18 已合 main）

- **2026-12-09 端口收口（ops-console）**：`ops-console/docker-compose.yml` 的 `3043:3022` 改 `127.0.0.1:3043:3022`，容器重建后 `ops-console` 绑回环、`/` 仍 302（登录墙）。未提交。
- **2026-11-02 评审修复批（2026-11-04 落码并过门；已落 dev（未上 main）——`5b32375`/`693e655`/`1513338`/`2ad4d60`/`cf78933`/`19cba25` 经 `git branch -r --contains` 仅命中 `origin/dev`；评审原文见 `docs/reviews/code-review-2026-11-02.md`）**：
  - `/mcp` 未配置 token 改为 fail-closed 401（`src/api/mcp-http.ts`，提交 `5b32375`）。
  - 订单号改由数据库序列在插入事务内分配，消除 `countOrders()+1` 并发撞号；新增 `013_orders_contract_unique` 与 `014_order_number_sequence` 双方言迁移（提交 `693e655`）。
  - `tsconfig.build.json` 排除 `src/**/*.test.ts`，测试文件不再进 `dist/`（提交 `1513338`）。
  - 抑制名单邮箱匹配大小写归一（`trim().toLowerCase()` + `LOWER(email)`，提交 `2ad4d60`）。
  - 迁移 DDL 与 `schema_migrations` 记录合并为单事务（`src/storage/migrate.ts`，提交 `cf78933`）。
  - `README.md` 与本文件更正搜索连接器为 Tavily 风格 `POST /search`（提交 `19cba25`）；同批更早两笔为 malformed JSON 请求体返回 400（提交 `b75441c`，契约测试 `0426fb4`）。
  - 验证：Node 22.23.4 实跑 `npm test` **31 文件 / 212 用例全绿**（2026-11-04）。

- **M1 销售-交付闭环本地核心（OP-10~14/18 已合 main：`fcbfbbe`/`2232ff7`，`git branch -r --contains` 命中 `origin/main` 与 `origin/dev`）**：
  - 迁移（双方言，check-migrations 12 对）：`010_sales_quotes`（quotes 行项 JSON/整数分金额/状态 draft→sent→accepted|rejected + quote_events 审计）、`011_sales_contracts_orders`（contracts draft→sent→signed；orders quote→order，delivery_status 预留 OP-15、invoice_ref 预留 OP-16）、`012_order_fulfillment_invoices`（履约状态与发票行，随 PR #9 落地）。
  - `src/sales/`：types（行项/状态机）、repository（双方言 mapRow、状态转换+审计事件同事务、order_no）、sales-service（金额校验：qty 正整数/单价非负/单一币种/总额由行项求和；跨实体门槛——未 accepted 不能建 contract、未 signed 不能建 order；OP-18 createQuoteFromLead）。
  - **zeus 分级（OP-13）**：`SalesDecisionGate`，报价 ≥ `GROWTH_QUOTE_APPROVAL_THRESHOLD_CENTS`（默认 500000=5000.00）走 zeus；低金额零外发 D0 自动；高金额 zeus 不可用即抛 503 fail-closed（RejectingDecisionPort），D2 时 quote 留 draft 挂 decisionId（202 pendingApproval），resolve-approval 见终态再发。
  - HTTP：`/api/v1/sales/{quotes,contracts,orders}` + send/accept/reject/resolve-approval/sign 动作（src/api/sales-http.ts，Bearer 复用 crm-http），serve.ts 装配。
  - 验证：sales-service 10 例（金额非法、状态机、跨实体门槛、D2 挂起/解决、fail-closed 零外发、lead 转换）+ sales-http 3 例（401/400/409/全链）；全量 **26 文件/178 用例**（+13）五门全绿；守卫回退实测变红。**OP-15/16 已改为本地闭环、OP-17 GATE-W2 全链 e2e 已随 `2232ff7`（PR #9）合 main（`012_order_fulfillment_invoices` 与 `tests/sales-e2e.test.ts` 均在 `origin/main`）；跨 agent-dev/agent-world 的语义匹配版本未采用**。

- **T-G3-07 多语言外联（2026-11-01）已过门**（PR #7 合并 main）：
  - **多语言模板**：src/mail/templates.ts（renderEmailTemplate en/zh，默认 en 按设计 §14.3.3）输出 subject/text/html 三态；html 部分对收件人/线索内容 escapeHtml 防注入；无 compliance 时省略页脚。
  - **回复理解翻译**：src/mail/reply-translator.ts（detectLocale / classifyReplyIntent：unsubscribe 优先、auto/question/interest/other / OfflineReplyTranslator 离线不编造翻译、保留原文，接口兼容在线实现）；recordReply note 追加 intent/locale 标注（PII 不落日志，§14.1.2）。
  - **退订合规闭环（§14.2.1）**：src/mail/unsubscribe-token.ts（HMAC-SHA256 绑定邮箱的退订 token，常量时间校验、地址绑定）；公开端点 POST /pub/v1/outreach/unsubscribe（无 Bearer；缺 secret fail-closed 422；token 无效 400）；complianceFactory 注入 DraftWriter，每封外发邮件页脚含身份标识加退订链接；assertMailCompliance boot 门——smtp 模式缺 GROWTH_MAIL_IDENTITY / GROWTH_MAIL_UNSUBSCRIBE_BASE_URL / GROWTH_MAIL_UNSUBSCRIBE_SECRET 任一即拒启。
  - **接线补齐**：campaign locale（http 校验 en/zh，非法 400）→ writer → 009_outreach_locale 双方言迁移（outreach_drafts 追加 body_html 列，locale 列一并落库）→ 草稿落库/发送均携带 html；sendDraft 有 html 时随邮件发送。
  - **验证门五项全绿（24 文件 / 165 用例）**；真实启动冒烟：healthz 200、无 secret 退订 422、无 Bearer 401、posture 日志含 unsubscribe=、smtp 缺合规配置拒启（真实进程验证）。
- **Tier0 评审追补批次（2026-10-31）已落码并过门**（同报告遗留项收尾）：
  - **H4 lead 状态 + 转换事件同事务（PR #2）**：`CrmRepository.transitionLeadStatus` 经 `StorageDriver.transaction` 把 lead 状态 UPDATE 与 `lead_events` 审计追加收进同一事务（sqlite/postgres 双驱动各自实现，审计写失败即回滚），消除"状态已变但无审计"的崩溃窗口。
  - **P2 500 回显泛化（本批）**：新增共享 `src/api/on-error.ts` `growthOnError` —— `GrowthError` 原样透传（既有错误码语义不变），其余异常一律 `{code:'INTERNAL', message:'internal error'}` 500，原文与栈只进服务端日志；research/crm/outreach/match 四个 HTTP 应用统一接入，不再回显驱动/表名等内部细节。
  - 验证门五项全绿（19 文件 / 110 用例）。
- **Tier0 评审修复批次（2026-10-30）已落码并过门**（评审报告：bayjf `docs/tier0/Tier0-代码评审报告-2026-10-30.md`）：
  - **H1 fail-closed 启动门**：`GROWTH_API_TOKEN` 缺失/为空即拒绝启动（exit 1 + 明确错误，`src/util/boot.ts` 纯函数可单测）；启动日志新增一行授权姿态 `auth posture: mode=researchBearer=callbackSecret=search=zeus=mail=`。
  - **P1 常量时间 token 比较**：`secureEqual`（双侧先 sha256 定长再 `timingSafeEqual`）替换 research/crm/outreach/match 的 Bearer 比较与 MCP token 比较，消除时序泄漏与长度泄漏。
  - **P1 回调签名 + 幂等**：`GROWTH_OUTREACH_CALLBACK_SECRET`（config + `.env.example`）；`POST /api/v1/outreach/receipts/{bounce,reply}` 必须带 `X-Growth-Signature: v1=<hex HMAC-SHA256(secret, 原始请求体字节)>`（先读 raw body 再 parse；secret 未配置 fail-closed 401；验签常量时间）；载荷必须带 `eventId`，经 `outreach_callback_events` 表（`007_callback_events` 双方言迁移）insert-first-wins 幂等，同 id 重放返回首次结果且不重复改抑制名单/CRM。
  - **H3 typecheck 修红**：`tests/mcp-http.test.ts` fixture 用显式结构类型（提交 897ded5，无 any/@ts-ignore）。
  - 验证门五项全绿（18 文件 / 104 用例）；无 token 拒启与姿态日志已真实启动冒烟复核。
  - 本批未做两项已在 2026-10-31 追补批次收尾：500 回显驱动错误文本、lead 状态+审计同事务（H4），见上方追补批次。
  - **边界**：T-G2-05 预定落码形状（zeus watch connector / `watch_reminders` 表）按拍板**未提前实现**；该边界已于 2026-11-22 以 connector 方案跨越，见「T-G2-05 回访 watch 真实化」。
- **GATE-G2 已过门**（2026-10-25，owner 复核）：五门全绿（38 用例/6 文件、typecheck/lint/build/迁移配对 0 错，node 22 复核）；真实服务冒烟 **16/16**（15 信号→1 线索[分数与源信号一致、带证据]→状态机合法流转+非法 409→promote 幂等→followup 到期进 watch/due、完成后消失→lead_events 审计 1 条）。
- **G3 已签核（2026-10-25 owner），已落码并过门**：邮件通道 **SMTP 优先**（厂商中立、全球可用；Gmail/飞书后续适配器）。详细设计见 bayjf `docs/tier0/growth-os-设计方案.md` v1.2 §13。T-G3-01（zeus-client DecisionPort）、T-G3-02（MailPort + SMTP 适配器）、T-G3-03/04（campaign 草稿 + zeus 签核发送流）、T-G3-05（回执跟踪/suppress）、T-G3-06（GATE-G3）已落码；**GATE-G3 已过门**。
- **G5 撮合引擎（2026-10-25）已落码并过门**：`match/`（买方需求/卖方货源/匹配对 + 信号结构化 + 五维打分 + 编排 + 撮合介绍/联系）+ `005_match` + `006_contact_email` 迁移；真实服务冒烟 **10/10**（healthz→建需求/货源→run 匹配 1 对 score 90→reasons 可解释→介绍渲染→联系路由→accept）。
- **跨境合规**：设计方案 v1.1 新增 §14 全球化与跨境合规硬约束（数据最小化、PII 出域控制、CAN-SPAM/CASL/GDPR ePrivacy、suppress list、打开跟踪默认关闭）；G3 落码时强制执行。
- **定级**：growth-os 已登记 bayjf `docs/PROJECT-TIER-CONVENTION.md` Tier 0。
- **注意**：本机默认 shell node 20 跑不了测试（`node:sqlite` 需 22.5+），用 `fnm use 22` 后再跑五门。

- **基线**：33 个测试文件 / **226 用例全绿**（2026-11-07 Node 22.23.4 实跑）；`typecheck` 0 错；`lint` 0 错；`tsc -p tsconfig.build.json` 构建出 `dist/`；sqlite + postgres 迁移各 15 份（`001_research` 至 `014_order_number_sequence` 及 `015_order_number_sequence_repair`，配对）；Docker 镜像本地构建 + 启动冒烟通过（15 条迁移全部应用，`/healthz` 200）。
- **G1 已落码并实测通过**：
  - 只读搜索连接器 `research/provider/`：`OfflineSearchProvider`（确定性回放 `recordings/search/fixtures.json`，默认）、`OnlineSearchProvider`（Tavily 风格 REST，POST /search 只读）、`registry`（online 缺凭据 → 拒绝型 provider，run 返回 422，**不静默回退离线**）。
  - 信号引擎：`collector.ts`（规范化 + 指纹去重，指纹 = sha256(规范化 URL) 截 16）、`scoring.ts`（0–100 确定性打分，类型/来源/新鲜度/关键词四项加权，分项可解释，新鲜度半衰期 30 天、无日期取中性 0.5）。
  - 洞察：`insights.ts`（need/pain/comparison 且 score≥60 才聚类，按"类别+首个命中关键词"分组，全部 `pending_review`）；人审 `confirm/reject`，非 pending 重复裁决 → 409。
  - 报告：`report.ts`（stats/Top/洞察/markdown，重 run 版本 v1→v2→v3 不覆盖，离线带"离线演示数据"水印）。
  - 持久化：`research/repository.ts`（StorageDriver 双方言，JSON 仅在边界序列化；signals `(topic_id,fingerprint)` 唯一、reports `(topic_id,version)` 唯一）。
  - 编排 + HTTP：`research-service.ts`、`api/research-http.ts`（Hono，7 个路由 + `/healthz`，可选 Bearer token，GrowthError 统一错误体）。
  - 迁移：`scripts/migrate.mjs`（env `GROWTH_*`）、`scripts/check-migrations.sh`（配对校验，实测 OK）。
- **G1 真实启动实测（本机 node 24，冒烟脚本重跑）**：
  - 离线：建 topic → run，`topic.status=done`，得 15 条信号（16 条 fixtures 去重 1）/ 7 条 pending_review 洞察 / 报告 v1、avg 61、top1=77(intent)、水印 true；二次 run 信号仍 15（去重稳定）、报告 v2；confirm 洞察后再 review 返 409，已确认洞察重跑后保持 confirmed。
  - online 无凭据：建 topic 正常，run 返 `422 CREDENTIAL_MISSING`（不静默离线）。
  - 迁移 CLI：`migrate:up` 应用 001_research，二次运行幂等；5 张表（含 schema_migrations）建出。
- **G2 已落码并实测通过（客户挖掘与 CRM，零外部依赖）**：
  - 数据模型：`002_crm` 迁移 4 表 `contacts`/`leads`/`lead_followups`/`lead_events`（双方言配对；`leads.source_signal_id` 唯一去重，一信号一线索）。
  - 领域：`crm/`（`types.ts`/`repository.ts`/`lead-service.ts`/`watch.ts`）；错误码新增 `INVALID_TRANSITION`（409）。
  - 线索管道：`promoteSignalsToLeads(topicId)` 只提升 `intent` 且 score≥`LEAD_MIN_SCORE`(默认 60) 的信号 → lead，继承评分与分项依据，幂等。
  - 状态机：`new→qualified→contacted→won|lost`、`qualified→lost`；非法流转 fail-closed 409；`lead_events` 记录每次流转审计。
  - 跟进时间线：`lead_followups`（action/note/来源证据/due_at/done_at）；回访 watch：`WatchPort` + `LocalWatch` 本地桩（`due_at<=now 且未完成` 即到期提醒），真实 zeus DelegationContract 待接。
  - HTTP：`api/crm-http.ts`（`/api/v1/crm/*`，contacts/leads/promote/transition/followups/watch）；`serve.ts` 用 Hono `route()` 挂载 research+crm。
- **G2 真实启动实测（node 24 冒烟）**：离线 run 得 15 信号 → promote 得 1 线索（score 77、带来源证据、status new）→ `new→qualified` 合法、`qualified→won` 返 409 `INVALID_TRANSITION` → followup 到期被 `watch/due` 列出、完成后消失 → `lead_events` 记录 1 条流转。
- **无外发**：G1/G2 均不依赖 zeus-client、无任何发信/登录/写第三方代码；外发在 G3 引入并经 zeus 分级。

## 范围

### G1（T-G1-01 ~ T-G1-10，全部完成）

- T-G1-01 脚手架（Node22 ESM、TS 严格、Hono、Vitest、CI 无 clone zeus）
- T-G1-02 四张表 + 双方言迁移 + migrate CLI + check-migrations
- T-G1-03 config（env + 打分默认）与 errors（5 个错误码/状态）
- T-G1-04 SearchProvider 端口 + 离线 provider + fixtures（16 条含重复行）
- T-G1-05 在线 provider + registry（fail-closed，单测覆盖 422/503）
- T-G1-06 采集器（指纹去重）+ 打分纯函数
- T-G1-07 洞察聚类 + 人审状态机
- T-G1-08 报告生成（版本/水印/聚合）
- T-G1-09 编排 + HTTP API + serve 装配
- T-G1-10 端到端契约 + GATE-G1（离线全链路 / online 422 反证 / 五门）

### G2（T-G2-01 ~ T-G2-05 完成；T-G2-06 已拍板：跳过；T-G2-07 跨境增量 J3 已完成）

- T-G2-01 lead/contact 模型 + `002_crm` 双方言迁移（4 表）
- T-G2-02 线索来源管道（intent 信号→lead，评分画像继承）
- T-G2-03 线索状态机（new→qualified→contacted→won/lost，非法流转 409）
- T-G2-04 跟进时间线（followups + 下一步动作 + 来源证据）
- T-G2-05 回访 watch（WatchPort + LocalWatch 本地桩；真实化 2026-10-27 复核挂账，见「待办」）
- T-G2-06 外部 CRM 单向同步（已拍板：跳过，用自带 CRM；G4 再评估）
- T-G2-07 询盘/线索通用导入口（跨境增量 J3，2026-11-01 完成）：`src/crm/lead-import.ts` + `lead-service.ts importLead` + `008_lead_import` 双方言迁移；webhook/CSV/手工三通道 + source 标记，`lead-import.test.ts` / `lead-import-http.test.ts` 覆盖

### G3（T-G3-01~07 全部完成；GATE-G3 已过门，T-G3-07 为追加批次）

- T-G3-01 接入 zeus-client + DecisionPort：`decision/`（`types.ts` DecisionPort 端口 / `zeus.ts` ZeusDecisionAdapter / `registry.ts`）；`GROWTH_ZEUS_MODE=off` 默认无决策后端、offline 端口 fail-closed 503，online 缺凭据 422；zeus-client 不可达/非 2xx 映射 `DECISION_UNAVAILABLE` 503（retryable）。
- T-G3-02 邮件通道适配器：`mail/`（`types.ts` MailPort + OutboundEmail / `smtp.ts` SmtpMailAdapter（nodemailer，STARTTLS 587 / 隐式 TLS 465）/ `registry.ts`）；`GROWTH_MAIL_MODE=off` 默认无外发、offline 端口 fail-closed 503，smtp 缺 host/from 422；send 失败映射 `MAIL_UNAVAILABLE` 503。
- T-G3-03 campaign/草稿：`outreach/content.ts` DraftWriter 端口 + TemplateDraftWriter（本地确定性个性化；loom ContentClient 为后续可选适配器）。
- T-G3-04 签核发送流：`outreach/outreach-service.ts`（submit→zeus 分级→approval→mail 发送）+ `003_outreach` 迁移 3 表（campaigns/outreach_drafts/outreach_events）+ `api/outreach-http.ts`（8 路由）；**无 zeus 签核零外发**（send 仅当 approved，decisionId/messageId 全程审计）。
- T-G3-05 回执跟踪：`004_outreach` 迁移 `suppressed_emails`；退信→suppress（再发送被拦）、回复→lead followup 回流、打开跟踪默认关闭（无 pixel，§14.2）。
- T-G3-06 端到端 + GATE-G3：真实服务冒烟 7/7（healthz→contact/lead/campaign→draft→submit 503 DECISION_UNAVAILABLE→send 409 CONFLICT→审计仅 created）；**无 zeus 签核零外发**强反证通过；approve→send 全链路 + 审计回放由 `outreach.test.ts` 覆盖。
- T-G3-07 多语言外联（跨境增量 J4，追加批次）：`src/mail/{templates,reply-translator,unsubscribe-token}.ts` + `009_outreach_locale` 双方言迁移（locale+body_html）+ campaign locale 校验 + `POST /pub/v1/outreach/unsubscribe` + boot 合规门；详见 Current state。

### G5（T-G5-01~05 全部完成；GATE-G5 已过门）

- T-G5-01 撮合数据模型：`match/types.ts`（BuyerDemand/SupplierOffer/Match）+ `005_match` 双方言迁移 3 表（buyer_demands/supplier_offers/matches）+ `match/repository.ts`。
- T-G5-02 信号结构化：`match/structurer.ts`（classifySignal demand/offer/unknown + extractCategory/Quantity/Prices/Region，规则优先、缺字段不硬填）。
- T-G5-03 匹配引擎：`match/matcher.ts`（五维打分：品类40/数量20/价格20/交期10/地区10，纯函数可解释）。
- T-G5-04 编排 + API：`match/match-service.ts`（create/runMatch/accept/reject/ingestSignal，score≥60 幂等）+ `api/match-http.ts`（8 路由）+ serve 装配。
- T-G5-05 撮合闭环 + GATE-G5：`match-e2e.test.ts` 需求信号+货源信号→撮合；真实服务冒烟 8/8。
- 撮合联系（FR-22）：`MatchService.buildIntroduction` 生成撮合介绍 + `contactMatch` 路由到 outreach（撮合实体 email → 自动建 contact/lead/campaign/draft，缺 email 回退 ownerEmail）；`006_contact_email` 迁移加 email 列 + structurer extractEmail；`OutreachService.createContactDraft` 直接指定收件人建草稿。

## 测试覆盖（tests/，31 文件 / 212 用例）

- `outreach-http.test.ts`（11）：回调 secret 未配置 fail-closed 401、缺签/错签/错钥 401 且零副作用、签名退信 suppress + eventId 重放幂等、缺 eventId 400、签名回复回流单条 followup + 重放返回首次结果、未知 messageId 404；T-G3-07：campaign locale 合法 201/非法 400、退订端点缺 secret 422、有效 token 幂等 suppress、无效 token 400 零副作用、/pub/v1 无 Bearer 公开。
- `boot.test.ts`（10）：GROWTH_API_TOKEN 缺失/空串拒启、配置正常、姿态行 set/unset 与模式映射；T-G3-07 assertMailCompliance：off 放行、smtp 缺 identity/baseUrl/secret 各拒启、全配放行。
- `error-response.test.ts`（3）：GrowthError 原样透传、非 GrowthError 500 泛化体不回显原文、原文只进服务端日志（GET 路径断言）。
- `secure-compare.test.ts`（4）：相等/同长不等/异长不抛/空串语义。
- `matcher.test.ts`（7）：五维打分各维度边界、品类 mismatch/general、价格数量越界、同地区 vs 跨境、缺字段中性。
- `structurer.test.ts`（8）：demand/offer/unknown 分类、品类/数量/价格/地区提取、缺字段不填。
- `match.test.ts`（3）：需求/货源/匹配 CRUD。
- `match-service.test.ts`（5）：校验、幂等匹配、阈值、accept/reject、信号 ingest。
- `match-e2e.test.ts`（4）：需求信号+货源信号→撮合闭环、介绍渲染、联系路由。
- `outreach.test.ts`（12）：campaign/草稿创建、无邮箱 lead 跳过、submit→approve→send 审计链、reject、zeus off 零外发强反证、退信 suppress 拦发送、回复回流 followup、未知 messageId 404；T-G3-07：zh locale 草稿（含退订页脚/html）落库往返、默认 en、sendDraft 携带 html、回复 note 含 intent/locale。
- `templates.test.ts`（6，T-G3-07）：en/zh 渲染、compliance 页脚含 identity+退订链接、无 compliance 省略页脚、html 转义防 XSS、isEmailLocale 枚举。
- `reply-translator.test.ts`（10，T-G3-07）：detectLocale zh/en/unknown、classifyReplyIntent 五类优先级、OfflineReplyTranslator 保留原文不编造。
- `unsubscribe-token.test.ts`（5，T-G3-07）：token 往返、篡改 MAC/跨 secret/畸形 token 拒、地址绑定。
- `mail.test.ts`（5）：off 模式 fail-closed 503、smtp 缺 host/from 422、live 适配器、jsonTransport 发送返回 messageId、send 失败 → MAIL_UNAVAILABLE 503。
- `decision.test.ts`（6）：off 模式 fail-closed 503、online 缺凭据 422、live 适配器、decide 返回分级、网络失败/非 2xx → DECISION_UNAVAILABLE 503。
- `scoring.test.ts`（5）：高分上限、低词命中、无日期中性、衰减、区间与分项一致性。
- `provider.test.ts`（7）：离线确定性与过滤、online 缺 key 422、结果映射分类、不可达/非 2xx → 503。
- `research-contract.test.ts`（7）：入参校验、采集去重打分聚类报告、幂等重跑、人审 409、reject/404、报告证据水合、online 422。
- `research-http.test.ts`（6）：healthz、建主题+run+取报告、400、Bearer 401、online 422、非 GrowthError 500 泛化且原文进日志。
- `crm.test.ts`（10）：联系人增读/校验、状态机合法+非法+终态、promote 幂等+阈值、followup 完成、watch 到期。
- `crm-http.test.ts`（4）：lead 增读+非法流转 409、404、跨 HTTP promote 端到端+幂等、Bearer 401。

## 待办

- [x] GATE-G1：已过门（24 用例 + 冒烟 4 条验收全绿）。
- [x] GATE-G2：已过门（2026-10-25 owner 复核，冒烟 16/16）。
- [x] G3 签核：已签核（2026-10-25 owner，SMTP 优先 + 签核发送流 + 回执跟踪），落码 T-G3-01~06 进行中。
- [x] 真实搜索源：已拍板 **Tavily**（2026-10-25）；key 由 owner 填 env（`GROWTH_SEARCH_MODE=online` + `GROWTH_SEARCH_BASE_URL` + `GROWTH_SEARCH_API_KEY`），不入库。现有 online provider 即 Tavily 风格，无需改码。
- [x] Tavily 真实搜索已接通（2026-10-26）：key 已填本地 `.env`；`serve.ts` 启动时用 `process.loadEnvFile` 加载 `.env`（放在 serve 而非 config，避免污染单测）；真实搜索冒烟 10 信号全绿（provider=online、带真实 URL）。
- [x] T-G2-06 外部 CRM：跳过（2026-10-25，用 growth-os 自带 CRM，暂不接 HubSpot/表格；G4 运营化再评估）。
- [x] GATE-G3：已过门（2026-10-25，57 用例 + 真实服务冒烟 7/7 零外发强反证）。
- [x] G3 邮件触达（T-G3-01~06 全部完成，默认 D2；强制执行设计方案 §14.2 邮件合规）。
- [x] T-G3-07 跨境增量 J4 多语言外联（2026-11-01 拍板，同日落码并过门；PR #7 合并 main，24 文件 / 165 用例 + 真实启动冒烟）。
- [x] T-G2-07 跨境增量 J3 线索通用导入口（2026-11-01 拍板落码过门；`lead-import.ts` + 迁移 008 + `lead-import.test.ts` / `lead-import-http.test.ts`）。
- [x] GATE-G5：已过门（2026-10-25，81 用例 + 真实服务冒烟 7/7 撮合闭环）。
- [x] G5 撮合引擎（T-G5-01~05 全部完成：数据模型/结构化/匹配/API/闭环）。
- [ ] G4 运营化（外部依赖：真实云/域名/密钥/合规；含 SPF/DKIM/DMARC 与跨境数据评估）。
- [x] Tier0 评审 P2 挂账（2026-10-30 报告）——已收尾（2026-10-31 追补批次）：非 GrowthError 的 500 回显改为泛化 `INTERNAL` 体、原文只进日志（`src/api/on-error.ts` 统一接入四个 HTTP 应用）；lead 状态写与 `lead_events` 审计收进同一事务（H4，PR #2，`CrmRepository.transitionLeadStatus` + `StorageDriver.transaction`）。
- [x] T-G2-05 回访 watch 真实化 —— 已完成（2026-11-22，跨仓 onboarding + 真实 E2E）。
  - growth-os 侧：`POST /mcp` 暴露唯一只读工具 `crm.listDueFollowups`，返回顶层 `dueCount + followups`；`GROWTH_MCP_TOKEN` fail-closed，错误 token 401。`scripts/onboard-zeus-watch.mjs` 修复 zeus 契约漂移（`realm` → `dataDomain`）、MCP token 必填、connector/ watch 双幂等，并补 `tests/onboard-zeus-watch.test.ts`。
  - zeus 侧无需改码：声明 `growth-os` connector → 握手发现 `crm.listDueFollowups` → 注册 `dataDomain=personal`、`source=connector`、`field=dueCount`、`present`、`budget.fires=3` 的 watch。
  - 真实 E2E（隔离 DB/状态）：先播种 2 条到期 followup，`watch-tick` 读到 `dueCount=2`，触发 `review` plan intent，参考 A2A 执行体为 `completed`；第二次 tick 仍因到期触发（`used.fires` 0→2）；完成 2 条 followup 后 `dueCount=0`，下一次 tick 不触发（`used.fires` 保持 2，`lastValue=0`）。复跑 onboarding 实际跳过 connector/watch，watch 仍只有 1 条。
  - 语义说明：选项 2 是 zeus “只读、不判定”，`LocalWatch` 仍是到期唯一事实源；不引入 `ZeusWatchAdapter` / `watch_reminders` 幂等表（那是选项 1 的形状，已随拍板取消）。防重复由 zeus 的 `used.fires` 预算与确定性 intent id 承担。
  - 证据：`/tmp/growth-watch-e2e/`（`tick-1.json` / `tick-2.json` / `tick-3.json` / `watches-after-*.json` / `intent-1.json` / `audit-after-tick.json` / `onboard-first.log` / `onboard-second.log`）。

## 环境/运行

- `npm run check:migrations && npm run typecheck && npm run lint && npm test && npm run build`
- `npm run migrate:up`（sqlite，默认 `./data/growth-os.db`）；`npm start`（默认 127.0.0.1:8788，offline）。
- 配置：复制 `.env.example` 为 `.env`（gitignored），`serve.ts` 启动时自动加载 `.env`；所有密钥仅 env，禁止入 git/文档/业务库。

## 备注

- 与 `commerce-os` 同构：存储层（driver/sqlite/postgres/migrate）、tsconfig/eslint/vitest、check-migrations、CI 结构一致；G1/G2 均不含 zeus-client。
- 实现相对设计文档的一处精简：signals 未存 `raw` 原始响应列（G1 fixtures 已结构化），接真实源时如需原始快照再加迁移列；设计文档已对齐。
- G2 watch 为本地桩（`WatchPort`）；2026-10-27 复核挂账：zeus watch 触发面虽已就绪，但读数源读不到 growth-os followup（metrics/realm 元数据/connector 握手均不通），真实化前置缺口与落码形状见「待办」T-G2-05；外部 CRM 同步（T-G2-06）写回经 D1/D2，待拍板。

## 对外运营 M1 销售闭环 · OP-15/16/17（2026-11-01，分支 feature/sales-m1-fulfillment）

- 背景：OP-10~14、18 已在 main（PR #8）。核实后 OP-15/16 改为 growth-os 本地闭环
  （agent-dev 无订单交付端点、agent-world invoice 是其自身 SaaS 订阅计费，均不适用）。
- 迁移 **012_order_fulfillment_invoices**（sqlite+postgres 配对，check-migrations 12 对）：
  `order_events`（delivery/invoice 审计）+ `invoices`（order_id 唯一，open/paid/void，external_ref 预留外部账单）。
- OP-15 履约：delivery_status 状态机 pending→delivered→verified（verified 终态，不回退），
  service `markDelivered/markVerified` + repository 事务（状态与事件同写）；HTTP
  `POST /api/v1/sales/orders/:id/deliver|verify`、GET …/events。
- OP-16 发票：`issueInvoice(orderId)` 金额/币种服务端取自订单（客户端无法传金额），
  一单一票幂等，同事务写 orders.invoice_ref 并记 invoice 事件；不接 Stripe/网关。
  HTTP `POST|GET /api/v1/sales/orders/:id/invoice`。
- OP-17 GATE-W2：tests/sales-e2e.test.ts 全链（lead→quote D2 审批→contract→order→
  delivered→verified→invoice）+ 失败路径（未交付不能 verified、终态不回退、一票幂等、
  未签合同不能下单）；sales-http 补 2 个契约用例。零真实网络（fake DecisionPort）。
- 验证：Node 22 五门全绿；测试 178→**185**（+7）。守卫变红实证：markVerified 放宽到
  pending 即 e2e 失败；invoice 金额改 0 即金额一致性用例失败；均已恢复。
- 未做（跨系统真实对接）：invoice external_ref 未来接外部账单；delivery 暂为本地登记。