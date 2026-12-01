import type { RouterRoute } from 'hono/types';

interface Operation {
  tags: string[];
  summary: string;
  operationId: string;
  security?: Record<string, string[]>[];
  parameters?: unknown[];
  requestBody?: unknown;
  responses: Record<string, unknown>;
}

const TAGS: Record<string, string> = {
  research: 'Read-only signal collection, insights and reports',
  crm: 'Contacts, leads, follow-ups and imports',
  match: 'Buyer demand and supplier offer matching',
  outreach: 'Campaigns and zeus-gated draft lifecycle',
  sales: 'Quotes, contracts, orders and invoices',
  system: 'Health, metrics and API contract',
  mcp: 'Model Context Protocol endpoint',
  callbacks: 'Signed ESP receipt and unsubscribe callbacks',
};

const KEY_RESPONSES: Record<string, string> = {
  '/api/v1/research/topics': 'TopicPage',
  '/api/v1/research/signals': 'SignalPage',
  '/api/v1/research/insights': 'InsightPage',
  '/api/v1/research/topics/{id}/reports': 'ReportPage',
  '/api/v1/research/topics/{id}': 'ResearchTopic',
  '/api/v1/research/reports/{id}': 'ResearchReport',
};

function tagFor(path: string): string {
  if (path.startsWith('/api/v1/research')) return 'research';
  if (path.startsWith('/api/v1/crm')) return 'crm';
  if (path.startsWith('/api/v1/match')) return 'match';
  if (path.startsWith('/api/v1/outreach')) return 'outreach';
  if (path.startsWith('/api/v1/sales')) return 'sales';
  if (path === '/mcp') return 'mcp';
  if (path.startsWith('/pub/')) return 'callbacks';
  return 'system';
}

function operationId(method: string, path: string): string {
  return `${method}_${path.replace(/[{}]/g, '').replace(/[^a-zA-Z0-9]+/g, '_')}`.replace(
    /_+/g,
    '_',
  ).replace(/_$/, '');
}

function summary(method: string, path: string): string {
  const name = path.split('/').filter(Boolean).slice(-1)[0] ?? 'root';
  const verb = method === 'GET' ? 'Read' : method === 'POST' ? 'Create or act on' : method;
  return `${verb} ${name}`;
}

function securityFor(path: string): Record<string, string[]>[] | undefined {
  if (path === '/mcp') return [{ mcpBearer: [] }];
  if (path.startsWith('/api/v1/')) return [{ bearerAuth: [] }];
  return undefined;
}

function pathParameters(path: string): unknown[] {
  return [...path.matchAll(/\{([^}]+)\}/g)].map((match) => ({
    name: match[1],
    in: 'path',
    required: true,
    schema: { type: 'string' },
  }));
}

function successSchema(path: string, method: string): Record<string, unknown> {
  const key = KEY_RESPONSES[path];
  if (key && method === 'GET') return { $ref: `#/components/schemas/${key}` };
  if (method === 'GET' && path.startsWith('/api/v1/')) {
    return { $ref: '#/components/schemas/Page' };
  }
  return { type: 'object', additionalProperties: true };
}

/** Build an OpenAPI 3.1 document from the routes Hono actually registered. */
export function buildOpenApi(
  routes: readonly RouterRoute[],
  options: { version: string; serverUrl?: string } = { version: '0.1.0' },
): Record<string, unknown> {
  const paths: Record<string, Record<string, Operation>> = {};
  for (const route of routes) {
    if (route.method === 'ALL') continue;
    const fullPath = (`${route.basePath === '/' ? '' : route.basePath}${route.path}` || '/').replace(
      /:([A-Za-z0-9_]+)/g,
      '{$1}',
    );
    if (!fullPath.startsWith('/')) continue;
    if (fullPath === '/docs' || fullPath === '/openapi.json') continue;
    if (!fullPath.startsWith('/api/v1/') && fullPath !== '/mcp' && !fullPath.startsWith('/pub/')) {
      // Keep health and metrics in the contract as system operations.
      if (fullPath !== '/healthz' && fullPath !== '/livez' && fullPath !== '/readyz' && fullPath !== '/metrics') {
        continue;
      }
    }
    const method = route.method.toLowerCase();
    if (!['get', 'post', 'put', 'patch', 'delete'].includes(method)) continue;
    const parameters = pathParameters(fullPath);
    const op: Operation = {
      tags: [tagFor(fullPath)],
      summary: summary(method, fullPath),
      operationId: operationId(method, fullPath),
      responses: {
        '2XX': {
          description: 'Success',
          content: { 'application/json': { schema: successSchema(fullPath, method) } },
        },
        400: { $ref: '#/components/responses/BadRequest' },
        401: { $ref: '#/components/responses/Unauthorized' },
        404: { $ref: '#/components/responses/NotFound' },
        409: { $ref: '#/components/responses/Conflict' },
        422: { $ref: '#/components/responses/Unprocessable' },
        '5XX': { $ref: '#/components/responses/Internal' },
      },
    };
    if (parameters.length > 0) op.parameters = parameters;
    const security = securityFor(fullPath);
    if (security) op.security = security;
    if (method === 'post' || method === 'put' || method === 'patch') {
      op.requestBody = {
        required: false,
        content: { 'application/json': { schema: { type: 'object', additionalProperties: true } } },
      };
    }
    paths[fullPath] ??= {};
    paths[fullPath]![method] = op;
  }

  return {
    openapi: '3.1.0',
    info: {
      title: 'growth-os API',
      version: options.version,
      description:
        'Read-only research plus CRM, matching, outreach and sales operations. Every /api/v1 route uses Bearer auth; callbacks use HMAC signatures; /mcp uses its own token.',
    },
    servers: [{ url: options.serverUrl ?? '/' }],
    tags: Object.entries(TAGS).map(([name, description]) => ({ name, description })),
    paths,
    components: {
      securitySchemes: {
        bearerAuth: { type: 'http', scheme: 'bearer' },
        mcpBearer: { type: 'http', scheme: 'bearer' },
      },
      schemas: {
        Error: {
          type: 'object',
          required: ['code', 'message', 'retryable'],
          properties: {
            code: { type: 'string' },
            message: { type: 'string' },
            retryable: { type: 'boolean' },
          },
        },
        Page: {
          type: 'object',
          required: ['items', 'nextCursor'],
          properties: {
            items: { type: 'array', items: { type: 'object', additionalProperties: true } },
            nextCursor: { type: ['string', 'null'] },
          },
        },
        TopicPage: {
          type: 'object',
          required: ['items', 'nextCursor'],
          properties: {
            items: { type: 'array', items: { $ref: '#/components/schemas/ResearchTopic' } },
            nextCursor: { type: ['string', 'null'] },
          },
        },
        SignalPage: {
          type: 'object',
          required: ['items', 'nextCursor'],
          properties: {
            items: { type: 'array', items: { $ref: '#/components/schemas/Signal' } },
            nextCursor: { type: ['string', 'null'] },
          },
        },
        InsightPage: {
          type: 'object',
          required: ['items', 'nextCursor'],
          properties: {
            items: { type: 'array', items: { $ref: '#/components/schemas/Insight' } },
            nextCursor: { type: ['string', 'null'] },
          },
        },
        ReportPage: {
          type: 'object',
          required: ['items', 'nextCursor'],
          properties: {
            items: { type: 'array', items: { $ref: '#/components/schemas/ResearchReport' } },
            nextCursor: { type: ['string', 'null'] },
          },
        },
        ResearchTopic: {
          type: 'object',
          required: ['id', 'title', 'keywords', 'signalTypes', 'language', 'status'],
          properties: {
            id: { type: 'string' },
            title: { type: 'string' },
            description: { type: 'string' },
            keywords: { type: 'array', items: { type: 'string' } },
            signalTypes: { type: 'array', items: { type: 'string' } },
            language: { type: 'string' },
            status: { type: 'string', enum: ['draft', 'running', 'done', 'failed'] },
            createdAt: { type: 'string', format: 'date-time' },
            updatedAt: { type: 'string', format: 'date-time' },
          },
        },
        Signal: {
          type: 'object',
          required: ['id', 'topicId', 'title', 'url', 'score'],
          properties: {
            id: { type: 'string' },
            topicId: { type: 'string' },
            provider: { type: 'string' },
            signalType: { type: 'string' },
            title: { type: 'string' },
            content: { type: 'string' },
            url: { type: 'string' },
            score: { type: 'number' },
            scoreBreakdown: { type: 'object', additionalProperties: true },
            createdAt: { type: 'string', format: 'date-time' },
          },
        },
        Insight: {
          type: 'object',
          required: ['id', 'topicId', 'category', 'title', 'status'],
          properties: {
            id: { type: 'string' },
            topicId: { type: 'string' },
            category: { type: 'string' },
            title: { type: 'string' },
            summary: { type: 'string' },
            signalIds: { type: 'array', items: { type: 'string' } },
            status: { type: 'string', enum: ['pending_review', 'confirmed', 'rejected'] },
            createdAt: { type: 'string', format: 'date-time' },
            reviewedAt: { type: 'string', format: 'date-time' },
          },
        },
        ResearchReport: {
          type: 'object',
          required: ['id', 'topicId', 'version', 'mode', 'markdown'],
          properties: {
            id: { type: 'string' },
            topicId: { type: 'string' },
            version: { type: 'number' },
            mode: { type: 'string' },
            stats: { type: 'object', additionalProperties: true },
            topSignals: { type: 'array', items: { $ref: '#/components/schemas/Signal' } },
            insights: { type: 'array', items: { $ref: '#/components/schemas/Insight' } },
            markdown: { type: 'string' },
            generatedAt: { type: 'string', format: 'date-time' },
          },
        },
      },
      responses: {
        BadRequest: { description: 'Validation failed', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
        Unauthorized: { description: 'Missing or invalid bearer token', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
        NotFound: { description: 'Resource not found', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
        Conflict: { description: 'State transition conflict', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
        Unprocessable: { description: 'Dependency or credential missing', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
        Internal: { description: 'Internal error (details are logged server-side)', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
      },
    },
  };
}

export function swaggerHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>growth-os API</title>
<link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5/swagger-ui.css">
</head>
<body>
<div id="swagger-ui"></div>
<script src="https://unpkg.com/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
<script>SwaggerUIBundle({url:'/openapi.json',dom_id:'#swagger-ui',deepLinking:true});</script>
</body>
</html>`;
}
