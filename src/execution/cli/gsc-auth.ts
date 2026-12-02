// `npm run gsc:auth` (review F-08): the online GSC OAuth installed-app
// handshake previously had NO entry point — operators were told to improvise
// a one-off script, and the returned `state` was never compared against the
// one sent. This CLI closes both halves:
//
//   1. start a loopback receiver on 127.0.0.1:<ephemeral>
//   2. print the consent URL (with a fresh random state)
//   3. wait for the redirect and REQUIRE the state to match
//   4. exchange the code and seal the refresh token via GscTokenStore
//
// The token itself is never printed. Scope stays webmasters.readonly.

import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadConfig } from '../config.js';
import {
  buildConsentUrl,
  exchangeCodeForToken,
  startLocalCodeReceiver,
  toTokenRecord,
} from '../connector/gsc/oauth.js';
import { decodeMasterKey } from '../connector/gsc/crypto.js';
import { GscTokenStore } from '../connector/gsc/token-store.js';
import { GrowthAgentErrors } from '../errors.js';

export function parseManualCode(input: string, expectedState: string): string {
  const text = input.trim();
  if (text === '') throw GrowthAgentErrors.validation('empty manual code');
  if (!/^https?:\/\//i.test(text)) {
    try {
      return decodeURIComponent(text);
    } catch {
      return text;
    }
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw GrowthAgentErrors.validation('manual redirect is not a valid URL');
  }
  const error = url.searchParams.get('error');
  if (error !== null) {
    throw GrowthAgentErrors.gscAuthRevoked(`google consent returned error=${error}`);
  }
  const code = url.searchParams.get('code');
  if (code === null || code === '') {
    throw GrowthAgentErrors.validation('manual redirect URL has no code parameter');
  }
  const state = url.searchParams.get('state');
  if (state !== null && state !== expectedState) {
    throw GrowthAgentErrors.validation(
      'oauth callback state mismatch — refusing the code (possible CSRF or stale callback)',
    );
  }
  return code;
}

const HELP = `usage: gsc:auth [--manual]

  --manual   do not rely on a local browser callback; paste the final
             redirect URL (or authorization code) printed by your browser
  --help     show this help

The redirect URI remains http://127.0.0.1:<port>/. When the browser runs on
another machine, either forward the port with
  ssh -L <port>:127.0.0.1:<port> <this-host>
or use --manual and copy the URL from the browser address bar.
`;

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(HELP);
    return;
  }
  const manual = argv.includes('--manual');
  const config = loadConfig();
  if (!config.gscClientId || !config.gscClientSecret) {
    throw GrowthAgentErrors.gscCredentialMissing(
      'GA_GSC_CLIENT_ID / GA_GSC_CLIENT_SECRET required for the OAuth handshake',
    );
  }
  const masterKey = decodeMasterKey(config.growthMasterKey);
  const store = new GscTokenStore({ dir: config.gscTokenDir, masterKey });

  const state = randomBytes(16).toString('hex');
  const receiver = await startLocalCodeReceiver();
  let rl: ReturnType<typeof createInterface> | undefined;
  try {
    const redirectUri = `http://127.0.0.1:${receiver.port}/`;
    const consentUrl = buildConsentUrl({
      clientId: config.gscClientId,
      redirectUri,
      state,
    });
    console.log('Open this URL in a browser to authorize read-only GSC access:');
    console.log(`\n  ${consentUrl}\n`);
    console.log(`Waiting for the redirect on ${redirectUri} ...`);
    console.log(`If the browser is on another machine, forward the port: ssh -L ${receiver.port}:127.0.0.1:${receiver.port} <this-host>`);
    let manualCode: Promise<{ code: string; source: string }> | undefined;
    if (manual) {
      rl = createInterface({ input: process.stdin, output: process.stdout, terminal: false });
      manualCode = new Promise((resolve, reject) => {
        rl!.question('Paste the final redirect URL or authorization code: ', (answer) => {
          try {
            resolve({ code: parseManualCode(answer, state), source: 'manual' });
          } catch (err) {
            reject(err);
          }
        });
      });
      manualCode.catch(() => {});
    }

    const received = manualCode === undefined
      ? await receiver.waitForCode(state).then((value) => ({ ...value, source: 'callback' }))
      : await Promise.race([
          receiver.waitForCode(state).then((value) => ({ ...value, source: 'callback' })),
          manualCode,
        ]);
    console.log(`Authorization code received (${received.source}).`);
    const { code } = received;
    const tokenSet = await exchangeCodeForToken(
      { clientId: config.gscClientId, clientSecret: config.gscClientSecret },
      { code, redirectUri },
    );
    store.save(toTokenRecord(tokenSet, null));
    console.log(`GSC refresh token sealed: ${store.describe()}`);
  } finally {
    rl?.close();
    await receiver.close();
  }
}

/** Exported for tests; auto-runs only when executed as a script. */
export { main as runGscAuth };

const invokedAsScript =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedAsScript) {
  main().catch((err: unknown) => {
    console.error(`gsc:auth: ${err instanceof Error ? err.message : String(err)}`);
    console.error('next: if this host has no browser, retry with `npm run gsc:auth -- --manual` and paste the redirect URL. Docs: README.md');
    process.exitCode = 1;
  });
}
