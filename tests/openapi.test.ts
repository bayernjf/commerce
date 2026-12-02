import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { buildOpenApi } from '../src/api/openapi.js';

function app(): Hono {
  const child = new Hono();
  child.get('/api/v1/research/topics', (c) => c.json({ items: [], nextCursor: null }));
  child.get('/api/v1/research/topics/:id', (c) => c.json({ id: c.req.param('id') }));
  child.post('/api/v1/research/topics', (c) => c.json({}, 201));
  child.get('/healthz', (c) => c.json({ ok: true }));
  const root = new Hono();
  root.route('/', child);
  root.get('/openapi.json', (c) => c.json({}));
  return root;
}

describe('OpenAPI contract builder', () => {
  it('covers every registered /api/v1 route with params, security and responses', () => {
    const spec = buildOpenApi(app().routes, { version: 'test', serverUrl: 'http://localhost:8788' }) as {
      openapi: string;
      paths: Record<string, Record<string, {
        tags: string[];
        security: unknown[];
        parameters?: Array<{ name: string; in: string }>;
        requestBody?: unknown;
        responses: Record<string, unknown>;
      }>>;
    };
    expect(spec.openapi).toBe('3.1.0');
    expect(Object.keys(spec.paths).sort()).toEqual([
      '/api/v1/research/topics',
      '/api/v1/research/topics/{id}',
      '/healthz',
    ]);
    expect(spec.paths['/api/v1/research/topics']!.get!.security).toEqual([{ bearerAuth: [] }]);
    expect(spec.paths['/api/v1/research/topics/{id}']!.get!.parameters).toEqual([
      { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
    ]);
    expect(spec.paths['/api/v1/research/topics']!.post!.requestBody).toBeDefined();
    expect(spec.paths['/api/v1/research/topics']!.get!.responses['400']).toBeDefined();
    expect(spec.paths['/healthz']!.get!.security).toBeUndefined();
  });
});
