// One-command offline smoke: boot a throwaway server, then drive the documented
// loop (health → topic → run → report → insight review → OpenAPI).
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const repoRoot = process.cwd();
const token = 'smoke-token';

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function request(path, options = {}) {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(options.body ? { 'content-type': 'application/json' } : {}),
      ...options.headers,
    },
  });
  const text = await res.text();
  let body;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  if (!res.ok) throw new Error(`${options.method ?? 'GET'} ${path} -> ${res.status}: ${text.slice(0, 300)}`);
  return body;
}

const port = await freePort();
const work = await mkdtemp(join(tmpdir(), 'growth-os-smoke-'));
const child = spawn(process.execPath, ['--experimental-sqlite', 'dist/serve.js'], {
  cwd: repoRoot,
  env: {
    ...process.env,
    GROWTH_HOST: '127.0.0.1',
    GROWTH_PORT: String(port),
    GROWTH_SQLITE_PATH: join(work, 'smoke.db'),
    GROWTH_REPO_ROOT: repoRoot,
    GROWTH_API_TOKEN: token,
    GROWTH_SEARCH_MODE: 'offline',
    GROWTH_ZEUS_MODE: 'off',
    GROWTH_MAIL_MODE: 'off',
    GROWTH_MCP_TOKEN: 'smoke-mcp-token',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let logs = '';
child.stdout.on('data', (chunk) => { logs += chunk.toString(); });
child.stderr.on('data', (chunk) => { logs += chunk.toString(); });

let failed = false;
try {
  let health;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      health = await request('/healthz');
      if (health.ok) break;
    } catch {
      await sleep(250);
    }
  }
  if (!health?.ok) throw new Error(`healthz did not become ready: ${JSON.stringify(health)}`);
  console.log(`[1/6] health ok: version=${health.version} db=${health.db.dialect} search=${health.searchMode}`);

  const topic = await request('/api/v1/research/topics', {
    method: 'POST',
    body: JSON.stringify({
      title: 'Smoke demand topic',
      keywords: ['ai crm', 'outreach'],
      signalTypes: ['need', 'pain', 'trend'],
    }),
  });
  console.log(`[2/6] topic created: ${topic.id}`);

  const run = await request('/api/v1/research/run', {
    method: 'POST',
    body: JSON.stringify({ topicId: topic.id }),
  });
  if (!run.report?.id) throw new Error('run returned no report');
  console.log(`[3/6] research run: signals=${run.signals.length} insights=${run.insights.length} report=${run.report.id}`);

  const report = await request(`/api/v1/research/reports/${encodeURIComponent(run.report.id)}`);
  if (!report.markdown || typeof report.markdown !== 'string') throw new Error('report markdown missing');
  console.log(`[4/6] report v${report.version} fetched (${report.markdown.length} chars)`);

  const pending = await request('/api/v1/research/insights?status=pending_review&limit=1');
  if (pending.items.length > 0) {
    const reviewed = await request(`/api/v1/research/insights/${encodeURIComponent(pending.items[0].id)}/review`, {
      method: 'POST',
      body: JSON.stringify({ action: 'confirm' }),
    });
    console.log(`[5/6] insight reviewed: ${reviewed.id} ${reviewed.status}`);
  } else {
    console.log('[5/6] no pending insights (fixture produced none)');
  }

  const spec = await request('/openapi.json');
  const apiPaths = Object.keys(spec.paths).filter((path) => path.startsWith('/api/v1/')).length;
  if (apiPaths < 20) throw new Error(`OpenAPI only covered ${apiPaths} api paths`);
  console.log(`[6/6] OpenAPI: ${Object.keys(spec.paths).length} paths, ${apiPaths} under /api/v1/`);
  console.log('smoke: ok');
} catch (error) {
  failed = true;
  console.error(`smoke: failed: ${error instanceof Error ? error.message : String(error)}`);
  console.error(logs.split('\n').slice(-30).join('\n'));
} finally {
  child.kill('SIGTERM');
  await new Promise((resolve) => {
    child.once('exit', resolve);
    setTimeout(resolve, 2000);
  });
  await rm(work, { recursive: true, force: true });
}
if (failed) process.exitCode = 1;
