import { afterEach, describe, expect, it, vi } from 'vitest';
import { UpstreamError } from '../src/server/upstream/http.js';
import { ServiceCredentialProvider } from '../src/server/upstream/service-credential-provider.js';
import { ZeusUpstream } from '../src/server/upstream/zeus.js';

const HUB = 'http://127.0.0.1:8791';
const PROJECT_TOKEN = 'project-token';

function stubFetch(handler: (url: URL, init: RequestInit) => Response): void {
  vi.stubGlobal('fetch', async (input: URL | string, init: RequestInit = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.toString());
    return handler(url, init);
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('service credential provider', () => {
  it('pulls once and caches within the refresh window', async () => {
    let calls = 0;
    stubFetch((url, init) => {
      calls += 1;
      expect(url.pathname).toBe('/pub/v1/service-credentials');
      expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ${PROJECT_TOKEN}`);
      return new Response(
        JSON.stringify({ credential: 'jwt-1', expires_in: 900, grants: [] }),
        { status: 200 },
      );
    });
    const provider = new ServiceCredentialProvider({ hubUrl: HUB, projectToken: PROJECT_TOKEN });
    expect(await provider.getToken()).toBe('jwt-1');
    expect(await provider.getToken()).toBe('jwt-1');
    expect(calls).toBe(1);
  });

  it('fails closed when model-hub returns no credential', async () => {
    stubFetch(() => new Response(JSON.stringify({ credential: null, expires_in: null, grants: [] }), { status: 200 }));
    const provider = new ServiceCredentialProvider({ hubUrl: HUB, projectToken: PROJECT_TOKEN });
    await expect(provider.getToken()).rejects.toThrow(UpstreamError);
  });
});

describe('zeus upstream with a rotating credential', () => {
  it('presents the provider token on every call', async () => {
    const provider = { getToken: async () => 'rotated-jwt' };
    let seenAuth: string | undefined;
    stubFetch((_url, init) => {
      seenAuth = (init.headers as Record<string, string>).Authorization;
      return new Response(JSON.stringify({ decisions: [] }), { status: 200 });
    });
    const api = new ZeusUpstream('http://127.0.0.1:3020', provider);
    await api.listDecisions();
    expect(seenAuth).toBe('Bearer rotated-jwt');
  });
});
