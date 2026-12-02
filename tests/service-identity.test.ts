import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createMcpApp } from '../src/api/mcp-http.js';
import {
  authorizeServiceCredential,
  type ServiceIdentityClaims,
  verifyServiceCredential,
} from '../src/auth/service-identity.js';

const KEY = 'test-verify-key-that-is-long-enough-0123456789';

function b64url(input: Buffer): string {
  return input.toString('base64url');
}

function jwt(scope: string[], overrides: Partial<ServiceIdentityClaims> = {}): string {
  const now = Math.floor(Date.now() / 1000);
  const payload: ServiceIdentityClaims = {
    iss: 'model-hub',
    sub: 'zeus',
    aud: ['growth-os'],
    scope,
    iat: now,
    exp: now + 900,
    jti: '8c9e1f2a-0000-4000-8000-000000000002',
    ...overrides,
  };
  const h = b64url(Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const p = b64url(Buffer.from(JSON.stringify(payload)));
  const sig = createHmac('sha256', KEY).update(`${h}.${p}`).digest();
  return `${h}.${p}.${b64url(sig)}`;
}

describe('growth-os service identity verification', () => {
  it('verifies a valid credential and authorizes mcp:read', () => {
    const claims = verifyServiceCredential(KEY, jwt(['growth-os:mcp:read']))!;
    expect(claims.sub).toBe('zeus');
    expect(authorizeServiceCredential(claims, 'growth-os', 'growth-os:mcp:read', Math.floor(Date.now() / 1000))).toBe(true);
    expect(authorizeServiceCredential(claims, 'growth-os', 'growth-os:mcp:write', Math.floor(Date.now() / 1000))).toBe(false);
  });

  it('rejects a wrong-key signature', () => {
    expect(verifyServiceCredential('another-key-that-is-long-enough-0123456789', jwt(['growth-os:mcp:read']))).toBeNull();
  });
});

describe('growth-os /mcp service credential guard', () => {
  const service = { listDueFollowups: async () => [] } as never;

  it('accepts a mcp:read credential', async () => {
    const app = createMcpApp({ service, serviceIdentityVerifyKey: KEY });
    const res = await app.request('/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${jwt(['growth-os:mcp:read'])}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
    });
    expect(res.status).toBe(200);
  });

  it('rejects a credential without mcp:read', async () => {
    const app = createMcpApp({ service, serviceIdentityVerifyKey: KEY });
    const res = await app.request('/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${jwt(['growth-os:other:read'])}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
    });
    expect(res.status).toBe(401);
  });

  it('still accepts the operator token', async () => {
    const app = createMcpApp({ service, mcpToken: 'tok', serviceIdentityVerifyKey: KEY });
    const res = await app.request('/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: 'Bearer tok' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
    });
    expect(res.status).toBe(200);
  });
});
