import { writeFileSync } from 'node:fs';

const USAGE = `usage: growth-os review <command> [options]

Commands:
  list [--status pending_review|confirmed|rejected] [--topic <id>] [--limit N]
       List insights, default only those waiting for review.
  topics [--limit N]                List research topics.
  confirm <insightId>               Confirm a pending insight.
  reject <insightId>                Reject a pending insight.
  report <reportId> [--out <file>]  Print or save a versioned report.

Options:
  --json     Print raw JSON instead of a table/markdown.
  --help     Show this help.

Environment:
  GROWTH_URL         API base URL (default http://127.0.0.1:3044)
  GROWTH_API_TOKEN   Bearer token (required; boot is fail-closed)

Example:
  GROWTH_API_TOKEN=$TOKEN npm run review -- list
  GROWTH_API_TOKEN=$TOKEN npm run review -- confirm ins_123
`;

export type ReviewCommand = 'list' | 'topics' | 'confirm' | 'reject' | 'report';
export type InsightStatusFilter = 'pending_review' | 'confirmed' | 'rejected';

export interface ReviewArgs {
  command: ReviewCommand;
  id?: string;
  status?: InsightStatusFilter;
  topicId?: string;
  limit: number;
  json: boolean;
  out?: string;
  help?: boolean;
}

class UsageError extends Error {}

function takeValue(argv: string[], index: number, flag: string): string {
  const value = argv[index + 1];
  if (!value || value.startsWith('--')) throw new UsageError(`${flag} requires a value`);
  return value;
}

export function parseReviewArgs(argv: string[]): ReviewArgs {
  const args: ReviewArgs = {
    command: 'list',
    limit: 50,
    json: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (token === '--help' || token === '-h') {
      args.help = true;
      continue;
    }
    if (token === '--json') {
      args.json = true;
      continue;
    }
    if (token === '--status') {
      const value = takeValue(argv, i, '--status');
      if (value !== 'pending_review' && value !== 'confirmed' && value !== 'rejected') {
        throw new UsageError('--status must be pending_review, confirmed or rejected');
      }
      args.status = value;
      i += 1;
      continue;
    }
    if (token === '--topic') {
      args.topicId = takeValue(argv, i, '--topic');
      i += 1;
      continue;
    }
    if (token === '--limit') {
      const raw = takeValue(argv, i, '--limit');
      const limit = Number(raw);
      if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
        throw new UsageError('--limit must be an integer between 1 and 200');
      }
      args.limit = limit;
      i += 1;
      continue;
    }
    if (token === '--out') {
      args.out = takeValue(argv, i, '--out');
      i += 1;
      continue;
    }
    if (token.startsWith('-')) throw new UsageError(`unknown option ${token}`);
    if (args.command === 'list' && args.id === undefined) {
      if (!['list', 'topics', 'confirm', 'reject', 'report'].includes(token)) {
        throw new UsageError(`unknown command ${token}`);
      }
      args.command = token as ReviewCommand;
      continue;
    }
    if (args.id === undefined) {
      args.id = token;
      continue;
    }
    throw new UsageError(`unexpected argument ${token}`);
  }
  if ((args.command === 'confirm' || args.command === 'reject' || args.command === 'report') && !args.id && !args.help) {
    throw new UsageError(`${args.command} requires an insightId/reportId`);
  }
  return args;
}

function baseUrl(): string {
  return (process.env.GROWTH_URL ?? `http://127.0.0.1:${process.env.GROWTH_PORT ?? '3044'}`).replace(/\/$/, '');
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const token = process.env.GROWTH_API_TOKEN;
  if (!token) throw new Error('GROWTH_API_TOKEN is required; export the bearer token first');
  const res = await fetch(`${baseUrl()}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init?.body ? { 'content-type': 'application/json' } : {}),
      ...init?.headers,
    },
  });
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (!res.ok) {
    const e = body as { code?: string; message?: string; retryable?: boolean } | null;
    throw new Error(
      `${res.status} ${e?.code ?? 'HTTP_ERROR'}: ${e?.message ?? 'request failed'}` +
        (e?.retryable ? ' (retryable)' : ''),
    );
  }
  return body as T;
}

interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

interface InsightView {
  id: string;
  topicId: string;
  category: string;
  title: string;
  status: string;
  summary: string;
}

interface TopicView {
  id: string;
  title: string;
  status: string;
  keywords: string[];
}

interface ReportView {
  id: string;
  version: number;
  mode: string;
  generatedAt: string;
  markdown: string;
}

function truncate(value: string, width: number): string {
  return value.length > width ? `${value.slice(0, width - 1)}…` : value;
}

function table(rows: string[][], headers: string[]): string {
  const widths = headers.map((header, index) =>
    Math.max(header.length, ...rows.map((row) => (row[index] ?? '').length)),
  );
  return [
    headers.map((header, index) => header.padEnd(widths[index]!)).join('  '),
    widths.map((width) => '-'.repeat(width)).join('  '),
    ...rows.map((row) => row.map((cell, index) => (cell ?? '').padEnd(widths[index]!)).join('  ')),
  ].join('\n');
}

export function insightTable(items: InsightView[]): string {
  if (items.length === 0) return 'no insights waiting for review.';
  return table(
    items.map((item) => [
      item.id,
      truncate(item.topicId, 18),
      item.category,
      truncate(item.title, 56),
      item.status,
    ]),
    ['ID', 'TOPIC', 'CATEGORY', 'TITLE', 'STATUS'],
  );
}

export function topicTable(items: TopicView[]): string {
  if (items.length === 0) return 'no research topics.';
  return table(
    items.map((item) => [item.id, truncate(item.title, 56), item.status, item.keywords.join(',')]),
    ['ID', 'TITLE', 'STATUS', 'KEYWORDS'],
  );
}

export interface AutoPage<T> extends Page<T> {
  pages: number;
  truncated: boolean;
}

/**
 * Follow nextCursor until the collection ends or the per-invocation cap is hit.
 * The cap is the smaller of 20 pages and whatever keeps the result near 1000 rows.
 */
export async function collectPages<T>(
  fetchPage: (cursor?: string) => Promise<Page<T>>,
  limit: number,
): Promise<AutoPage<T>> {
  const pageCap = Math.min(20, Math.max(1, Math.ceil(1000 / limit)));
  const items: T[] = [];
  let cursor: string | undefined;
  let pages = 0;
  let page: Page<T> | undefined;
  while (pages < pageCap) {
    page = await fetchPage(cursor);
    pages += 1;
    items.push(...page.items);
    if (!page.nextCursor) {
      cursor = undefined;
      break;
    }
    cursor = page.nextCursor;
  }
  const truncated = cursor !== undefined;
  return { items, pages, truncated, nextCursor: truncated ? (cursor ?? null) : null };
}

async function main(argv: string[]): Promise<void> {
  const args = parseReviewArgs(argv);
  if (args.help) {
    console.log(USAGE);
    return;
  }
  if (args.command === 'list') {
    const params = new URLSearchParams({
      limit: String(args.limit),
      status: args.status ?? 'pending_review',
    });
    if (args.topicId) params.set('topicId', args.topicId);
    const page = await collectPages(
      (cursor) => {
        const next = new URLSearchParams(params);
        if (cursor) next.set('cursor', cursor);
        return api<Page<InsightView>>(`/api/v1/research/insights?${next}`);
      },
      args.limit,
    );
    if (args.json) console.log(JSON.stringify(page, null, 2));
    else {
      console.log(insightTable(page.items));
      if (page.truncated) {
        console.error(
          `stopped after ${page.pages} pages (${page.items.length} rows); narrow the filters or raise --limit (nextCursor=${page.nextCursor})`,
        );
      }
    }
    return;
  }
  if (args.command === 'topics') {
    const page = await collectPages(
      (cursor) => {
        const params = new URLSearchParams({ limit: String(args.limit) });
        if (cursor) params.set('cursor', cursor);
        return api<Page<TopicView>>(`/api/v1/research/topics?${params}`);
      },
      args.limit,
    );
    if (args.json) console.log(JSON.stringify(page, null, 2));
    else {
      console.log(topicTable(page.items));
      if (page.truncated) {
        console.error(
          `stopped after ${page.pages} pages (${page.items.length} rows); narrow the filters or raise --limit (nextCursor=${page.nextCursor})`,
        );
      }
    }
    return;
  }
  if (args.command === 'confirm' || args.command === 'reject') {
    const result = await api<InsightView>(`/api/v1/research/insights/${encodeURIComponent(args.id!)}/review`, {
      method: 'POST',
      body: JSON.stringify({ action: args.command }),
    });
    console.log(args.json ? JSON.stringify(result, null, 2) : `${result.id} ${result.status}`);
    return;
  }
  const report = await api<ReportView>(`/api/v1/research/reports/${encodeURIComponent(args.id!)}`);
  if (args.out) {
    writeFileSync(args.out, report.markdown, 'utf8');
    console.log(`report ${report.id} v${report.version} (${report.mode}) written to ${args.out}`);
  } else {
    console.log(args.json ? JSON.stringify(report, null, 2) : report.markdown);
  }
}

if (process.argv[1]?.endsWith('review.js') || process.argv[1]?.endsWith('review.ts')) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`review: ${message}`);
    if (error instanceof UsageError) console.error('next: run `review --help`');
    process.exitCode = error instanceof UsageError ? 2 : 1;
  });
}
