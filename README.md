# commerce

Commerce operations and growth application: **market research, demand discovery,
prospecting, CRM and outreach**, plus the operations console. It is an L3
business system in the Tier0 portfolio, orchestrated by the `zeus` kernel;
`commerce-os` and `ops-console` are its npm workspaces.

The repo hosts two planes: the **research plane** (G1 read-only loop) and the
**execution plane** (absorbed from `growth-agent` on 2026-12-03, at
`src/execution/`). See "Execution plane" below.

## Scope by milestone

| Milestone | Scope | Status |
|---|---|---|
| **G1** | Read-only research: signal engine (collect → dedupe → score → cluster) + human-reviewed insights + versioned reports | ✅ this build |
| G2 | Lead mining and local CRM (lead/contact state machine, follow-ups) | planned |
| G3 | Email outreach, gated by zeus (default D2 human approval; no send without sign-off) | planned |
| G4 | Operations hardening (real credentials, hosted persistence, remote) | external-blocked |

Explicitly **not** in scope: shopping / ticketing / payments (provided by the
`commerce-os` workspace), autonomous sending, self-built models.

## G1 in one loop

```
ResearchTopic ──▶ SearchProvider (offline fixtures | online Tavily-style POST /search)
                      │ read-only
                      ▼
        collect + fingerprint dedupe
                      ▼
        deterministic score (0–100, explainable breakdown)
                      ▼
        cluster need/pain/comparison → insights (pending_review)
                      ▼
        human review (confirm/reject)
                      ▼
        versioned, watermarked ResearchReport
```

- **Read-only**: no login, no third-party writes, no email, no transactions.
- **Offline by default**: deterministic replay of `recordings/search/fixtures.json`,
  so the research loop needs no external search credentials and no network.
- **Fail-closed online**: `GROWTH_SEARCH_MODE=online` without
  `GROWTH_SEARCH_BASE_URL`/`GROWTH_SEARCH_API_KEY` makes a run return HTTP 422,
  never silently offline.
- **Human in the loop**: insights are only candidates; a report never
  auto-sends anything.

## Run

```bash
npm install
npm run build
npm run migrate:up          # creates ./data/growth-os.db (sqlite)
cp .env.example .env        # set GROWTH_API_TOKEN (required; boot is fail-closed)
npm start                   # http://127.0.0.1:3044, GROWTH_SEARCH_MODE=offline

# quick loop (every /api/v1 route requires the bearer token)
TOKEN=<value of GROWTH_API_TOKEN>
curl -X POST localhost:3044/api/v1/research/topics \
  -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"title":"AI CRM demand","keywords":["ai crm","outreach"],"signalTypes":["need","pain","comparison","trend"]}'
curl -X POST localhost:3044/api/v1/research/run \
  -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"topicId":"<topic_id>"}'
```

## Execution plane (absorbed growth-agent)

On 2026-12-03 the `growth-agent` execution side was merged into this repo as a
self-contained sub-namespace `src/execution/` (single migration chain, single
compose). It owns the execution half of the growth loop:

```
GSC/SERP candidates ──▶ zeus D2 human review ──▶ draft + QA gates
                                  ──▶ open a PR (never merge) ──▶ next-day GSC verify
                                                                  ──▶ weekly operating report
```

- **Serve**: `npm run start:exec` → `http://127.0.0.1:3042`; answers `healthz`,
  `metrics`, and the inbound `zeus` / `github` webhooks plus startup self-checks.
- **Batch CLI**: `npm run batch -- <command>` with
  `daily | production | verify | report | packet | demo | health | history | check-config`.
- **GSC auth**: `npm run gsc:auth` (one-time Google Search Console OAuth).
- **Config prefix**: `GA_*` (`GA_PORT` defaults to 8790, `GA_SQLITE_PATH` to
  `./data/growth-agent.db`). Site definitions live in `config/sites/*.json`.

### Publish gate (fail-closed)

The execution publisher never opens a PR unless **both**
`GROWTH_ENABLE_PUBLISH=true` **and** `GA_GITHUB_MODE=online`. The default is
`false`, so the plane is read-only / offline by default.

### Database

The execution plane keeps its own sqlite file (`growth-agent.db`) to avoid
`SQLITE_BUSY` with the research plane, but shares the paired migration chain
`db/migrations/{sqlite,postgres}/` 001–024. Migrations 016–024 are the nine
execution tables (`growth_tasks`, `zeus_webhook`, `gsc_snapshot`,
`github_webhook`, `verify_checks`, `github_ledger_repeatable`, `task_context`,
`webhook_nonces`, `sentiment_snapshot`).

## Deploy (self-hosted)

The image follows the sibling Tier 0 shape (growth-agent / model-hub): multi-stage
Node 22 build, non-root `node` user, SQLite under the `/data` volume, and the paired
migrations applied automatically on boot. `GROWTH_API_TOKEN` is required, so the
server refuses to start without it (fail-closed).

```bash
# sibling file: packages are supplied as Docker build contexts
docker build \
  --build-context zeusclient=../zeus/packages/zeus-client \
  --build-context modelkit=../model-hub/packages/model-kit \
  -t growth-os:local .

# or let compose wire the contexts + env (services: growth-os 8788,
# execution 8790, execution-batch, zeus 8787, db-backup, postgres opt-in)
GROWTH_API_TOKEN=... docker compose up -d --build
```

There is no automatic CD pipeline: publishing the image and deploying it still
requires a target host and registry/SSH credentials. CI only builds the image and
runs a boot smoke (process up + migrations applied).

## Verify

```bash
npm run check:migrations && npm run typecheck && npm run lint && npm test && npm run build
npm run smoke              # end-to-end offline API smoke
```

- sqlite/pg migrations are paired and validated by `scripts/check-migrations.sh`.
- Tests run on in-memory sqlite; postgres is an optional production dependency
  (`pg`) not exercised in local CI.
- `node:sqlite` requires Node 22 with `--experimental-sqlite` (already wired in
  the start/migrate scripts).

## API contract

- `GET /openapi.json` returns the OpenAPI 3.1 document generated from the routes
  Hono actually registers, so it cannot silently drift from the server.
- `GET /docs` renders Swagger UI from that document. The UI page loads its
  assets from unpkg; `/openapi.json` works without network access to the CDN.
- Every `/api/v1/*` operation declares Bearer auth; `/pub/*` callbacks declare
  none (they are HMAC-gated); `/mcp` uses its own token scheme.

### Pagination

All list endpoints return `{ "items": [...], "nextCursor": "..." }`. Pass
`?limit=` (default 50, max 200) and `?cursor=` with the previous `nextCursor`.
`nextCursor` is `null` on the last page. The cursor is opaque base64 JSON; do
not construct it. Invalid limits or cursors return `400 VALIDATION_FAILED`.
Nested event lists follow the same envelope.

### Health and readiness

- `GET /livez` only proves the process is up (`{ok,status,version,uptimeSeconds}`).
- `GET /healthz` is readiness: it checks the database, applied migrations and
  the search-provider credentials. It returns `200` when ready and `503`
  (`ok:false`, `status:"degraded"`) when a dependency is missing. It also
  reports `version`, `db.dialect`, `searchMode`, `provider` and the pending
  migration list. `GET /readyz` is an alias.
- Health endpoints do not require the API token so probes stay simple.

### Operator review CLI

```bash
export GROWTH_URL=http://127.0.0.1:3044
export GROWTH_API_TOKEN=<token>

npm run review -- list                         # pending insights
npm run review -- confirm <insightId>
npm run review -- reject <insightId>
npm run review -- topics
npm run review -- report <reportId> --out report.md
```

`--json` prints raw API JSON. The CLI exits `2` for usage errors, `1` for API
or credential failures, and prints the server's `code/message` without hiding
the HTTP status.

### One-command smoke

`npm run smoke` builds, starts a throwaway sqlite server on a free port, checks
readiness, creates a topic, runs offline research, fetches the report, reviews
one insight and validates the OpenAPI route count. It never touches the
configured database or network search.

### Error codes

Every error uses `{code,message,retryable}`; `details` is optional.

| HTTP | code | retryable | Meaning / next action |
|---|---|---|---|
| 400 | `VALIDATION_FAILED` | false | Malformed JSON, missing field or bad query/cursor. Fix the request; check `/openapi.json`. |
| 401 | `UNAUTHORIZED` | false | Missing/invalid Bearer token or callback signature. Set `GROWTH_API_TOKEN` / `GROWTH_OUTREACH_CALLBACK_SECRET`. |
| 404 | `NOT_FOUND` | false | Unknown id. List first, then retry with a current id. |
| 409 | `CONFLICT` | false | State already exists in the requested form. |
| 409 | `INVALID_TRANSITION` | false | Illegal lead/quote/order transition. Read the resource's events. |
| 422 | `CREDENTIAL_MISSING` | false | Online search selected without base URL/key. Set `GROWTH_SEARCH_BASE_URL` and `GROWTH_SEARCH_API_KEY`, or use offline mode. |
| 503 | `SEARCH_UNAVAILABLE` | true | Search provider failed. Retry after checking the provider. |
| 503 | `DECISION_UNAVAILABLE` | true | zeus approval backend unavailable. Retry after checking zeus. |
| 503 | `MAIL_UNAVAILABLE` | true | SMTP send failed. Retry after checking mail settings. |
| 500 | ProblemDetails (`title/detail/instance`) | maybe | Unhandled server fault; details are logged server-side only. |

## Configuration

See `.env.example`. Every secret is env-only; nothing sensitive is stored in
the database or committed.

### Auth (fail-closed)

`GROWTH_API_TOKEN` is required: the server refuses to boot without it, and
every `/api/v1/*` route then demands `Authorization: Bearer <token>` compared
in constant time (Tier0 review 2026-10-30 H1). The MCP endpoint `/mcp` requires
a service-identity JWT (`SERVICE_IDENTITY_VERIFY_KEY`); when the key is unset
every request is rejected (fail-closed). The legacy `GROWTH_MCP_TOKEN` static
bearer was removed in 2026-12. The boot log prints the active auth posture.

## Layout

```
src/
  research/            types, scoring, collector, insights, report, repository, service
    provider/          SearchProvider port + offline/online/registry
  api/                 Hono HTTP routes
  storage/             driver port + sqlite/postgres (dialect boundary)
  execution/           absorbed growth-agent execution plane (serve + batch CLI + connectors + publisher)
config/sites/          execution site definitions (bayjf-com, job-agent-landing, zeus-landing)
recordings/search/     deterministic offline fixtures
db/migrations/         sqlite + postgres paired migrations (001-024; 016-024 = execution)
tests/                 unit + contract + HTTP tests (execution tests under tests/execution/)
```

See `handoff.md` for live status and `../bayjf/docs/tier0/` for the product
plan, PRD, design and task breakdown (growth-os-*).
