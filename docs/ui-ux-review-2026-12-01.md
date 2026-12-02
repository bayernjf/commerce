# growth-os 接口/运营 UX 评审（2026-12-01）

> 范围：`src/api/*`、`src/serve.ts`、README 的 curl 工作流。growth-os 没有自定义图形界面；本次“UI/UX”指面向开发者/运营者的 HTTP API 与文档体验。
> 方法：`ui-ux-pro-max`（反馈/错误/可发现性）、`redesign-existing-projects`（内容真实性与状态）。
> 边界：未启动服务做真实 API 调用；结论来自路由、错误 envelope 与 README。

## 结论

growth-os 是“API-first + 人工评审”的业务系统，当前没有前端。接口本身有 fail-closed 鉴权、统一错误结构、健康检查与 Prometheus `/metrics`，适合作为后端；但从“运营者界面”角度看，缺口是**没有可视化工作面、没有 OpenAPI/分页约定、错误与下一步动作主要靠 README**。在自建前端之前，不建议为了“有 UI”而仓促做页面；先把 API 契约和运营脚本补齐。

## 发现

| 编号 | 优先级 | 问题 | 证据 | 影响 | 建议 | 验收 |
|---|---|---|---|---|---|---|
| GO-01 | P2 | 无 OpenAPI/机器可读契约 | README 用 curl 示例描述 `/api/v1/research/*`、CRM、outreach、match、sales 等路由；无 `openapi.json`/类型导出 | 前端/集成方需读源码拼请求；字段与错误码易漂移 | 生成 OpenAPI 3.1（可从 Hono 路由/zod 推导或手写）；在 README 链接；CI 校验示例与 schema | 每个 `/api/v1` 路由有 schema；Swagger UI 可浏览 |
| GO-02 | P2 | 列表接口无分页/过滤约定 | `GET /api/v1/research/topics` 等直接返回全量；未见 `limit/cursor` | 数据增长后响应膨胀；前端无法做分页 | 统一 `limit`/`cursor`（或 `page`）与 `nextCursor`；默认上限 50；列表返回 `{items,nextCursor}` | 任意列表接口支持分页；超过上限返回明确 `nextCursor` |
| GO-03 | P2 | `healthz` 只有 `{ok:true}` | `research-http.ts` `app.get('/healthz', c => c.json({ok:true}))`；serve 装配多个子 app | 运维无法从健康检查判断数据库/迁移/搜索 provider 状态 | 增加 `{ok, version, db, migrations, searchMode}`；区分 liveness/readiness | `/healthz` 返回版本与依赖状态；失败时 503 |
| GO-04 | P2 | 人工评审闭环缺少运营视图 | insights 需 `POST /review` confirm/reject；报告需按 id 取；无待审列表页面/CLI | 运营者需手写 curl 或在数据库里找 id；易漏审 | 提供 `growth-os review` CLI（列出 pending、确认/拒绝、导出报告）或最小只读页面；先 CLI | 运营者不用 curl 完成“查看待审→确认→取报告” |
| GO-05 | P2 | 错误 envelope 有 code/message/retryable，但文档未列全量错误码 | `growthOnError` 统一输出；README 未给错误码表 | 集成方无法按 code 做分支；`retryable` 语义不清 | 在 OpenAPI/README 列错误码、HTTP 状态、retryable、修复动作 | 错误码表覆盖 400/401/404/409/422/5xx |
| GO-06 | P2 | 首次运行门槛在 README，缺少一键 smoke | README 有 `npm run migrate:up`、`npm start`、curl 示例；无 `npm run smoke` | 新环境验证链路需手动多步 | 增加 `npm run smoke`：启动/健康/建 topic/跑离线 research/取报告；输出每步结果 | 一条命令完成离线闭环；失败定位到步骤 |

## 正面证据

- 所有 `/api/v1/*` 路由统一 Bearer 鉴权，`GROWTH_API_TOKEN` 缺失即拒绝启动（fail-closed）。
- 错误 envelope 统一 `{code,message,retryable}`，并区分 400/401/422 等。
- `/metrics` 独立于 Bearer guard，供 Prometheus 抓取；已有 Grafana 总览面板。
- README 明确“read-only、人工评审、不自动发送”的边界，降低误用。
- 离线 fixtures 默认，在线搜索 fail-closed（缺 key 返回 422，不静默降级）。

## 建议实施顺序

1. **GO-01 OpenAPI**：所有后续前端/CLI 的地基。
2. **GO-04 评审 CLI**：在无前端时先给运营者一个工作面。
3. **GO-02/GO-03 分页与健康**：数据增长与运维必需。
4. **GO-05/GO-06 错误表与 smoke**：集成与首次运行体验。

## 待确认

- growth-os 是否计划自建前端？若近期不做，GO-04 用 CLI 而不是仓促做页面。
- 列表数据规模预计多少？若长期 <100 条，分页可降为 P3，但仍建议预留协议。

## 修复记录（2026-12-02）

| 编号 | 状态 | 实现 | 验收证据 |
|---|---|---|---|
| GO-01 | 完成 | 新增 `GET /openapi.json`，由 Hono `app.routes` 运行时生成 OpenAPI 3.1；`GET /docs` 提供无 CDN 的自包含 OpenAPI 浏览器（搜索、参数/请求体/响应表、Bearer 试调）。CRM/sales/outreach/match 的 Contact、Lead、Quote、Order、Campaign、BuyerDemand、SupplierOffer、Match 等核心资源均有字段级 item/Page/Input schema；列表 operation 声明 `limit`/`cursor`。 | `tests/openapi.test.ts` 断言 `ContactPage.items → Contact`、`TopicPage`、`TopicInput`、分页参数；`swaggerHtml()` 含 `/openapi.json` 且无 `unpkg.com`/`http(s)://` |
| GO-02 | 完成 | 新增 `src/util/page.ts` 与 `src/api/pagination.ts`；`pageClause()` 生成 SQL `LIMIT/OFFSET`，所有 repository list 方法接 `PageQuery`，service/API 全链路透传；`sendPageFromQuery` 多取一行判断下一页。默认 50、上限 200，游标为不透明 base64 offset。 | `tests/crm-http.test.ts` 建 3 个 contact，`limit=2` 返回 2+1 且第二页 `nextCursor:null`；全量 242 测试通过；typecheck/lint/build 通过 |
| GO-03 | 完成 | 新增 `createHealthApp`：`/livez` 仅进程存活；`/healthz` 与 `/readyz` 检查数据库、迁移 pending、search 凭据，返回 version/uptime/db/searchMode/provider；未就绪 503 且 `ok:false`；健康端点无 Bearer guard | `tests/health-http.test.ts` 覆盖 ready、数据库关闭后 503、online 缺凭据 503；smoke 首次请求即拿到 version/db/search |
| GO-04 | 完成 | 新增 `src/cli/review.ts` 与 `npm run review`：list（默认 pending_review，支持 status/topic/limit）、topics、confirm、reject、report（`--out` 保存 markdown）、`--json`；token 缺失给出明确提示，usage exit 2、API exit 1 | 真实启动 18888 服务后，CLI 完成 topics/list/confirm 后 confirmed 列表、report 写入 `/tmp/gos-review/report.md`；无 token 时提示 `GROWTH_API_TOKEN is required` |
| GO-05 | 完成 | 新增 `GET /api/v1/research/insights?status=&topicId=` 与 `/topics/:id/reports`；README 增加完整错误码表（400/401/404/409/422/503/500）与 retryable/修复动作；OpenAPI 声明 Error/ProblemDetails | README 错误表覆盖全部 `GrowthErrorCode` + middleware 401；OpenAPI 每个 operation 引用统一错误响应 |
| GO-06 | 完成 | 新增 `scripts/smoke.mjs` 与 `npm run smoke`：自动 build、空闲端口、临时 sqlite、健康、建 topic、离线 run、取 report、评审 insight、校验 OpenAPI；结束清理进程与临时目录 | 实跑输出 6 步全绿：health、topic、3 signals/2 insights、report 1116 chars、insight confirmed、63 paths |

验证结果：

- `npm run check:migrations`：15 对 sqlite/postgres 迁移一致。
- `npm run typecheck`、`npm run lint`：通过。
- `npm test`：39 个测试文件、242 个测试通过。
- `npm run smoke`：6 步全绿，`smoke: ok`。
- `npm run review --` 在真实服务上完成列表、确认、报告导出。

原保留项清零（2026-12-02）：

- 分页已从服务层内存切片下推到 SQL `LIMIT/OFFSET`，repository → service → API 全链路使用 `PageQuery`；`LocalWatch.listDue` 同步接受 page。
- OpenAPI 非研究核心资源已补字段级 item/Page/Input schema，列表 operation 声明 `limit`/`cursor`。
- `/docs` 改为自包含 HTML/JS 浏览器，不再依赖 unpkg 或其他 CDN；直接 fetch 同源 `/openapi.json`。
- `review list`/`review topics` 自动跟随 `nextCursor`，上限 20 页或约 1000 行；达到上限时保留 nextCursor 并提示缩小过滤或提高 `--limit`。`tests/review-cli.test.ts` 覆盖自动翻页与上限截断。

验证补充：

- `npm run typecheck`、`npm run lint`、`npm run build` 通过。
- `npm test`：39 文件 / 242 测试通过。
- `npm run smoke`：重跑确认 OpenAPI paths 与健康链路未回归。
