import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { createHealthApp } from '../src/api/health-http.js';
import { loadConfig } from '../src/config.js';
import { SqliteDriver } from '../src/storage/sqlite/sqlite-driver.js';
import { migrateUp } from '../src/storage/migrate.js';

async function buildApp(options?: { online?: boolean; close?: boolean }) {
  const driver = new SqliteDriver(':memory:');
  await migrateUp(driver);
  const config = {
    ...loadConfig(),
    searchMode: options?.online ? ('online' as const) : ('offline' as const),
    searchBaseUrl: undefined,
    searchApiKey: undefined,
  };
  const app = new Hono().route('/', createHealthApp({
    driver,
    config,
    providerName: 'offline',
    version: 'test-version',
    startedAt: Date.now(),
  }));
  if (options?.close) await driver.close();
  return app;
}

describe('health and readiness endpoints', () => {
  it('reports version, database, migrations and search state', async () => {
    const app = await buildApp();
    const res = await app.request('/healthz');
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      status: string;
      version: string;
      checks: { database: { ok: boolean }; migrations: { ok: boolean }; search: { ok: boolean } };
      migrations: { pending: string[] };
    };
    expect(body.ok).toBe(true);
    expect(body.status).toBe('ready');
    expect(body.version).toBe('test-version');
    expect(body.checks).toMatchObject({
      database: { ok: true },
      migrations: { ok: true },
      search: { ok: true },
    });
    expect(body.migrations.pending).toEqual([]);
  });

  it('keeps liveness alive and fails readiness when the database is gone', async () => {
    const app = await buildApp({ close: true });
    const live = await app.request('/livez');
    expect(live.status).toBe(200);
    expect((await live.json()) as { status: string }).toMatchObject({ status: 'live' });
    const ready = await app.request('/healthz');
    expect(ready.status).toBe(503);
    const body = (await ready.json()) as { ok: boolean; checks: { database: { ok: boolean } } };
    expect(body.ok).toBe(false);
    expect(body.checks.database.ok).toBe(false);
  });

  it('fails readiness when online search credentials are missing', async () => {
    const app = await buildApp({ online: true });
    const res = await app.request('/readyz');
    expect(res.status).toBe(503);
    const body = (await res.json()) as { checks: { search: { ok: boolean; detail: string } } };
    expect(body.checks.search.ok).toBe(false);
    expect(body.checks.search.detail).toContain('GROWTH_SEARCH_BASE_URL');
  });
});
