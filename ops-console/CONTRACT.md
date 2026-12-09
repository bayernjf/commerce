# ops-console · SSR 应用契约（冻结基线 v2 · 单进程 Astro SSR）

> 2026-10-24 方向校准：形态由"server+web 双进程 SPA"改为**单进程 Astro 7 SSR + React 19 交互岛**。本文件是**页面、服务端端点（endpoints）、React 交互岛、服务端模块**之间的冻结契约。新增/改接口先改本文件。
>
> 术语与 `Tier0-术语表.md` 一致：BFF 能力（聚合/鉴权透传、不持有业务规则）由 **Astro 服务端**承担；上游 bearer 只在服务端持有，浏览器侧零密钥；最小 RBAC 为 owner/operator；审批通知按 decisionId 幂等。

## 0. 形态与端口

**一个进程、一个部署单元**：Astro SSR（node adapter，standalone），页面服务端渲染，审批按钮/表单/列表自动刷新等少量交互用 React 19 交互岛。不拆第二个 web 应用，不引入独立 SPA。

| 角色 | 端口 | 说明 |
|---|---|---|
| zeus 决策/组织 API | 3020 | 上游，`../zeus`，bearer 仅服务端持有 |
| commerce-os API | 3021 | 上游，`../commerce-os`，bearer 仅服务端持有 |
| model-hub admin API | 8791 | 上游，`../model-hub`，owner 会话 cookie 仅服务端持有 |
| **ops-console SSR** | **3040** | 页面 + 服务端端点，同进程 |
| 本地假 webhook 接收端 | 3041 | 仅本地通知验证（脚本） |

## 1. 认证与最小 RBAC

- 不建用户表、不做注册。本地模式（`OPS_AUTH_MODE=local`）两个固定角色账号来自环境变量：
  - owner：`OPS_OWNER_USERNAME` / `OPS_OWNER_PASSWORD`；operator：`OPS_OPERATOR_USERNAME` / `OPS_OPERATOR_PASSWORD`。
  - **fail-closed**：`OPS_SESSION_SECRET`、两个角色密码、`ZEUS_INTERNAL_TOKEN`
    为必填；缺失时 `predev`/`prestart` 门禁与 `loadConfig()`
    直接报错退出，不存在内置弱默认值（见 `src/server/config.ts` 的 `requiredSecret`）。
    commerce-os 只接受 service-identity JWT：设置 `MODEL_HUB_TOKEN` 后由
    `ServiceCredentialProvider` 拉取；未设置时 commerce 上游 fail-closed 503。
    `COMMERCE_API_TOKEN` 已于 2026-12 物理下线。
    启动成功时打印一行授权姿态日志（`auth posture: fail-closed`），分布在 SSR boot
    （`src/middleware.ts`）与 `predev`/`prestart` 门禁。
  - 登录成功下发 `HttpOnly; SameSite=Strict; Path=/`（https 下 `Secure`）的 **HMAC 签名会话 cookie**（`src/server/session.ts`）；浏览器 JS 读不到会话内容，身份只通过 `GET /api/auth/me` 展示。
- 生产预留（**本期只留缝、不实现、失败即拒**，在 README/handoff 写明）：`OPS_AUTH_MODE=cf` 信任 Cloudflare Access 受保护头；`oidc` 为 VPS 兜底 GitHub OIDC。
- 中间件 `src/middleware.ts`：除 `/login`、`/healthz`、`POST /api/auth/login` 外，未登录访问：
  - `/api/*` → `401 {error:{code:'UNAUTHORIZED'}}`；
  - 页面 → 302 跳 `/login?next=...`。

RBAC 矩阵（`src/server/rbac.ts`）：
| 能力 | owner | operator |
|---|---|---|
| 只读（待办/经营/运营数据） | ✅ | ✅ |
| 受控业务动作（上架提交/退款申请/库存手工调整/拉单） | ✅ | ✅ |
| 审批 D1 / D2 | ✅ | ✅ |
| 审批 **D3** | ✅ | ❌（`403 FORBIDDEN`） |
| 改阈值/策略 | ✅ | ❌（`403 FORBIDDEN`） |
| 改通知配置 / 通道账号登记 | ✅ | ❌ |

统一错误体 `{error:{code,message,retryable}}`；上游不可达 → `503 UPSTREAM_UNAVAILABLE`（fail-closed，不本地兜底）；其余上游 4xx/5xx 原样透传状态码与错误体。

## 2. 认证端点（已实现）
- `POST /api/auth/login` body `{username,password}` → 200 `{user:{username,role}}` + Set-Cookie；失败 401。
- `POST /api/auth/logout` → 204 清 cookie。
- `GET /api/auth/me` → 200 `{user:{username,role}}` / 未登录 401。
- 页面 `/login`（登录页）、`/403`（未授权页）都是本应用内部路由。

## 3. 第一批交付（审批链路不可延后）

### 3.1 审批工作台（页面 + 服务端聚合 zeus）
- 页面：`/app/approvals`（D1/D2/D3 待办列表）、`/app/approvals/:id`（**通知深链接落点**，直达该页）。
- 每条待办展示：决策快照（intent/domain/impact/reversibility/riskTags/proposal）、金额（amount.value/currency）、命中规则（ruleId/gradeReason）、级别 grade、状态 status、时间（createdAt/timeoutAt）、证据/replay 入口。
- 状态：D1=awaiting_approval；D2=blocked（approve-sync）；D3=blocked（human-led）。超时：当前时间超过 `timeoutAt` 标"已超时"。
- **列表实时性：轮询间隔 20s（区间 15–30s，`OPS_NOTIFY_LIST_REFRESH_MS`）+ 手动刷新按钮 + 每次审批动作后立即刷新。不做 SSE、不做 WebSocket。**
- 服务端 JSON 端点（供交互岛轮询/提交，同源 cookie 鉴权）：
  - `GET /api/approvals?status=...&grade=...&domain=...` → `{decisions:DecisionRecord[]}`（缺省返回 pending：awaiting_approval+blocked），按 createdAt 倒序。
  - `GET /api/approvals/:id` → `{decision}`（全字段）。
  - `GET /api/approvals/:id/replay?format=json|text` → `{replay}`。
  - `POST /api/approvals/:id/decision` body `{decision:'approve'|'reject', comment?}`。**approver 由服务端用会话用户名注入**；服务端先取决策 grade 做 RBAC（D3 仅 owner），再透传 zeus `/api/v1/decisions/:id/approval`；**控制台结果必须与 zeus 一致**（不本地判状态）。
- `DecisionRecord` 字段形状见 `src/server/upstream/types.ts`（对齐 zeus `core/decision-service/types.ts`）。
- 阈值（owner-only，属 RBAC 必备）：`GET /api/policy`、`PUT /api/policy/thresholds`（body `{d1MaxAmount?,d2MaxAmount?,defaultGrade?}`，透传 zeus `POST /api/v1/org/policy/thresholds`，actor 注入）。operator 调 PUT → 403。

### 3.2 只读经营看板（页面 `/app/dashboard`）
- 服务端渲染 `GET /api/v1/dashboard` 聚合，原样展示：
  - 订单 `{total,paid,completed,grossAmount}`、退款 `{total,succeeded,refundedAmount}`、内容 `{published}`、`netAmount`、`currency`、`generatedAt`。
  - 口径：订单/退款/内容/净额（GMV−成功退款），**不含成本**；不重算，逐字段一致。

### 3.3 通知（卡片 + 深链接；唯一写入口在控制台）
- IM 通知**只做卡片通知 + 深链接回控制台**；**不做** IM 平台内直接批/驳（不做 IM 回调端点、动作令牌、平台签名验签），二期再议。
- 轮询 zeus pending（awaiting_approval + blocked），仅对 **grade D2/D3** 产生通知。
- 事件：`pending`（新挂起）、`timeout`（过 timeoutAt 未决）、`escalation`（超时后 `OPS_NOTIFY_ESCALATION_MINUTES` 升级）、`channel_failure`（投递超重试上限）。
- 幂等键 `decisionId+event`，同 decisionId 同事件只投递一次（**进程重启后仍幂等**，落 `OPS_NOTIFY_STORE_FILE` JSONL）。
- 挂起后 **≤ 60s** 投递（默认轮询 5s）；失败指数退避（5s/15s/45s），超限 `channel_failure` 可在投递日志看到。
- webhook 卡片载荷：
```json
{ "event":"pending", "decisionId":"…", "grade":"D2", "domain":"…", "intent":"…",
  "amount":{"value":1299,"currency":"CNY"}, "ruleId":"…", "status":"blocked",
  "createdAt":"…", "timeoutAt":"…",
  "deepLink":"http://127.0.0.1:3040/app/approvals/dec_…",
  "message":"[D2 待审批] …（金额/规则/超时）" }
```
- 端点：`GET /api/notify/config`（登录可读，webhookUrl 脱敏）、`PUT /api/notify/config`（owner-only）、`GET /api/notify/deliveries`（登录可读）、`POST /api/notify/test`（owner-only）。
- 通知页：`/app/notifications`（配置 + 投递日志）。
- 本地接收端：`scripts/fake-webhook-receiver.ts`（3041；`POST /hook` 收、`GET /received` 查）。

## 4. 第二批交付（受控写，第一批验收后再做）

页面 `/app/products`、`/app/orders`、`/app/refunds`、`/app/content`、`/app/inventory`：只读列表 + 受控动作；服务端经 `src/server/upstream/commerce.ts` 透传 commerce `/api/v1/*`（操作者字段注入会话用户名）。
- 上架提交：`POST /api/listings`（423 awaiting_approval 透传）；批准/驳回 `/api/v1/listings/:decisionId/approve|reject`（若对应 D3 决策，operator 同样 403）。
- 退款审批：`POST /api/refunds`（申请，423 透传）、`POST /api/refunds/:id/decision`。
- 库存手工调整：`POST /api/inventory` `{skuId,qty}`。
- 只读：products/categories、orders、refunds、events（内容/发布记录）、inventory、channel-accounts（`POST /api/channels/accounts` owner-only）。
- commerce 无独立"上架提交列表"端点：待审批上架以 zeus 待办（domain 过滤）为准，内容页读事件流；确认缺端点只登记"内核缺口"，不臆造。

## 5. 验收自测（本地真实服务优先）

1. 未登录访问全部受保护页面 → 跳登录；受保护 `/api/*` → 401。
2. operator 改阈值 → 403；operator 审批 D3 → 403；operator 可审批 D1/D2、可做受控业务动作。
3. 浏览器侧（页面 HTML/JS/网络）不出现任何上游 token/密钥（grep 构建产物为证）。
4. 控制台批准/驳回结果与 zeus `/approval` 一致（真实 zeus 联调）。
5. 看板数字与 commerce `GET /api/v1/dashboard` 逐字段一致。
6. 通知：本地制造 D2/D3 挂起 → ≤60s 接收端收到卡片 → 重复轮询不重复投递 → 深链接直达 `/app/approvals/:id`。
7. 关掉 ops-console 进程后，zeus/commerce 各自 `/healthz` 与 API 不受影响。

## 6. Tier0 M2 W2-5：Agent 追踪页（owner-only 只读 BFF，2026-10-31）

依据 bayjf `zeus-core-TracePort规范v1.md` §5（定案 D-5：zeus 持久化+查询 API，
ops-console 纯只读 BFF，不建任何本地存储）。

- 页面：`/app/traces`（**owner-only**，operator 见锁性说明）：filters（agent /
  from / to / 成本区间 micros / traceId / limit，limit zeus 上限 200）+ 结果
  列表（traceId、agent、开始时间、总耗时、总成本 micros、错误数）+ 展开查看
  span 树（缩进渲染 kind / name / latency / error / tokens / cost；payload
  摘要由 zeus 侧按 D-4 脱敏截断，控制台不二次处理）。
- 服务端端点：`GET /api/traces?agent=&from=&to=&min_cost_micros=&max_cost_micros=&trace_id=&limit=`
  → 逐字透传 zeus `GET /api/v1/traces`（响应 `{traces, summary}`）。
  operator 调用 → `403 FORBIDDEN`（`canViewTraces`，`src/server/rbac.ts`）；
  上游 4xx/5xx 原样透传，传输失败 503 fail-closed。
- upstream：`ZeusUpstream.getTraces()`（沿用 callJson / Bearer / fail-closed
  既有模式）；service 层（`src/server/traces-service.ts`）只做 trim 与
  空参省略，校验（ISO 时间窗、非负整数成本、limit）归 zeus。
- 实时性：**轮询 20s（15–30s 钳制，复用 `OPS_NOTIFY_LIST_REFRESH_MS`）+
  手动刷新 + 过滤提交刷新**；不做 SSE/WebSocket（CONTRACT 冻结）。
- 测试：`tests/trace-upstream.test.ts`（透传/空参省略/503 fail-closed/400
  透传/service trim/RBAC owner-only）、`tests/trace-explorer-island.test.tsx`
  （filters 渲染、结果渲染、span 树展开、查询串逐字、空态 `role="status"`、
  错误态 `role="alert"`）。
- 依赖：zeus 侧需开启 `ZEUS_DECISION_TRACE_FILE` 才产生 trace 导出；未开启时
  页面呈现空态文案，不报错。

## 7. Tier0 org M3 F3.3：组织成本页（只读 BFF，2026-11-19）

依据 bayjf `Tier0-组织层五缺口落地方案-2026-11-17.md` §M3 F3.3。model-hub
管理台已提供 `GET /api/admin/costs/org`（group_by=position|department|task，
可选 from/to）；本页只消费它，不做第二套聚合或本地金额重算。

- 页面：`/app/costs`（owner/operator 均可读，`canViewOrg`）。三个维度 tab
  （任务 / 部门 / 岗位）；表格列为轴值、calls、input/output tokens、
  cost_micros（按 micro-USD 渲染）；顶部展示上游 `totals` 逐字值。
- 上游：`ModelHubUpstream.getOrgCosts()`（`src/server/upstream/model-hub.ts`）。
  model-hub 管理面是 **owner 会话 cookie 认证**，不是 bearer；控制台用
  `MODEL_HUB_BASE_URL` + `MODEL_HUB_ADMIN_USERNAME` +
  `MODEL_HUB_ADMIN_PASSWORD` 在服务端登录，12h 会话在进程内缓存、提前 1h
  刷新；上游 401 时丢弃缓存重登一次，其余 4xx/5xx 原样透传。
- 配置：`MODEL_HUB_ADMIN_PASSWORD` 为空时本页 fail-closed
  （`503 MODEL_HUB_NOT_CONFIGURED`），不阻止控制台启动、不影响其他页面。
- 失败语义：上游不可达 → 503 `UPSTREAM_UNAVAILABLE`；页面不展示过期缓存，
  也不在本地重算金额。
- 测试：`tests/org-cost-service.test.ts`（真实 HTTP fake model-hub：登录、
  cookie 缓存、401 重登、窗口透传、未配置/不可达 fail-closed、维度白名单）。
- 不做：ops-console 不代理 model-hub 的任务调用明细 CSV；需要明细时去
  model-hub 管理台 `/admin` 的成本页导出（同一 `task_id` 口径）。

## 8. Tier0 org M5 F5.1/F5.2/F5.3：目标与排班页（2026-11-19）

依据 bayjf `Tier0-组织层五缺口落地方案-2026-11-17.md` §M5。zeus 已落
F5.1 目标登记、F5.2 排班触发与 F5.3 模板分解（`src/http/org-v1.ts`、
`src/core/org/scheduling/*`、`goal-templates.ts`）；本页只做控制台侧的
只读投影与目标登记，不建第二套调度、模板展开或本地缓存。

- 页面：`/app/org/goals`（owner/operator 可读，`canViewOrg`）。只读表格列为
  目标、组织、周期、状态、UTC 排班、模板、更新时间；登记表单字段为组织、
  标题、周期（daily/weekly/once）、内置模板、UTC 时/分、weekly 星期、
  可选 Hub 项目。创建成功整页 reload，确保列表与 zeus 同源。
- 上游：`ZeusUpstream.listOrgGoals(organizationId?)` →
  `GET /api/v1/org/goals?organizationId=`；`listGoalTemplates()` →
  `GET /api/v1/org/goal-templates`；`createOrgGoal(input)` →
  `POST /api/v1/org/goals`；组织下拉复用 `listOrganizations()`。Bearer 与
  fail-closed 沿用 `callJson` 既有模式。
- 服务端：`src/server/org-goal-service.ts` 的 `loadOrgGoals` 并行三路
  fan-out（goals / templates / organizations）；`parseCreateGoalInput`
  校验组织与标题必填、period/status 枚举、schedule.hourUtc 0–23、
  minuteUtc 0–59、weekdayUtc 0–6、weekly 必须有 weekdayUtc、
  templateRef 与 taskTemplate 互斥。
- 写边界：模板是否存在、period 与 schedule 的耦合、每窗口幂等键仍由 zeus
  决定；控制台 4xx/5xx 原样透传，不把上游校验改写成本地规则。
- 失败语义：zeus 不可达 → 503 `UPSTREAM_UNAVAILABLE`，页面 fail-closed
  不展示过期数据；创建失败时表单 `role="alert"` 显示上游 message。
- 测试：`tests/org-goal-service.test.ts` 9 例（真实 HTTP fake zeus：
  read model 三路 fan-out、organizationId 透传/省略、创建透传、上游 400
  透传、weekly weekday/范围/互斥校验）。
- 状态流转（2026-11-19 补充）：`PATCH /api/org/goals/:id` 只接受 `{status}`，
  支持 active（恢复）/ paused（暂停）/ archived（归档）；任何其他字段在控制台
  边界 400，`done` 属任务侧结果不开放手动设置。页面操作列由
  `OrgGoalStatusActions` 岛屿承载，成功后整页 reload，列表仍与 zeus 同源。
- 不做：控制台不开放标题/周期/模板编辑与删除（zeus DELETE 是硬删，需单独设计
  确认与审计）；不做目标执行历史/成本明细的第二套聚合。

## 9. Tier0 org M4 F4.2：经验候选与 SOP 页（2026-11-19）

依据 bayjf `Tier0-组织层五缺口落地方案-2026-11-17.md` §M4。zeus 已落 F4.2
的候选派生（任务结算后由确定性规则生成）、人审提升与 SOP 目录
（`GET /api/v1/org/experience`、`POST /api/v1/org/experience/:id/promote`、
`GET /api/v1/org/sops`）；本页只做控制台侧的人审入口与只读目录，不建第二套
候选规则、SOP 目录或本地缓存。

- 页面：`/app/org/experience`（owner/operator 可读，`canViewOrg`）。候选表列为
  标题/详情、组织、来源任务、目标技能、类型（failure-avoidance|success-recipe）、
  状态（pending|promoted）、创建/提升时间；SOP 目录按 skillId 展示静态步骤
  （order/tool/requiredGrade/humanCheckpoint/outputs）和已提升 advisory。
- 权限：提升是 owner-only 人审闸门（`canPromoteExperience`）；operator 可读候选
  与目录，但 POST 返回 403。候选未提升前不改变 SOP，避免一次坏任务直接“教会”
  组织错误经验。
- 上游：`ZeusUpstream.listExperienceCandidates(organizationId?)` →
  `GET /api/v1/org/experience?organizationId=`；`promoteExperience(id, skillId?)` →
  `POST /api/v1/org/experience/:id/promote`（body 可省略 skillId，默认候选自带
  skill）；`listSops(organizationId?, skillId?)` → `GET /api/v1/org/sops`。Bearer
  与 fail-closed 沿用 `callJson` 既有模式。
- 服务端：`src/server/org-experience-service.ts` 的 `loadOrgExperience` 并行三路
  fan-out（candidates / sops / organizations）；`parsePromoteExperienceInput`
  只校验 body 为对象、`skillId` 为可选字符串（空串/空白视为未指定）并 trim。
  候选是否存在、目标技能是否在目录、提升后的状态仍由 zeus 决定，4xx 原样透传。
- 失败语义：zeus 不可达 → 503 `UPSTREAM_UNAVAILABLE`，页面 fail-closed 不展示
  过期数据；提升失败时按钮旁 `role="alert"` 显示上游 message。
- 测试：`tests/org-experience-service.test.ts` 9 例（真实 HTTP fake zeus：
  read model 三路 fan-out、organizationId 透传/省略、skillId 过滤、promote
  显式/省略 skillId、上游 404 透传、body 校验）。
- 不做：控制台不做候选编辑/删除/批量提升；候选只由 zeus 任务结算派生，控制台
  不提供伪造候选的入口。

## 10. Tier0 org F2.1：组织建模页（owner-only 写，2026-11-19）

依据 bayjf `Tier0-组织层五缺口落地方案-2026-11-17.md` §M2 F2.1。zeus 已有
组织/部门/岗位创建与 agent 绑定路由；本页把此前只能走 curl 的结构性写入收进
控制台，仍由 zeus 拥有 id、父级存在性、冲突与校验语义。

- 页面：`/app/org/manage`（owner-only，`canManageOrg`）。operator 可打开页面但只
  看到「仅 owner 可写」提示；`/app/org` 的组织建模入口仅 owner 可见。
- 表单：创建组织（name、可选 id、scaleTier single|small|team|division|enterprise、
  可选 parentId、concurrencyLimit 1..8）；创建部门（organizationId、name、mission、
  可选 parentId）；创建岗位（organizationId、departmentId、name、可选
  responsibilities/requiredSkills/allowedTools 逗号分隔、decisionScope D0–D3）；
  岗位表逐行绑定 / 换绑 agent。成功后整页 reload，不做本地合并。
- BFF：`POST /api/org/manage/organizations`、
  `POST /api/org/manage/departments`、
  `POST /api/org/manage/positions`、
  `POST /api/org/manage/positions/:id/assign-agent`。四个端点都先过
  `canManageOrg`，未登录 401、operator 403。
- 服务端：`src/server/org-manage-service.ts` 的 `loadOrgManageSnapshot` 并行三路
  fan-out（organizations / departments / positions）；四个 parse 函数只校验
  body 形状与枚举/数值边界，不替 zeus 判断父级存在或 id 冲突。动态段 `:id` 先
  `decodeURIComponent` 再交给上游，避免 `pos:xxx` 被双重编码。
- 上游：`createOrganization` → `POST /api/v1/org/organizations`；
  `createDepartment` → `POST /api/v1/org/departments`；
  `createPosition` → `POST /api/v1/org/positions`；
  `assignAgent` → `POST /api/v1/org/positions/:id/assign-agent` body `{agentId}`。
  4xx 原样透传，页面 fail-closed。
- 测试：`tests/org-manage-service.test.ts` 10 例（真实 HTTP fake zeus：
  read model 三路 fan-out、组织/部门/岗位创建路径与 body、绑定 agent 路径、
  上游 400 透传、scaleTier/concurrencyLimit 边界、部门必填、岗位数组归一化与
  决策档、agentId 必填）。
- 不做：部门/岗位编辑与删除、agent 解绑、credentialRefs 表单、组织树拖拽；
  这些仍由 zeus API 或后续单独设计承接。
