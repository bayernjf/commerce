import { createHmac, timingSafeEqual } from 'node:crypto';

// Service-identity credential verification (mirrors zeus). commerce-os
// verifies HS256 JWTs minted by model-hub locally; the hub does not need to
// be online. Verification order per the M1 contract: signature -> aud -> exp
// -> scope.

export interface ServiceIdentityClaims {
  iss: string;
  sub: string;
  aud: string[];
  scope: string[];
  iat: number;
  exp: number;
  jti: string;
}

function fromBase64url(input: string): Buffer {
  return Buffer.from(input, 'base64url');
}

export function verifyServiceCredential(
  secret: string,
  token: string,
): ServiceIdentityClaims | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const headerPart = parts[0];
  const payloadPart = parts[1];
  const signaturePart = parts[2];
  if (!headerPart || !payloadPart || !signaturePart) return null;

  const signingInput = `${headerPart}.${payloadPart}`;
  const expected = createHmac('sha256', secret).update(signingInput).digest();
  let actual: Buffer;
  try {
    actual = fromBase64url(signaturePart);
  } catch {
    return null;
  }
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return null;
  }

  try {
    const header = JSON.parse(fromBase64url(headerPart).toString('utf8')) as { alg?: unknown };
    if (header.alg !== 'HS256') return null;
    return JSON.parse(fromBase64url(payloadPart).toString('utf8')) as ServiceIdentityClaims;
  } catch {
    return null;
  }
}

export function authorizeServiceCredential(
  claims: ServiceIdentityClaims,
  audience: string,
  requiredScope: string,
  nowSeconds: number,
): boolean {
  if (!claims.aud.includes(audience)) return false;
  if (nowSeconds >= claims.exp) return false;
  return claims.scope.includes(requiredScope);
}
