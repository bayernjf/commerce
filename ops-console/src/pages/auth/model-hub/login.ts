import type { APIRoute } from 'astro';
import { getContext } from '../../../server/context.js';
import { HUB_STATE_COOKIE, beginHubLogin } from '../../../server/hub-sso.js';

/**
 * Kick off the model-hub authorization-code flow.
 *
 * `SameSite=Lax` (not Strict): the browser leaves for the hub and comes back
 * through a top-level navigation, and Strict would drop the state cookie on
 * that return leg.
 */
export const GET: APIRoute = async ({ request, cookies, redirect }) => {
  const { config } = getContext();
  if (!config.sso.enabled) {
    return new Response('model-hub SSO is not configured', { status: 404 });
  }

  const url = new URL(request.url);
  const { authorizeUrl, stateCookie } = beginHubLogin(config, url.searchParams.get('returnTo'));

  cookies.set(HUB_STATE_COOKIE, stateCookie, {
    path: '/auth/model-hub',
    httpOnly: true,
    sameSite: 'lax',
    secure: config.publicBaseUrl.startsWith('https://'),
    maxAge: 300,
  });

  return redirect(authorizeUrl, 302);
};
