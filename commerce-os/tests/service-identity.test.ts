import { createHmac } from 'node:crypto';
import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/server.js';
import {
  authorizeServiceCredential,
  type ServiceIdentityClaims,
  verifyServiceCredential,
} from '../src/auth/service-identity.js';
import { setupHarness, teardownHarness, type TestHarness } from './helpers/harness.js';

const KEY = 'test-verify-key-that-is-long-enough-0123456789';

function b64url(input: Buffer): string {
  return input.toString('base64url');
}

function sign(header: object, payload: object): string {
  const h = b64url(Buffer.from(JSON.stringify(header)));
  const p = b64url(Buffer.from(JSON.stringify(payload)));
  const sig = createHmac('sha256', KEY).update(`${h}.${p}`).digest();
  return `${h}.${p}.${b64url(sig)}`;
}

function jwt(scope: string[], overrides: Partial<ServiceIdentityClaims> = {}): string {
  const now = Math.floor(Date.now() / 1000);
  const payload: ServiceIdentityClaims = {
    iss: 'model-hub',
    sub: 'ops-console',
    aud: ['commerce-os'],
    scope,
    iat: now,
    exp: now + 900,
    jti: '8c9e1f2a-0000-4000-8000-000000000001',
    ...overrides,
  };
  return sign({ alg: 'HS256', typ: 'JWT' }, payload);
}

describe('commerce-os service identity verification', () => {
  it('verifies a valid HS256 credential', () => {
    const claims = verifyServiceCredential(KEY, jwt(['commerce-os:products:read']));
    expect(claims).not.toBeNull();
    expect(claims?.sub).toBe('ops-console');
    expect(claims?.aud).toEqual(['commerce-os']);
  });

  it('rejects a credential signed with a different key', () => {
    const forged = jwt(['commerce-os:products:read'], {});
    expect(verifyServiceCredential('another-key-that-is-long-enough-0123456789', forged)).toBeNull();
  });

  it('authorizes only the matching audience and scope', () => {
    const claims = verifyServiceCredential(KEY, jwt(['commerce-os:products:read']))!;
    expect(authorizeServiceCredential(claims, 'commerce-os', 'commerce-os:products:read', Math.floor(Date.now() / 1000))).toBe(true);
    expect(authorizeServiceCredential(claims, 'commerce-os', 'commerce-os:products:write', Math.floor(Date.now() / 1000))).toBe(false);
    expect(authorizeServiceCredential(claims, 'zeus', 'commerce-os:products:read', Math.floor(Date.now() / 1000))).toBe(false);
  });
});

describe('commerce-os /api/v1 service credential guard', () => {
  let h: TestHarness;

  beforeEach(async () => {
    h = await setupHarness();
  });
  afterEach(async () => teardownHarness(h));

  it('accepts a read-scoped credential on a read route', async () => {
    const app = createApp({ services: h.services, serviceIdentityVerifyKey: KEY });
    const res = await app.request('/api/v1/products', {
      headers: { Authorization: `Bearer ${jwt(['commerce-os:products:read'])}` },
    });
    expect(res.status).toBe(200);
  });

  it('rejects a read-scoped credential on a write route', async () => {
    const app = createApp({ services: h.services, serviceIdentityVerifyKey: KEY });
    const res = await app.request('/api/v1/products', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${jwt(['commerce-os:products:read'])}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(401);
  });

  it('rejects an invalid signature', async () => {
    const app = createApp({ services: h.services, serviceIdentityVerifyKey: KEY });
    const forged = `${jwt(['commerce-os:products:read']).slice(0, -1)}X`;
    const res = await app.request('/api/v1/products', {
      headers: { Authorization: `Bearer ${forged}` },
    });
    expect(res.status).toBe(401);
  });
});
