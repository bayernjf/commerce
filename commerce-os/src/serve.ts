import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createApp } from './server.js';
import { createServices } from './services.js';
import { SqliteDriver } from './storage/sqlite/sqlite-driver.js';
import { PostgresDriver } from './storage/postgres/postgres-driver.js';
import { migrateUp } from './storage/migrate.js';
import { ZeusDecisionClient } from './decision/zeus-decision-client.js';
import { ServiceCredentialProvider } from './decision/service-credential-provider.js';
import { LoomContentClient } from './content/loom-content-client.js';
import type { ContentClient } from './content/types.js';
import { createOnlineListingIngest } from './publishing/vlm-listing-ingest.js';
import { createAlertReporter } from './observability/alerts.js';
import { logger } from './observability/logger.js';
import { assertFailClosedBoot } from './util/boot.js';

async function main(): Promise<void> {
  const reporter = createAlertReporter();

  // Any fatal error that escapes the HTTP layer is alerted and exits non-zero
  // so the container restart policy (or orchestrator) takes over.
  process.on('unhandledRejection', (reason) => {
    reporter.report('process_fatal', 'critical', `unhandled rejection: ${String(reason)}`);
    process.exit(1);
  });
  process.on('uncaughtException', (err) => {
    reporter.report('process_fatal', 'critical', `uncaught exception: ${err.message}`);
    process.exit(1);
  });

  // Auth is fail-closed (Tier0 review 2026-10-30 H1): ops routes under
  // /api/v1 are guarded by service-identity credentials, so without a
  // verification key the server must refuse to boot instead of starting wide
  // open. The legacy COMMERCE_API_TOKEN static bearer was removed in 2026-12.
  const serviceIdentityVerifyKey = process.env.SERVICE_IDENTITY_VERIFY_KEY;
  assertFailClosedBoot(serviceIdentityVerifyKey);

  const driverKind = process.env.COMMERCE_DB_DRIVER ?? 'sqlite';
  let dataDir: string | undefined;
  const driver =
    driverKind === 'postgres'
      ? await PostgresDriver.connect(
          process.env.DATABASE_URL ?? (() => {
            throw new Error('DATABASE_URL is required when COMMERCE_DB_DRIVER=postgres');
          })(),
        )
      : (() => {
          const path = process.env.COMMERCE_SQLITE_PATH ?? './data/commerce-os.db';
          if (path !== ':memory:') {
            dataDir = dirname(path);
            mkdirSync(dataDir, { recursive: true });
          }
          return new SqliteDriver(path);
        })();

  const applied = await migrateUp(driver);
  if (applied.length > 0) logger.info('migrations applied', { migrations: applied });

  const zeusBaseUrl = process.env.ZEUS_BASE_URL ?? 'http://127.0.0.1:8080';
  // M3: prefer a rotating service credential from model-hub; fall back to the
  // shared static token while the rollout is dual-run. The static token is
  // removed in M4 once every chain has migrated.
  const decisions =
    process.env.MODEL_HUB_URL && process.env.MODEL_HUB_TOKEN
      ? new ZeusDecisionClient({
          baseUrl: zeusBaseUrl,
          credentialProvider: new ServiceCredentialProvider({
            hubUrl: process.env.MODEL_HUB_URL,
            projectToken: process.env.MODEL_HUB_TOKEN,
          }),
        })
      : new ZeusDecisionClient({
          baseUrl: zeusBaseUrl,
          token: process.env.ZEUS_INTERNAL_TOKEN ?? 'dev-local-token',
        });

  // LOOM_BASE_URL 设了才走真实内容底座；否则用离线桩（不触网）。
  const loomBaseUrl = process.env.LOOM_BASE_URL;
  const content: ContentClient | undefined = loomBaseUrl
    ? new LoomContentClient({
        baseUrl: loomBaseUrl,
        ...(process.env.LOOM_ACTOR_ID ? { actorId: process.env.LOOM_ACTOR_ID } : {}),
        ...(process.env.LOOM_AGENT_KEY ? { agentKey: process.env.LOOM_AGENT_KEY } : {}),
      })
    : undefined;

  // VLM listing ingest (T-M9-01/J1): opt-in via COMMERCE_VLM_ENABLED, and only
  // when model-hub URL + token are present. Otherwise online ingest fails
  // closed and the offline stub remains the default in createServices.
  const ingest = process.env.COMMERCE_VLM_ENABLED === 'true'
    ? createOnlineListingIngest({
        enabled: true,
        ...(process.env.MODEL_HUB_URL ? { hubUrl: process.env.MODEL_HUB_URL } : {}),
        ...(process.env.MODEL_HUB_TOKEN ? { hubToken: process.env.MODEL_HUB_TOKEN } : {}),
        ...(process.env.MODEL_HUB_TEXT_ALIAS ? { textAlias: process.env.MODEL_HUB_TEXT_ALIAS } : {}),
      })
    : undefined;
  const services = createServices(driver, decisions, undefined, content, ingest);

  const webhookSecrets: Record<string, string> = {};
  if (process.env.COMMERCE_WEBHOOK_FAKE_SECRET) {
    webhookSecrets.fake = process.env.COMMERCE_WEBHOOK_FAKE_SECRET;
  }

  const app = createApp({
    serviceIdentityVerifyKey,
    ...(process.env.COMMERCE_STOREFRONT_CART_SECRET
      ? { storefrontCartSecret: process.env.COMMERCE_STOREFRONT_CART_SECRET }
      : {}),
    ...(Object.keys(webhookSecrets).length > 0 ? { webhookSecrets } : {}),
    ...(process.env.COMMERCE_ALLOWED_ORIGINS
      ? { allowedOrigins: process.env.COMMERCE_ALLOWED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean) }
      : {}),
    docsEnabled: process.env.COMMERCE_DOCS_ENABLED === 'true',
    ...(process.env.COMMERCE_OPENAPI_PATH ? { openApiPath: process.env.COMMERCE_OPENAPI_PATH } : {}),
    services,
    reporter,
    ...(dataDir ? { dataDir } : {}),
  });
  const port = Number(process.env.COMMERCE_PORT ?? 8787);
  const host = process.env.COMMERCE_HOST ?? '127.0.0.1';

  // node:http via @hono/node-server (Node runtime).
  const { serve } = await import('@hono/node-server');
  const server = serve({ fetch: app.fetch, port, hostname: host }, (info) => {
    // One-line statement of the current authorization posture so operators
    // can tell from boot logs which guards are active (Tier0 review H1).
    logger.info('auth posture', {
      mode: 'fail-closed',
      opsBearer: 'required on /api/v1/*',
      cartTokens: process.env.COMMERCE_STOREFRONT_CART_SECRET ? 'enabled' : 'disabled',
      webhookProviders: Object.keys(webhookSecrets).sort(),
      allowedOrigins: process.env.COMMERCE_ALLOWED_ORIGINS ?? 'localhost-dev-default',
      docs: process.env.COMMERCE_DOCS_ENABLED === 'true' ? 'enabled' : 'disabled',
    });
    logger.info('commerce-os listening', { host, port: info.port, driver: driver.dialect });
  });

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('shutting down', { signal });
    server.close(() => {
      driver
        .close()
        .then(() => process.exit(0))
        .catch(() => process.exit(1));
    });
    // Safety net if open connections keep the server from closing.
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  logger.error('startup failed', { error: (err as Error).message });
  process.exit(1);
});
