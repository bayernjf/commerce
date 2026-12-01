import { Hono } from 'hono';
import type { AppConfig } from '../config.js';
import type { StorageDriver } from '../storage/driver.js';
import { migrationStatus } from '../storage/migrate.js';

export interface HealthAppDeps {
  driver: StorageDriver;
  config: AppConfig;
  providerName: string;
  version: string;
  startedAt?: number;
}

interface Check {
  ok: boolean;
  detail?: string;
}

/**
 * Liveness is process-only; readiness checks the database, migration state
 * and search-provider credentials. `/healthz` is readiness so existing probes
 * fail closed when a dependency is missing; `/livez` is the liveness probe.
 */
export function createHealthApp(deps: HealthAppDeps): Hono {
  const app = new Hono();
  const startedAt = deps.startedAt ?? Date.now();

  app.get('/livez', (c) =>
    c.json({
      ok: true,
      status: 'live',
      version: deps.version,
      uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
    }),
  );

  app.get('/healthz', async (c) => {
    const checks: { database: Check; migrations: Check; search: Check } = {
      database: { ok: false },
      migrations: { ok: false },
      search: { ok: true },
    };
    let dbDialect = deps.driver.dialect;
    let applied: string[] = [];
    let pending: string[] = [];
    try {
      await deps.driver.get('SELECT 1 AS ok');
      dbDialect = deps.driver.dialect;
      checks.database = { ok: true };
      const status = await migrationStatus(deps.driver);
      applied = status.applied;
      pending = status.pending;
      checks.migrations =
        pending.length === 0
          ? { ok: true }
          : { ok: false, detail: `${pending.length} migration(s) pending` };
    } catch {
      checks.database = { ok: false, detail: 'database query failed' };
    }
    if (deps.config.searchMode === 'online') {
      checks.search =
        deps.config.searchBaseUrl && deps.config.searchApiKey
          ? { ok: true }
          : { ok: false, detail: 'GROWTH_SEARCH_BASE_URL/API_KEY missing' };
    }
    const ok = Object.values(checks).every((check) => check.ok);
    return c.json(
      {
        ok,
        status: ok ? 'ready' : 'degraded',
        version: deps.version,
        uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
        checks,
        db: { dialect: dbDialect },
        searchMode: deps.config.searchMode,
        provider: deps.providerName,
        migrations: { applied: applied.length, pending },
      },
      ok ? 200 : 503,
    );
  });

  app.get('/readyz', async () => {
    const res = await app.request('/healthz');
    return new Response(res.body, { status: res.status, headers: res.headers });
  });

  return app;
}
