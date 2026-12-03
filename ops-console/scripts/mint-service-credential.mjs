#!/usr/bin/env node
/* global process, console, Buffer */
// Local/dev-only credential minting helper. Production credentials are issued
// by model-hub; this script exists so local e2e and operator scripts can sign
// a short-lived HS256 credential without booting the hub.
//
// Usage:
//   SERVICE_IDENTITY_SIGNING_KEY=... \
//     node scripts/mint-service-credential.mjs \
//       --service ops-console \
//       --audience commerce-os \
//       --scope commerce-os:storefront:write
//
// The key must match the target service's SERVICE_IDENTITY_VERIFY_KEY.

import { createHmac, randomUUID } from 'node:crypto';

function fail(message) {
  console.error(message);
  process.exit(1);
}

function readArg(name, fallback) {
  const index = process.argv.indexOf(name);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  if (!value || value.startsWith('--')) fail(`${name} requires a value`);
  return value;
}

const key = process.env.SERVICE_IDENTITY_SIGNING_KEY;
if (!key || key.length < 32) {
  fail('SERVICE_IDENTITY_SIGNING_KEY must be set to the shared HS256 key (>=32 chars)');
}

const subject = readArg('--service', process.env.SERVICE_IDENTITY_SUBJECT ?? 'local-dev');
const audience = readArg('--audience', 'commerce-os');
const scope = [];
for (let i = 0; i < process.argv.length; i += 1) {
  if (process.argv[i] === '--scope') {
    const value = process.argv[i + 1];
    if (!value || value.startsWith('--')) fail('--scope requires a value');
    scope.push(value);
  }
}
if (scope.length === 0) fail('at least one --scope is required');

const ttlSeconds = Number(readArg('--ttl-seconds', '900'));
if (!Number.isInteger(ttlSeconds) || ttlSeconds <= 0) fail('--ttl-seconds must be a positive integer');

const now = Math.floor(Date.now() / 1000);
const header = { alg: 'HS256', typ: 'JWT' };
const payload = {
  iss: 'model-hub',
  sub: subject,
  aud: [audience],
  scope,
  iat: now,
  exp: now + ttlSeconds,
  jti: randomUUID(),
};
const h = Buffer.from(JSON.stringify(header)).toString('base64url');
const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
const sig = createHmac('sha256', key).update(`${h}.${p}`).digest('base64url');
process.stdout.write(`${h}.${p}.${sig}\n`);
