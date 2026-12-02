import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createResearchApp } from '../src/api/research-http.js';
import { createSearchProvider } from '../src/research/provider/registry.js';
import { ResearchRepository } from '../src/research/repository.js';
import { ResearchService } from '../src/research/research-service.js';
import { SqliteDriver } from '../src/storage/sqlite/sqlite-driver.js';
import { migrateUp } from '../src/storage/migrate.js';
import { SIGNAL_TYPES } from '../src/research/types.js';

async function buildApp(options?: { apiToken?: string; mode?: 'offline' | 'online' }) {
  const driver = new SqliteDriver(':memory:');
  await migrateUp(driver);
  const cfg = loadConfig();
  const config = {
    ...cfg,
    searchMode: (options?.mode ?? 'offline') as 'offline' | 'online',
    ...(options?.mode === 'online' ? { searchBaseUrl: undefined, searchApiKey: undefined } : {}),
  };
  const service = new ResearchService({
    repo: new ResearchRepository(driver),
    provider: createSearchProvider(config),
    scoring: config.scoring,
  });
  return createResearchApp({ service, ...(options?.apiToken ? { apiToken: options.apiToken } : {}) });
}

describe('research HTTP API', () => {
  it('creates a topic and runs research, then fetches the report', async () => {
    const app = await buildApp();

    const create = await app.request('/api/v1/research/topics', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Demand for AI CRM', keywords: ['ai crm', 'outreach'], signalTypes: [...SIGNAL_TYPES] }),
    });
    expect(create.status).toBe(201);
    const topic = (await create.json()) as { id: string };

    const run = await app.request('/api/v1/research/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ topicId: topic.id }),
    });
    expect(run.status).toBe(200);
    const result = (await run.json()) as { report: { id: string; mode: string }; signals: unknown[] };
    expect(result.report.mode).toBe('offline');
    expect(result.signals.length).toBeGreaterThan(0);

    const report = await app.request(`/api/v1/research/reports/${result.report.id}`);
    expect(report.status).toBe(200);
  });

  it('rejects invalid topic with 400', async () => {
    const app = await buildApp();
    const res = await app.request('/api/v1/research/topics', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '', keywords: [] }),
    });
    expect(res.status).toBe(400);
  });

  it('requires a bearer token when configured', async () => {
    const app = await buildApp({ apiToken: 'secret' });
    const noToken = await app.request('/api/v1/research/topics', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 't', keywords: ['x'] }),
    });
    expect(noToken.status).toBe(401);

    const ok = await app.request('/api/v1/research/topics', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer secret' },
      body: JSON.stringify({ title: 't', keywords: ['x'] }),
    });
    expect(ok.status).toBe(201);
  });

  it('returns 422 when online mode has no credentials', async () => {
    const app = await buildApp({ mode: 'online' });
    const create = await app.request('/api/v1/research/topics', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 't', keywords: ['ai crm'] }),
    });
    const topic = (await create.json()) as { id: string };
    const run = await app.request('/api/v1/research/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ topicId: topic.id }),
    });
    expect(run.status).toBe(422);
    expect((await run.json()) as { code: string }).toMatchObject({ code: 'CREDENTIAL_MISSING' });
  });

  it('paginates topic lists with an opaque cursor instead of returning everything', async () => {
    const app = await buildApp();
    for (const title of ['one', 'two', 'three']) {
      await app.request('/api/v1/research/topics', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, keywords: ['ai'] }),
      });
    }
    const first = await app.request('/api/v1/research/topics?limit=2');
    expect(first.status).toBe(200);
    const firstPage = (await first.json()) as { items: unknown[]; nextCursor: string | null };
    expect(firstPage.items.length).toBe(2);
    expect(firstPage.nextCursor).toBeTruthy();
    const second = await app.request(
      `/api/v1/research/topics?limit=2&cursor=${encodeURIComponent(firstPage.nextCursor!)}`,
    );
    const secondPage = (await second.json()) as { items: unknown[]; nextCursor: string | null };
    expect(secondPage.items.length).toBe(1);
    expect(secondPage.nextCursor).toBeNull();

    const bad = await app.request('/api/v1/research/topics?limit=0');
    expect(bad.status).toBe(400);
    const badCursor = await app.request('/api/v1/research/topics?cursor=not-a-cursor');
    expect(badCursor.status).toBe(400);
  });

  it('lists insights waiting for review', async () => {
    const app = await buildApp();
    const create = await app.request('/api/v1/research/topics', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Demand', keywords: ['ai crm'], signalTypes: [...SIGNAL_TYPES] }),
    });
    const topic = (await create.json()) as { id: string };
    await app.request('/api/v1/research/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ topicId: topic.id }),
    });
    const res = await app.request('/api/v1/research/insights?status=pending_review');
    expect(res.status).toBe(200);
    const page = (await res.json()) as { items: Array<{ status: string }>; nextCursor: null };
    expect(page.items.length).toBeGreaterThan(0);
    expect(page.items.every((i) => i.status === 'pending_review')).toBe(true);
  });

  it('answers 400 VALIDATION_FAILED for a malformed JSON body (2026-11-02 review P2-6)', async () => {
    const app = await buildApp();
    const res = await app.request('/api/v1/research/topics', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"title": malformed',
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as Record<string, unknown>;
    // A client error, and still leak-free: no SyntaxError text, no driver details.
    expect(body).toEqual({
      code: 'VALIDATION_FAILED',
      message: 'request body must be valid JSON',
      retryable: false,
    });
    expect(JSON.stringify(body)).not.toContain('Unexpected token');
  });
});
