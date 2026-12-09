import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchCatalog, fetchCatalogItem } from '../front/src/lib/api.js';

const item = {
  productId: 'p-1',
  title: '测试商品',
  listedAt: '2026-12-01T00:00:00.000Z',
  skus: [{ id: 's-1', skuCode: 'SKU-1', price: 99, currency: 'CNY', specs: { color: 'black' } }],
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('storefront API result contract', () => {
  it('returns a success result for a healthy catalog', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ catalog: [item] })));
    const result = await fetchCatalog();
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data).toHaveLength(1);
  });

  it('returns unavailable instead of an empty catalog on HTTP failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: 'down' }, 503)));
    const result = await fetchCatalog();
    expect(result).toEqual({
      ok: false,
      error: { kind: 'unavailable', status: 503, message: '服务暂时不可用' },
    });
  });

  it('returns unavailable instead of an empty catalog on network failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
    const result = await fetchCatalog();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatchObject({ kind: 'unavailable', status: 0 });
  });

  it('distinguishes a missing product from an upstream failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: 'not found' }, 404)));
    const missing = await fetchCatalogItem('p-404');
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error.kind).toBe('not-found');

    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: 'down' }, 500)));
    const failed = await fetchCatalogItem('p-500');
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.error.kind).toBe('unavailable');
  });

  it('returns the product item on success', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ item })));
    const result = await fetchCatalogItem('p-1');
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data.productId).toBe('p-1');
  });
});
