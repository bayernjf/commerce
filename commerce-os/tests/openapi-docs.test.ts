import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/server.js';
import { setupHarness, teardownHarness, type TestHarness } from './helpers/harness.js';

const OPENAPI_PATH = fileURLToPath(new URL('../openapi.yaml', import.meta.url));

describe('OpenAPI docs surface', () => {
  let h: TestHarness;
  let app: ReturnType<typeof createApp>;

  beforeEach(async () => {
    h = await setupHarness();
    app = createApp({ services: h.services, docsEnabled: true, openApiPath: OPENAPI_PATH });
  });
  afterEach(async () => teardownHarness(h));

  it('serves the checked-in contract as JSON with the system and business paths', async () => {
    const res = await app.request('/openapi.json');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    const spec = (await res.json()) as {
      openapi: string;
      info: { title: string };
      paths: Record<string, unknown>;
    };
    expect(spec.openapi).toBe('3.1.0');
    expect(spec.info.title).toBe('commerce-os');
    expect(spec.paths).toHaveProperty('/healthz');
    expect(spec.paths).toHaveProperty('/metrics');
    expect(spec.paths).toHaveProperty('/api/v1/storefront/catalog');
    expect(spec.paths).toHaveProperty('/api/v1/products');
  });

  it('serves a self-contained Swagger UI page with local assets', async () => {
    const res = await app.request('/docs');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    const html = await res.text();
    expect(html).toContain('<title>commerce-os API</title>');
    expect(html).toContain('SwaggerUIBundle');
    expect(html).toContain("url: '/openapi.json'");
    expect(html).toContain('/swagger-ui/swagger-ui.css');
    expect(html).not.toMatch(/https?:\/\//);

    const asset = await app.request('/swagger-ui/swagger-ui.css');
    expect(asset.status).toBe(200);
    expect(asset.headers.get('content-type')).toContain('text/css');
    expect(await asset.text()).toContain('.swagger-ui');
  });

  it('keeps docs outside the ops guard while /api/v1 still requires it', async () => {
    const secured = createApp({
      serviceIdentityVerifyKey: 'test-verify-key-that-is-long-enough-0123456789',
      services: h.services,
      docsEnabled: true,
      openApiPath: OPENAPI_PATH,
    });
    expect((await secured.request('/docs')).status).toBe(200);
    expect((await secured.request('/openapi.json')).status).toBe(200);
    expect((await secured.request('/swagger-ui/swagger-ui.css')).status).toBe(200);
    expect((await secured.request('/api/v1/products')).status).toBe(401);
  });

  it('does not expose docs when the explicit switch is off', async () => {
    const closed = createApp({ services: h.services });
    expect((await closed.request('/docs')).status).toBe(404);
    expect((await closed.request('/openapi.json')).status).toBe(404);
    expect((await closed.request('/swagger-ui/swagger-ui.css')).status).toBe(404);
  });
});
