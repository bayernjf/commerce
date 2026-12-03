// Server-side API client (SF-10). Runs only in Astro SSR; the browser never
// sees COMMERCE_API_BASE_URL or any ops token (token 复用家族体系 = SSR 端注入).
//
// Results are a discriminated union so a transport/HTTP failure can never be
// rendered as an empty catalog or a removed product (CO-01).
const API_BASE = process.env.COMMERCE_API_BASE_URL ?? 'http://127.0.0.1:8787';

export interface CatalogSku {
  id: string;
  skuCode: string;
  price: number;
  currency: string;
  specs: Record<string, unknown>;
}

export interface CatalogItem {
  productId: string;
  title: string;
  skus: CatalogSku[];
  listedAt: string;
}

export interface StorefrontApiError {
  kind: 'not-found' | 'unavailable';
  status: number;
  message: string;
}

export type ApiResult<T> = { ok: true; data: T } | { ok: false; error: StorefrontApiError };

function failure(kind: StorefrontApiError['kind'], status: number, message: string): ApiResult<never> {
  return { ok: false, error: { kind, status, message } };
}

async function request<T>(path: string): Promise<ApiResult<T>> {
  try {
    const res = await fetch(`${API_BASE}${path}`, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) {
      const kind = res.status === 404 ? 'not-found' : 'unavailable';
      return failure(kind, res.status, res.status === 404 ? '未找到请求的内容' : '服务暂时不可用');
    }
    return { ok: true, data: (await res.json()) as T };
  } catch {
    return failure('unavailable', 0, '无法连接商店服务');
  }
}

export async function fetchCatalog(): Promise<ApiResult<CatalogItem[]>> {
  const result = await request<{ catalog?: CatalogItem[] }>('/api/v1/storefront/catalog');
  if (!result.ok) return result;
  return { ok: true, data: result.data.catalog ?? [] };
}

export async function fetchCatalogItem(id: string): Promise<ApiResult<CatalogItem>> {
  const result = await request<{ item?: CatalogItem }>(`/api/v1/storefront/catalog/${encodeURIComponent(id)}`);
  if (!result.ok) return result;
  if (!result.data.item) {
    return failure('not-found', 404, '商品不存在或已下架');
  }
  return { ok: true, data: result.data.item };
}

export function formatPrice(price: number, currency: string): string {
  return new Intl.NumberFormat('zh-CN', { style: 'currency', currency, minimumFractionDigits: 2 }).format(price);
}

export function lowestPrice(item: CatalogItem): number {
  return item.skus.reduce((min, s) => Math.min(min, s.price), Number.POSITIVE_INFINITY);
}
