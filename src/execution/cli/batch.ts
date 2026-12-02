// Batch CLI — the trigger the orchestrator never had.
//
// serve.ts answers healthz and two inbound webhooks and nothing else; no code
// path in the repository ever invoked the morning batch, the production batch
// or the verification batch on a schedule. Their only callers were tests and
// the offline smoke script, so a deployed growth-agent could receive approvals
// but never act on them. This entry point makes the whole §5 loop drivable
// from cron or a compose scheduler:
//
//   node --experimental-sqlite dist/cli/batch.js daily      --site bayjf.com
//   node --experimental-sqlite dist/cli/batch.js production --site bayjf.com
//   node --experimental-sqlite dist/cli/batch.js verify     --site bayjf.com
//   node --experimental-sqlite dist/cli/batch.js report     --site bayjf.com
//   node --experimental-sqlite dist/cli/batch.js packet     --site bayjf.com
//
// The compliance floor is unchanged: `daily` caps at 1 write + 1 fix and
// submits every candidate to zeus for D2 human review; `production` only
// touches tasks a human already approved into `drafting`, runs the three QA
// gates, and opens a PR — it never merges. Exit codes: 0 ok, 1 runtime
// failure, 2 usage error.

import { existsSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadConfig, type AppConfig } from '../config.js';
import { loadSiteConfigs, type SiteConfig } from '../config/sites.js';
import { ApiCallRepository } from '../cost/api-call-repository.js';
import { parseCostRates, Pricing } from '../cost/pricing.js';
import { CostRecorder } from '../cost/recorder.js';
import { createGscReadonlyProvider } from '../connector/gsc/registry.js';
import { OfflineGscProvider } from '../connector/gsc/offline.js';
import type { GscRow } from '../connector/gsc/types.js';
import type { GscSnapshotRow } from '../connector/gsc/snapshot-repository.js';
import { createAdsReadonlyProvider } from '../connector/ads/registry.js';
import { GscSnapshotRepository } from '../connector/gsc/snapshot-repository.js';
import { createSentimentProvider } from '../connector/sentiment/registry.js';
import { SentimentSnapshotRepository } from '../connector/sentiment/snapshot-repository.js';
import { createSerpKeywordProvider } from '../connector/serp/registry.js';
import { OfflineSerpProvider } from '../connector/serp/offline.js';
import { createZeusDecisionClient } from '../connector/zeus/registry.js';
import {
  ChannelFailureRepository,
  WebhookDeliveryRepository,
} from '../connector/zeus/webhook-repository.js';
import { createDraftProvider } from '../draft/registry.js';
import { createSitePublisher } from '../publisher/github/registry.js';
import { GithubWebhookRepository } from '../publisher/github/webhook-repository.js';
import { buildDogfoodPacket, writeDogfoodPacket } from '../report/dogfood-packet.js';
import { alertStatePath, notifyAlert, type NotifyOptions } from '../report/alert.js';
import {
  appendRunRecord,
  assessCoverage,
  formatCoverage,
  formatHistoryTable,
  readRunLedger,
  selectHistoryRecords,
  runLedgerPath,
  utcDayKey,
  type RunStatus,
} from '../report/run-ledger.js';
import { buildWeeklyReport, writeWeeklyReport } from '../report/weekly.js';
import { DailyScriptRunner } from '../scheduler/daily.js';
import { scoreFixCandidates, scoreWriteCandidates, selectDailyCandidates } from '../scheduler/candidates.js';
import { trailingInclusive } from '../scheduler/dates.js';
import { formatDemoSelection, formatNoCandidates } from '../scheduler/diagnose.js';
import { runProductionSweep } from '../scheduler/production-sweep.js';
import { runVerificationBatch } from '../scheduler/verification.js';
import { migrateUp } from '../storage/migrate.js';
import { openDriver } from '../storage/open.js';
import { GrowthTaskRepository } from '../task/repository.js';
import type { GrowthTask } from '../task/types.js';

const COMMANDS = ['daily', 'production', 'verify', 'report', 'packet', 'demo', 'health', 'history', 'check-config'] as const;
type Command = (typeof COMMANDS)[number];

const USAGE = `usage: batch <${COMMANDS.join('|')}> [--site <siteId>] [--day YYYY-MM-DD] [--json] [--progress] [--quiet] [--probe]

  daily       morning batch: GSC + SERP candidates -> zeus D2 human review
  production  approved (drafting) tasks -> QA gates -> open a PR (never merge)
  verify      next-day GSC recheck of merged tasks
  report      write the versioned weekly operating report
  packet      write the 30-day dogfood data packet
  demo        print fixture candidates for a demo site (no DB writes)
  health      last N complete days must each have a successful daily run
              (--days, default 30; exit 1 when any day is missing)
  history     print the run ledger for the last N calendar days
              (--days, default 7; inspection only, exit 0)
  check-config validate site files and required runtime configuration (no DB)
              add --probe to also check GSC/zeus/GitHub connectivity

  --site      site config id from config/sites/*.json (or GA_SITE_ID)
  --day       UTC run date, YYYY-MM-DD (default: today)
  --json      stdout is one machine-readable JSON object
  --progress  print [stage] lines on stderr
  --quiet     suppress all non-error output (exit code is the result)
  --probe     check-config only: live GSC/zeus/GitHub connectivity checks
`;

const here = dirname(fileURLToPath(import.meta.url));
// dist/execution/cli/batch.js -> repo root is three levels up.
const defaultRepoRoot = join(here, '..', '..', '..');

function flag(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  if (index < 0) return undefined;
  return argv[index + 1];
}

function hasFlag(argv: readonly string[], name: string): boolean {
  return argv.includes(name);
}

/** Actionable next step appended to CLI failures (GA-04). */
function remediation(message: string): string {
  const lower = message.toLowerCase();
  if (lower.includes('gsc') || lower.includes('auth')) {
    return 'next: run `npm run gsc:auth -- --manual` (copy the redirect URL when no browser is available); check GA_GSC_MODE / GA_GSC_CLIENT_ID / GA_GSC_CLIENT_SECRET / GA_GROWTH_MASTER_KEY. Docs: README.md';
  }
  if (lower.includes('unknown site') || lower.includes('--site')) {
    return 'next: run `npm run batch -- check-config` and inspect config/sites/*.json. Docs: README.md';
  }
  if (lower.includes('zeus') || lower.includes('decision')) {
    return 'next: check GA_ZEUS_MODE=online, GA_ZEUS_URL and GA_ZEUS_TOKEN; run `npm run batch -- check-config` first. Docs: README.md';
  }
  if (lower.includes('github') || lower.includes('publish') || lower.includes('pr ')) {
    return 'next: check GA_GITHUB_MODE=online, GA_GITHUB_TOKEN repo scope and site github owner/repo/baseBranch. Docs: README.md';
  }
  if (lower.includes('site config') || lower.includes('no site config files')) {
    return 'next: run `npm run batch -- check-config` and inspect config/sites/*.json. Docs: README.md';
  }
  if (lower.includes('--day') || lower.includes('calendar')) {
    return 'next: pass --day YYYY-MM-DD; run `npm run batch -- health --days 7` to see recorded days.';
  }
  return 'next: run `npm run batch -- check-config`; inspect the run ledger with `npm run batch -- history --days 7`. Docs: README.md';
}

/** Validate runtime configuration that the site schema alone cannot express. */
function runtimeConfigProblems(config: AppConfig, site: SiteConfig): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (config.gscMode === 'online') {
    if (!config.gscClientId || !config.gscClientSecret || !config.growthMasterKey) {
      errors.push('GSC online requires GA_GSC_CLIENT_ID, GA_GSC_CLIENT_SECRET and GA_GROWTH_MASTER_KEY');
    } else if (!existsSync(join(config.gscTokenDir, 'refresh-token.json'))) {
      errors.push(`GSC token missing in ${config.gscTokenDir}; run npm run gsc:auth -- --manual`);
    }
  }
  if (config.zeusMode === 'online') {
    if (!config.zeusUrl) errors.push('zeus online requires GA_ZEUS_URL');
    if (!config.zeusToken) errors.push('zeus online requires GA_ZEUS_TOKEN');
  }
  if (config.githubMode === 'online' && !config.githubToken) {
    errors.push('GitHub online requires GA_GITHUB_TOKEN');
  }
  if (config.draftMode === 'loom') {
    if (!config.loomUrl) errors.push('draft mode loom requires GA_LOOM_URL');
    if (!config.loomTenantId) errors.push('draft mode loom requires GA_LOOM_TENANT_ID');
  }
  if (site.watchQueries.length === 0) warnings.push('watchQueries is empty; rank tracking will be empty');
  if (site.keywordSeeds.length === 0) warnings.push('keywordSeeds is empty; write-candidate expansion will be empty');
  return { errors, warnings };
}

export interface ConfigProbe {
  target: string;
  ok: boolean | 'skipped';
  detail: string;
}

/**
 * Live connectivity checks for `batch check-config --probe`. They are opt-in:
 * plain check-config must stay zero-network so it can run on a laptop with no
 * credentials. Each target is checked independently; one failure never hides
 * the others.
 */
async function runConfigProbes(
  config: AppConfig,
  sites: SiteConfig[],
): Promise<{ probes: ConfigProbe[]; errors: string[] }> {
  const probes: ConfigProbe[] = [];
  const errors: string[] = [];
  const jobs: Promise<void>[] = [];

  if (config.gscMode !== 'online') {
    probes.push({ target: 'gsc', ok: 'skipped', detail: 'mode=off' });
  } else {
    jobs.push((async () => {
      try {
        const provider = createGscReadonlyProvider(config);
        const listed = await provider.listSites();
        probes.push({ target: 'gsc', ok: true, detail: `${listed.length} site(s) visible` });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        probes.push({ target: 'gsc', ok: false, detail: message });
        errors.push(`gsc probe failed: ${message}`);
      }
    })());
  }

  if (config.zeusMode !== 'online') {
    probes.push({ target: 'zeus', ok: 'skipped', detail: 'mode=off' });
  } else {
    jobs.push((async () => {
      try {
        const client = createZeusDecisionClient(config);
        if (await client.ping()) {
          probes.push({ target: 'zeus', ok: true, detail: 'policy endpoint reachable' });
        } else {
          probes.push({ target: 'zeus', ok: false, detail: 'policy endpoint unreachable or rejected bearer' });
          errors.push('zeus probe failed: policy endpoint unreachable or rejected bearer');
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        probes.push({ target: 'zeus', ok: false, detail: message });
        errors.push(`zeus probe failed: ${message}`);
      }
    })());
  }

  for (const item of sites) {
    if (config.githubMode !== 'online') {
      probes.push({ target: `github:${item.id}`, ok: 'skipped', detail: 'mode=off' });
      continue;
    }
    jobs.push((async () => {
      try {
        const publisher = createSitePublisher(config, item);
        if (publisher.ping === undefined) {
          probes.push({ target: `github:${item.id}`, ok: 'skipped', detail: 'publisher does not expose ping' });
          return;
        }
        if (await publisher.ping()) {
          probes.push({
            target: `github:${item.id}`,
            ok: true,
            detail: `${item.github.owner}/${item.github.repo} reachable`,
          });
        } else {
          probes.push({ target: `github:${item.id}`, ok: false, detail: 'repository unreachable or token rejected' });
          errors.push(`github probe failed for ${item.id}: repository unreachable or token rejected`);
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        probes.push({ target: `github:${item.id}`, ok: false, detail: message });
        errors.push(`github probe failed for ${item.id}: ${message}`);
      }
    })());
  }

  await Promise.all(jobs);
  // Keep the human-readable order deterministic even though probes run in parallel.
  const order = ['gsc', 'zeus', ...sites.map(item => `github:${item.id}`)];
  probes.sort((left, right) => order.indexOf(left.target) - order.indexOf(right.target));
  return { probes, errors };
}

function parseDay(raw: string | undefined): Date {
  if (raw === undefined) return new Date();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    throw new Error(`--day must be YYYY-MM-DD, got "${raw}"`);
  }
  const day = new Date(`${raw}T00:00:00.000Z`);
  if (Number.isNaN(day.getTime())) {
    throw new Error(`--day is not a real calendar date: "${raw}"`);
  }
  return day;
}

function parseDays(raw: string | undefined): number {
  if (raw === undefined) return 30;
  const days = Number.parseInt(raw, 10);
  if (!Number.isFinite(days) || days <= 0) {
    throw new Error(`--days must be a positive integer, got "${raw}"`);
  }
  return days;
}

/** History defaults to a week: enough to see the cadence, small enough to read. */
function parseHistoryDays(raw: string | undefined): number {
  return raw === undefined ? 7 : parseDays(raw);
}

function selectSite(sites: SiteConfig[], requested: string | undefined): SiteConfig {
  if (requested === undefined) {
    if (sites.length === 1) return sites[0] as SiteConfig;
    const ids = sites.map(site => site.id).join(', ');
    throw new Error(`--site is required when more than one site is configured (available: ${ids})`);
  }
  const site = sites.find(candidate => candidate.id === requested);
  if (site === undefined) {
    const ids = sites.map(candidate => candidate.id).join(', ');
    throw new Error(`unknown site "${requested}" (available: ${ids})`);
  }
  return site;
}

/** GSC property origin, used to turn a draft slug into an absolute page URL. */
function siteOrigin(site: SiteConfig): string {
  return new URL(site.gsc.siteUrl).origin;
}

function snapshotRows(siteId: string, date: string, rows: readonly GscRow[]): GscSnapshotRow[] {
  return rows.map(row => ({
    siteUrl: siteId,
    date,
    dimensionKey: row.keys[0] ?? '',
    clicks: row.clicks,
    impressions: row.impressions,
    position: row.position,
  }));
}

/**
 * `batch demo`: run the same scoring functions against the bundled fixture so
 * a zero-credential operator can see what the loop produces. It deliberately
 * bypasses the database, zeus and the site's real connectors — no task is
 * created and nothing is submitted.
 */
async function runDemo(site: SiteConfig, day: Date, emit: (line: string) => void): Promise<void> {
  const gsc = new OfflineGscProvider();
  const serp = new OfflineSerpProvider();
  const recent = trailingInclusive(day, 28, 1);
  const prior = trailingInclusive(day, 28, 29);
  const recentRows = await gsc.queryAnalytics({
    siteUrl: site.id,
    startDate: recent.start,
    endDate: recent.end,
    dimensions: ['page'],
  });
  const priorRows = await gsc.queryAnalytics({
    siteUrl: site.id,
    startDate: prior.start,
    endDate: prior.end,
    dimensions: ['page'],
  });
  const fixes = scoreFixCandidates(
    snapshotRows(site.id, recent.end, recentRows),
    snapshotRows(site.id, prior.end, priorRows),
  );
  const ideas = (await Promise.all(site.keywordSeeds.map(seed => serp.keywordIdeas(seed)))).flat();
  const serpByQuery = new Map<string, Awaited<ReturnType<typeof serp.serp>>>();
  for (const idea of ideas) {
    serpByQuery.set(idea.keyword, await serp.serp(idea.keyword));
  }
  const rankTrack = await serp.rankTrack(new URL(site.gsc.siteUrl).hostname, site.watchQueries);
  const writes = scoreWriteCandidates({ ideas, rankTrack, serpByQuery });
  const selection = selectDailyCandidates(writes, fixes);
  for (const line of formatDemoSelection(site.id, selection)) {
    emit(line);
  }
}

async function main(argv: readonly string[]): Promise<void> {
  if (existsSync('.env')) {
    process.loadEnvFile('.env');
  }

  const command = argv[0] as Command | undefined;
  if (command === undefined || !COMMANDS.includes(command)) {
    process.stderr.write(USAGE);
    process.exitCode = 2;
    return;
  }

  const jsonMode = hasFlag(argv, '--json');
  const quietMode = hasFlag(argv, '--quiet');
  const probeMode = hasFlag(argv, '--probe');
  const progressMode = !quietMode
    && (hasFlag(argv, '--progress') || (Boolean(process.stdout.isTTY) && !jsonMode));
  const jsonLines: string[] = [];
  const emit = (line: string): void => {
    if (jsonMode) jsonLines.push(line);
    else if (!quietMode) console.log(line);
  };
  const stage = (name: string, detail?: string): void => {
    if (!progressMode) return;
    process.stderr.write(`[stage] ${name}${detail === undefined ? '' : ` ${detail}`}\n`);
  };

  const repoRoot = process.env.GA_REPO_ROOT ?? defaultRepoRoot;
  const config = loadConfig();

  // One outbound channel shared by both alarms (2026-11-08 handoff P0).
  // No URL means inert: the exit code stays the only alarm, exactly as before.
  const alertOptions: NotifyOptions = {
    ...(config.alertWebhookUrl === undefined ? {} : { webhookUrl: config.alertWebhookUrl }),
    ...(config.alertWebhookToken === undefined ? {} : { token: config.alertWebhookToken }),
    format: config.alertWebhookFormat ?? 'generic',
    statePath: alertStatePath(config.reportDir),
    cooldownMs: (config.alertCooldownMinutes ?? 360) * 60_000,
  };

  /** Shared logging: a delivery failure is reported, never escalated. */
  const reportAlert = (outcome: Awaited<ReturnType<typeof notifyAlert>>): void => {
    if (outcome.status === 'sent') {
      process.stderr.write(`batch: alert sent (${outcome.attempts} attempt(s))\n`);
    } else if (outcome.status === 'failed') {
      process.stderr.write(
        `batch: alert failed after ${outcome.attempts} attempt(s): ${outcome.error}\n`,
      );
    }
  };

  // health is a pure ledger reader: no DB, no site config required, so a
  // missing site file can never mask a coverage gap. Exit 1 on any gap so
  // cron surfaces a missed day the next morning.
  if (command === 'health') {
    const ledgerPath = runLedgerPath(config.reportDir);
    const siteFilter = flag(argv, '--site') ?? process.env.GA_SITE_ID;
    const report = assessCoverage(readRunLedger(ledgerPath), {
      days: parseDays(flag(argv, '--days')),
      // The morning batch is the heartbeat: production/verify only derive from
      // tasks it created, so they must not mask a day `daily` never completed.
      command: 'daily',
      ...(siteFilter === undefined ? {} : { site: siteFilter }),
    });
    if (jsonMode) {
      process.stdout.write(`${JSON.stringify({ command: 'health', ...report }, null, 2)}\n`);
    } else if (!quietMode) {
      console.log(formatCoverage(report));
    }
    if (!report.healthy) {
      process.exitCode = 1;
      const kind = report.totalRecords === 0 ? 'coverage_empty' : 'coverage_gap';
      // Day-scoped dedupe key: one missing day sends one message, not one per tick.
      reportAlert(
        await notifyAlert(
          {
            kind,
            title: `growth-agent health ${kind === 'coverage_empty' ? 'EMPTY' : 'GAP'}`,
            detail: formatCoverage(report),
            dedupeKey: `${kind}:${report.checkedTo}`,
          },
          alertOptions,
        ),
      );
    }
    return;
  }

  // history is also a pure ledger reader: it replays what ran so an operator
  // can see the actual cadence instead of trusting the cron config.
  if (command === 'history') {
    const ledgerPath = runLedgerPath(config.reportDir);
    const days = parseHistoryDays(flag(argv, '--days'));
    const records = readRunLedger(ledgerPath);
    if (jsonMode) {
      const selected = selectHistoryRecords(records, { days });
      process.stdout.write(`${JSON.stringify({
        command: 'history',
        window: { from: selected.start, to: selected.end, days },
        count: selected.records.length,
        records: selected.records,
      }, null, 2)}\n`);
    } else if (!quietMode) {
      console.log(formatHistoryTable(records, { days }));
    }
    return;
  }

  const sites = loadSiteConfigs(join(repoRoot, 'config', 'sites'));
  const requestedSite = flag(argv, '--site') ?? process.env.GA_SITE_ID;

  if (command === 'check-config') {
    const checked = requestedSite === undefined ? sites : [selectSite(sites, requestedSite)];
    const duplicateIds = new Map<string, number>();
    for (const item of checked) duplicateIds.set(item.id, (duplicateIds.get(item.id) ?? 0) + 1);
    const global = runtimeConfigProblems(config, checked[0] as SiteConfig);
    const problems = [...global.errors];
    for (const [id, count] of duplicateIds) {
      if (count > 1) problems.push(`duplicate site id: ${id}`);
    }
    const siteResults = checked.map(item => ({
      id: item.id,
      github: `${item.github.owner}/${item.github.repo}@${item.github.baseBranch}`,
      gsc: item.gsc.siteUrl,
      warnings: runtimeConfigProblems(config, item).warnings,
    }));
    const liveProbes = probeMode ? await runConfigProbes(config, checked) : undefined;
    if (liveProbes !== undefined) {
      problems.push(...liveProbes.errors);
    }
    const result = {
      command: 'check-config' as const,
      ok: problems.length === 0,
      modes: {
        db: config.dbDriver,
        gsc: config.gscMode,
        zeus: config.zeusMode,
        publish: config.publishEnabled,
        github: config.githubMode,
        draft: config.draftMode,
      },
      errors: problems,
      sites: siteResults,
      ...(liveProbes === undefined ? {} : { probes: liveProbes.probes }),
    };
    if (jsonMode) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else if (!quietMode) {
      emit(`check-config: ${checked.length} site(s)`);
      if (problems.length === 0) {
        emit(`config: ok (db=${config.dbDriver} gsc=${config.gscMode} zeus=${config.zeusMode} publish=${config.publishEnabled} github=${config.githubMode} draft=${config.draftMode})`);
      } else {
        for (const problem of problems) emit(`config error: ${problem}`);
      }
      for (const item of siteResults) {
        emit(`site ${item.id}: ok gsc=${item.gsc} github=${item.github}`);
        for (const warning of item.warnings) emit(`  warning: ${warning}`);
      }
      for (const probe of liveProbes?.probes ?? []) {
        const label = probe.ok === true ? 'ok' : probe.ok === false ? 'FAILED' : 'skipped';
        emit(`probe ${probe.target}: ${label} (${probe.detail})`);
      }
    }
    if (problems.length > 0) process.exitCode = 2;
    return;
  }

  const site = selectSite(sites, requestedSite);
  const day = parseDay(flag(argv, '--day'));

  // demo is the zero-credential preview: fixtures only, no DB, no zeus.
  if (command === 'demo') {
    await runDemo(site, day, emit);
    if (jsonMode) {
      process.stdout.write(`${JSON.stringify({
        command: 'demo',
        site: site.id,
        day: utcDayKey(day),
        lines: jsonLines,
      }, null, 2)}\n`);
    }
    return;
  }

  // Run ledger (#10): every invocation appends one line so `health` can prove
  // the loop actually ran. A ledger write failure is a warning, never a
  // business failure.
  const startedAt = new Date();
  const ledgerPath = runLedgerPath(config.reportDir);
  let runStatus: RunStatus = 'ok';
  let runReason: string | undefined;
  let runSummary: string | undefined;
  let jsonResult: unknown = null;

  try {
    const driver = await openDriver(config);
    try {
      // Idempotent, same as the HTTP server boot.
      await migrateUp(driver);

    const tasks = new GrowthTaskRepository(driver);
    const snapshots = new GscSnapshotRepository(driver);
    const sentimentSnapshots = new SentimentSnapshotRepository(driver);
    const apiCalls = new ApiCallRepository(driver);
    const zeusDeliveries = new WebhookDeliveryRepository(driver);
    const githubDeliveries = new GithubWebhookRepository(driver);
    const failures = new ChannelFailureRepository(driver);
    const recorder = new CostRecorder(
      apiCalls,
      new Pricing(parseCostRates(config.costRates)),
      () => day.toISOString(),
    );

    const gsc = createGscReadonlyProvider(config);
    const ads = createAdsReadonlyProvider(config);
    const serp = createSerpKeywordProvider(config);
    const zeus = createZeusDecisionClient(config);
    // F-05: the publisher is bound to the selected site's repository; there is
    // no deployment-wide owner/repo default any more.
    const publisher = createSitePublisher(config, site);
    const drafts = createDraftProvider(config, recorder);
    // Sentiment was merged library-only (OP-40/41/42) and never wired into the
    // deploy loop (2026-11-02 review F-04); daily snapshots/alerts and the
    // weekly section only exist once the provider and its repo are injected.
    const sentiment = createSentimentProvider(config);
    const origin = siteOrigin(site);

    switch (command) {
      case 'daily': {
        const runner = new DailyScriptRunner({
          siteId: site.id,
          domain: new URL(site.gsc.siteUrl).hostname,
          gsc,
          snapshots,
          sentiment,
          sentimentSnapshots,
          serp,
          zeus,
          tasks,
          recorder,
          watchQueries: site.watchQueries,
          keywordSeeds: site.keywordSeeds,
          now: () => day,
          onStage: (name) => stage(name),
        });
        const run = await runner.run(day);
        jsonResult = {
          ran: run.ran,
          submitted: run.submitted.length,
          submitFailures: run.submitFailures.length,
          deferredWrites: run.deferredWrites.length,
          deferredFixes: run.deferredFixes.length,
        };
        if (!run.ran) {
          runStatus = 'skipped';
          runReason = run.reason ?? 'unknown';
          emit(`daily: skipped (${run.reason ?? 'unknown'})`);
          break;
        }
        for (const item of run.submitted) {
          emit(`daily: submitted ${item.kind} ${item.taskId} decision=${item.decisionId} query="${item.query}"`);
        }
        emit(
          `daily: deferred ${run.deferredWrites.length} write / ${run.deferredFixes.length} fix candidate(s)`,
        );
        if (
          run.submitted.length === 0
          && run.submitFailures.length === 0
          && run.deferredWrites.length === 0
          && run.deferredFixes.length === 0
        ) {
          for (const line of formatNoCandidates(config, site.id)) {
            emit(line);
          }
        }
        runSummary = `submitted=${run.submitted.length} deferredWrites=${run.deferredWrites.length} deferredFixes=${run.deferredFixes.length} submitFailures=${run.submitFailures.length}`;
        break;
      }

      case 'production': {
        stage('scan');
        const sweep = await runProductionSweep({
          tasks,
          snapshots,
          serp,
          publisher,
          drafts,
          recorder,
          siteId: site.id,
          repoFullName: `${site.github.owner}/${site.github.repo}`,
          siteOrigin: origin,
          now: () => day,
          onStage: (name, taskId) => stage(name, taskId),
        });
        for (const item of sweep.items) {
          const detail =
            item.outcome === 'pr_opened' && item.prRef !== undefined
              ? `pr=${item.prRef.url}`
              : (item.reason ?? '');
          emit(`production: ${item.taskId} ${item.outcome} ${detail}`.trimEnd());
        }
        const prs = sweep.items.filter(item => item.outcome === 'pr_opened').length;
        runSummary = `items=${sweep.items.length} prOpened=${prs}`;
        jsonResult = {
          items: sweep.items.length,
          prOpened: prs,
          skipped: sweep.items.filter(item => item.outcome === 'skipped').length,
          failed: sweep.items.filter(item => item.outcome === 'failed').length,
          qaRevision: sweep.items.filter(item => item.outcome === 'qa_revision').length,
        };
        if (sweep.items.length === 0) {
          emit('production: no task is awaiting a draft');
        }
        break;
      }

      case 'verify': {
        stage('verify');
        const result = await runVerificationBatch(
          {
            tasks,
            gsc,
            // Fix tasks recheck the page they repaired; write tasks recheck the
            // page the PR published. Both come from the migration-007 context.
            resolveTargetUrl: (task: GrowthTask) => task.context?.targetUrl ?? task.context?.publishedUrl,
            now: () => day,
          },
          day,
        );
        for (const item of result.checked) {
          emit(`verify: ${item.taskId} ${item.outcome}`);
        }
        for (const item of result.skipped) {
          emit(`verify: ${item.taskId} skipped (${item.reason})`);
        }
        runSummary = `checked=${result.checked.length} skipped=${result.skipped.length}`;
        jsonResult = { checked: result.checked.length, skipped: result.skipped.length };
        break;
      }

      case 'report': {
        stage('report');
        const weekly = await buildWeeklyReport(
          {
            tasks,
            apiCalls,
            snapshots,
            zeusDeliveries,
            githubDeliveries,
            channelFailures: failures,
            reportDir: config.reportDir,
            siteId: site.id,
            ads,
            adsRecorder: recorder,
            sentiment: sentimentSnapshots,
          },
          day,
        );
        const reportPath = writeWeeklyReport(config.reportDir, weekly);
        emit(`report: ${reportPath}`);
        runSummary = `report=${basename(reportPath)}`;
        jsonResult = { reportPath };
        break;
      }

      case 'packet': {
        stage('packet');
        const packet = await buildDogfoodPacket(
          {
            tasks,
            apiCalls,
            zeusDeliveries,
            githubDeliveries,
            channelFailures: failures,
            reportDir: config.reportDir,
          },
          day,
          30,
        );
        const packetPath = writeDogfoodPacket({ reportDir: config.reportDir }, packet);
        emit(`packet: ${packetPath}`);
        runSummary = `packet=${basename(packetPath)}`;
        jsonResult = { packetPath };
        break;
      }
    }
    } finally {
      await driver.close();
    }
  } catch (err) {
    runStatus = 'failed';
    runReason = err instanceof Error ? err.message : String(err);
    // Alert, log, then rethrow: the exit code remains the alarm of record and
    // a failed webhook must not replace the original error.
    reportAlert(
      await notifyAlert(
        {
          kind: 'run_failed',
          title: `growth-agent ${command} failed`,
          detail: `${runReason}\n(site ${site.id}, day ${utcDayKey(day)})`,
          dedupeKey: `run_failed:${site.id}:${command}:${utcDayKey(day)}`,
        },
        alertOptions,
      ),
    );
    if (jsonMode) {
      process.stdout.write(`${JSON.stringify({
        command,
        site: site.id,
        day: utcDayKey(day),
        status: 'failed',
        error: runReason,
        lines: jsonLines,
      }, null, 2)}\n`);
    }
    throw err;
  } finally {
    try {
      appendRunRecord(ledgerPath, {
        ts: startedAt.toISOString(),
        day: utcDayKey(day),
        command,
        site: site.id,
        status: runStatus,
        durationMs: Date.now() - startedAt.getTime(),
        ...(runReason === undefined ? {} : { reason: runReason }),
        ...(runSummary === undefined ? {} : { summary: runSummary }),
      });
    } catch (err) {
      process.stderr.write(
        `batch: run ledger not written (${err instanceof Error ? err.message : String(err)})\n`,
      );
    }
  }
  if (jsonMode) {
    process.stdout.write(`${JSON.stringify({
      command,
      site: site.id,
      day: utcDayKey(day),
      status: runStatus,
      summary: runSummary ?? null,
      result: jsonResult,
      lines: jsonLines,
    }, null, 2)}\n`);
  }
}

/**
 * Exported for wiring tests (2026-11-02 review F-04): the CLI entry auto-runs
 * only when executed as a script; importing this module in tests must be inert.
 */
export { main as runBatch };

const invokedAsScript =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
function exitCodeFor(message: string): number {
  const lower = message.toLowerCase();
  if (
    lower.includes('unknown site') ||
    lower.includes('--site') ||
    lower.includes('--day') ||
    lower.includes('--days') ||
    lower.includes('invalid site config') ||
    lower.includes('no site config files')
  ) {
    return 2;
  }
  return 1;
}

if (invokedAsScript) {
  main(process.argv.slice(2)).catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`batch: ${message}`);
    console.error(remediation(message));
    process.exitCode = exitCodeFor(message);
  });
}
