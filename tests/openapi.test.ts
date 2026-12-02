import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { buildOpenApi, swaggerHtml } from '../src/api/openapi.js';

function app(): Hono {
  const child = new Hono();
  child.get('/api/v1/research/topics', (c) => c.json({ items: [], nextCursor: null }));
  child.get('/api/v1/research/topics/:id', (c) => c.json({ id: c.req.param('id') }));
  child.get('/api/v1/crm/contacts', (c) => c.json({ items: [], nextCursor: null }));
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
      components: { schemas: Record<string, { properties?: Record<string, unknown> }> };
    };
    expect(spec.openapi).toBe('3.1.0');
    expect(Object.keys(spec.paths).sort()).toEqual([
      '/api/v1/crm/contacts',
      '/api/v1/research/topics',
      '/api/v1/research/topics/{id}',
      '/healthz',
    ]);
    expect(spec.paths['/api/v1/research/topics']!.get!.security).toEqual([{ bearerAuth: [] }]);
    expect(spec.paths['/api/v1/research/topics/{id}']!.get!.parameters).toEqual([
      { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
    ]);
    expect(spec.paths['/api/v1/research/topics']!.get!.parameters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'limit', in: 'query' }),
        expect.objectContaining({ name: 'cursor', in: 'query' }),
      ]),
    );
    expect(spec.paths['/api/v1/research/topics']!.get!.responses['2XX']).toMatchObject({
      content: { 'application/json': { schema: { $ref: '#/components/schemas/TopicPage' } } },
    });
    expect(spec.paths['/api/v1/crm/contacts']!.get!.responses['2XX']).toMatchObject({
      content: { 'application/json': { schema: { $ref: '#/components/schemas/ContactPage' } } },
    });
    expect(spec.components.schemas.ContactPage?.properties?.items).toMatchObject({
      type: 'array',
      items: { $ref: '#/components/schemas/Contact' },
    });
    expect(spec.paths['/api/v1/research/topics']!.post!.requestBody).toMatchObject({
      content: { 'application/json': { schema: { $ref: '#/components/schemas/TopicInput' } } },
    });
    expect(spec.paths['/api/v1/research/topics']!.get!.responses['400']).toBeDefined();
    expect(spec.paths['/healthz']!.get!.security).toBeUndefined();

    const html = swaggerHtml();
    expect(html).toContain('/openapi.json');
    expect(html).not.toContain('unpkg.com');
    expect(html).not.toMatch(/https?:\/\//);
  });
});
