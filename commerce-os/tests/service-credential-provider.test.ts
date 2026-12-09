import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { ServiceCredentialProvider } from '../src/decision/service-credential-provider.js';
import { ZeusDecisionClient } from '../src/decision/zeus-decision-client.js';
import { FakeZeusServer } from './helpers/fake-zeus-server.js';

interface FakeHub {
  url: string;
  server: Server;
  hits: () => number;
}

async function startFakeHub(respond: () => { status: number; body: unknown }): Promise<FakeHub> {
  let hits = 0;
  const server = createServer((_req, res) => {
    hits += 1;
    const { status, body } = respond();
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return { url: `http://127.0.0.1:${port}`, server, hits: () => hits };
}

const hubs: FakeHub[] = [];
const zeusServers: FakeZeusServer[] = [];

afterEach(async () => {
  for (const hub of hubs.splice(0)) await new Promise<void>((resolve) => hub.server.close(() => resolve()));
  for (const zeus of zeusServers.splice(0)) await zeus.stop();
});

describe('ServiceCredentialProvider', () => {
  it('pulls a credential and caches it within the TTL window', async () => {
    const hub = await startFakeHub(() => ({
      status: 200,
      body: {
        credential: 'service-jwt-1',
        expires_in: 900,
        issued_at: new Date().toISOString(),
        grants: [{ audience: 'zeus', scopes: ['zeus:decision:write'] }],
      },
    }));
    hubs.push(hub);
    const provider = new ServiceCredentialProvider({ hubUrl: hub.url, projectToken: 'hub-token' });

    await expect(provider.getToken()).resolves.toBe('service-jwt-1');
    await expect(provider.getToken()).resolves.toBe('service-jwt-1');
    expect(hub.hits()).toBe(1);
  });

  it('fails closed when model-hub returns no credential', async () => {
    const hub = await startFakeHub(() => ({ status: 200, body: { credential: null, expires_in: null, grants: [] } }));
    hubs.push(hub);
    const provider = new ServiceCredentialProvider({ hubUrl: hub.url, projectToken: 'hub-token' });

    await expect(provider.getToken()).rejects.toMatchObject({ code: 'DECISION_UNAVAILABLE' });
  });

  it('fails closed when model-hub rejects the project token', async () => {
    const hub = await startFakeHub(() => ({ status: 401, body: { error: { code: 'unauthorized' } } }));
    hubs.push(hub);
    const provider = new ServiceCredentialProvider({ hubUrl: hub.url, projectToken: 'bad-token' });

    await expect(provider.getToken()).rejects.toMatchObject({ code: 'DECISION_UNAVAILABLE' });
  });
});

describe('ZeusDecisionClient with a credential provider', () => {
  it('presents the pulled credential to the decision kernel', async () => {
    const zeus = new FakeZeusServer();
    zeusServers.push(zeus);
    const zeusUrl = await zeus.start();

    const hub = await startFakeHub(() => ({
      status: 200,
      body: {
        credential: zeus.token,
        expires_in: 900,
        issued_at: new Date().toISOString(),
        grants: [{ audience: 'zeus', scopes: ['zeus:decision:write'] }],
      },
    }));
    hubs.push(hub);

    const client = new ZeusDecisionClient({
      baseUrl: zeusUrl,
      credentialProvider: new ServiceCredentialProvider({ hubUrl: hub.url, projectToken: 'hub-token' }),
    });

    const decision = await client.decide({
      intent: 'order.refund',
      domain: 'commerce',
      amount: { value: 120, currency: 'CNY' },
      impact: 'org',
    });
    expect(decision.grade).toBe('D1');
  });

  it('requires either a token or a credential provider', () => {
    expect(() => new ZeusDecisionClient({ baseUrl: 'http://127.0.0.1:1' })).toThrow();
  });
});
