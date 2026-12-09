import { createHmac } from 'node:crypto';
import type { ServiceIdentityClaims } from '../../src/auth/service-identity.js';

/** Deterministic HS256 key shared by service-identity tests. */
export const TEST_VERIFY_KEY = 'test-verify-key-that-is-long-enough-0123456789';

function b64url(input: Buffer): string {
  return input.toString('base64url');
}

/** Mint a model-hub-shaped credential for tests only. */
export function signTestCredential(
  scope: string[],
  overrides: Partial<ServiceIdentityClaims> = {},
): string {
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
  const h = b64url(Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const p = b64url(Buffer.from(JSON.stringify(payload)));
  const sig = createHmac('sha256', TEST_VERIFY_KEY).update(`${h}.${p}`).digest();
  return `${h}.${p}.${b64url(sig)}`;
}
