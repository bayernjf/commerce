import type { APIRoute } from 'astro';
import { getContext } from '../../../server/context.js';
import {
  HUB_STATE_COOKIE,
  createHubSsoClient,
  decodeState,
  toConsoleIdentity,
} from '../../../server/hub-sso.js';
import { SESSION_COOKIE, createSessionToken } from '../../../server/session.js';

/**
 * Finish the model-hub flow: verify state against the cookie, trade the code
 * for tokens, then mint the console's own session cookie.
 *
 * The state cookie is the only place the PKCE verifier lives, so a caller who
 * cannot read it (an attacker replaying a leaked code) fails the `state`
 * comparison even if they guessed the state value.
 */
export const GET: APIRoute = async ({ request, cookies, redirect }) => {
  const { config } = getContext();
  if (!config.sso.enabled) {
    return new Response('model-hub SSO is not configured', { status: 404 });
  }

  const url = new URL(request.url);
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const stored = decodeState(cookies.get(HUB_STATE_COOKIE)?.value ?? null);
  cookies.delete(HUB_STATE_COOKIE, { path: '/auth/model-hub' });

  if (!code || !state || !stored || stored.state !== state) {
    return new Response('invalid SSO state; start the sign-in again', { status: 400 });
  }

  let tokens;
  try {
    tokens = await createHubSsoClient(config).exchangeCode(code, stored.verifier);
  } catch (err) {
    console.error('[ops-console] model-hub code exchange failed', err);
    return new Response('model-hub sign-in failed', { status: 502 });
  }

  const identity = toConsoleIdentity(tokens);
  const session = createSessionToken(
    { username: identity.username, role: identity.role },
    config.sessionSecret,
  );
  const secure = config.publicBaseUrl.startsWith('https://');
  cookies.set(SESSION_COOKIE, session, {
    path: '/',
    httpOnly: true,
    sameSite: 'strict',
    secure,
    maxAge: 60 * 60 * 12,
  });

  console.error(
    `[ops-console] hub sso login user=${identity.userId} org=${identity.orgId} role=${identity.role}`,
  );

  return redirect(stored.returnTo, 302);
};
