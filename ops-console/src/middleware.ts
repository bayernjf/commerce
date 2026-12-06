import { defineMiddleware } from 'astro:middleware';
import { getContext } from './server/context.js';
import { parseSessionCookie, verifySessionToken } from './server/session.js';
import { startNotifyScheduler } from './server/notify/index.js';

// model-hub SSO legs must be reachable before a session exists: /auth/model-hub/login
// bounces the browser to the hub, and /auth/model-hub/callback is where the session
// is finally minted.
const PUBLIC_PATHS = new Set([
  '/login',
  '/healthz',
  '/metrics',
  '/auth/model-hub/login',
  '/auth/model-hub/callback',
]);
const PUBLIC_API_PREFIXES = ['/api/auth/login', '/api/inbound/zeus/decision-webhook'];

function isPublic(pathname: string): boolean {
  if (PUBLIC_PATHS.has(pathname)) return true;
  return PUBLIC_API_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

function json401(): Response {
  return new Response(
    JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'authentication required', retryable: false } }),
    { status: 401, headers: { 'Content-Type': 'application/json' } },
  );
}

// SLA escalation must run even when nobody opens the console, so the scheduler
// cannot wait for the first authenticated request. Astro imports this module at
// server boot, and startNotifyScheduler is idempotent, so starting it here runs
// it once per process regardless of traffic.
// Review H1 follow-up: state the auth posture explicitly at boot. getContext()
// resolves the config here, so a missing secret still aborts the boot before
// this line; the log line tells the operator the process never runs on
// insecure defaults.
const bootContext = getContext();
console.error(
  '[ops-console] auth posture: fail-closed (secrets required from env; no insecure defaults)',
);
startNotifyScheduler(bootContext);

export const onRequest = defineMiddleware(async (ctx, next) => {
  const { pathname } = ctx.url;

  if (isPublic(pathname)) {
    return next();
  }

  const ctxServer = getContext();

  const raw = parseSessionCookie(ctx.request.headers.get('Cookie'));
  const session = raw ? verifySessionToken(raw, ctxServer.config.sessionSecret) : null;
  ctx.locals.session = session;

  if (!session) {
    if (pathname.startsWith('/api/')) return json401();
    const nextParam = encodeURIComponent(pathname + ctx.url.search);
    return ctx.redirect(`/login?next=${nextParam}`);
  }

  return next();
});
