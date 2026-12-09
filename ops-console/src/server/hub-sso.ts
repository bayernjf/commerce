/**
 * model-hub SSO plumbing for the ops console.
 *
 * The console keeps minting its own HMAC session cookie: hub only proves who
 * the user is, and the console then issues the same session a local login
 * would. Every existing `role` check therefore keeps working unchanged, and
 * disabling SSO (no `MODEL_HUB_TOKEN`) falls back to local accounts.
 */
import { randomBytes } from 'node:crypto';
import { createPkcePair, createSsoClient } from '@bayjf/model-kit/auth';
import type { TokenSet } from '@bayjf/model-kit/auth';
import type { Config, Role } from './config.js';

export const HUB_STATE_COOKIE = 'hub_sso_state';
const STATE_TTL_MS = 5 * 60 * 1000;

interface StatePayload {
  state: string;
  verifier: string;
  exp: number;
  returnTo: string;
}

export function createHubSsoClient(config: Config, issuer = config.sso.issuer) {
  return createSsoClient({
    hubUrl: issuer,
    projectToken: config.sso.projectToken,
    selfSlug: config.sso.clientId,
    redirectUri: config.sso.redirectUri,
  });
}

function encodeState(payload: StatePayload): string {
  return Buffer.from(JSON.stringify(payload)).toString('base64url');
}

export function decodeState(raw: string | null): StatePayload | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as StatePayload;
    if (typeof parsed.state !== 'string' || typeof parsed.verifier !== 'string') return null;
    if (typeof parsed.exp !== 'number' || parsed.exp < Date.now()) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Only same-origin relative paths are accepted, so a crafted `returnTo`
 *  cannot bounce a freshly logged-in operator to another site. */
export function safeReturnTo(value: string | null | undefined): string {
  if (!value || !value.startsWith('/') || value.startsWith('//')) return '/app';
  return value;
}

export function beginHubLogin(
  config: Config,
  returnTo: string | null | undefined,
): { authorizeUrl: string; stateCookie: string } {
  const pkce = createPkcePair();
  const state = randomBytes(16).toString('base64url');
  const payload: StatePayload = {
    state,
    verifier: pkce.verifier,
    exp: Date.now() + STATE_TTL_MS,
    returnTo: safeReturnTo(returnTo),
  };
  const authorizeUrl = createHubSsoClient(
    config,
    config.sso.publicIssuer ?? config.sso.issuer,
  ).authorizeUrl(state, {
    codeChallenge: pkce.challenge,
  });
  return { authorizeUrl, stateCookie: encodeState(payload) };
}

export interface HubIdentity {
  username: string;
  role: Role;
  userId: string;
  orgId: string;
  email: string;
}

/** Map a hub identity onto the console's two-role model.
 *  Enterprise members get `owner`; personal accounts stay `operator`, so a
 *  shared hub user cannot silently take over the console. */
export function toConsoleIdentity(tokens: TokenSet): HubIdentity {
  const role: Role = tokens.org.kind === 'enterprise' ? 'owner' : 'operator';
  return {
    username: tokens.user.email || tokens.user.id,
    role,
    userId: tokens.user.id,
    orgId: tokens.org.id,
    email: tokens.user.email,
  };
}

export type { TokenSet };
