import { Hono } from 'hono';
import type { LeadService } from '../crm/lead-service.js';
import { secureEqual } from '../util/hash.js';
import { authorizeServiceCredential, verifyServiceCredential } from '../auth/service-identity.js';
import { growthOnError } from './on-error.js';

export interface McpAppDeps {
  service: LeadService;
  mcpToken?: string | undefined;
  serviceIdentityVerifyKey?: string | undefined;
}

const PROTOCOL_VERSION = '2025-03-26';

// Minimal MCP streamable-HTTP server (JSON-RPC 2.0 over POST). Exposes exactly
// one read-only tool — crm.listDueFollowups — for the zeus connector watch.
// tools/call returns a structured result (not content-wrapped) so zeus can read
// `dueCount` through its bounded dot-path reader.
export function createMcpApp(deps: McpAppDeps): Hono {
  const app = new Hono();

  // Same contract as the other HTTP apps: GrowthError bodies pass through,
  // unknown exceptions return a generic ProblemDetails 500 (no leak).
  app.onError(growthOnError);

  app.post('/mcp', async (c) => {
    // Fail-closed (2026-11-02 review P2-2): without either the operator token
    // or the service-identity verify key, the endpoint is disabled outright
    // instead of exposing CRM followups (which carry reply text) to anonymous
    // callers.
    if (!deps.mcpToken && !deps.serviceIdentityVerifyKey) {
      return c.json(
        { jsonrpc: '2.0', id: null, error: { code: -32001, message: 'unauthorized: GROWTH_MCP_TOKEN is not configured' } },
        401,
      );
    }
    const header = c.req.header('Authorization') ?? '';
    let authorized = false;
    if (deps.mcpToken && secureEqual(header, `Bearer ${deps.mcpToken}`)) {
      authorized = true;
    } else if (deps.serviceIdentityVerifyKey && header.startsWith('Bearer ')) {
      const claims = verifyServiceCredential(deps.serviceIdentityVerifyKey, header.slice(7));
      if (
        claims &&
        authorizeServiceCredential(claims, 'growth-os', 'growth-os:mcp:read', Math.floor(Date.now() / 1000))
      ) {
        authorized = true;
      }
    }
    if (!authorized) {
      return c.json(
        { jsonrpc: '2.0', id: null, error: { code: -32001, message: 'unauthorized' } },
        401,
      );
    }

    const body = (await c.req.json().catch(() => null)) as {
      id?: number | string | null;
      method?: string;
      params?: Record<string, unknown>;
    } | null;
    const id = body?.id ?? null;
    const method = body?.method ?? '';

    const result = (value: unknown) => c.json({ jsonrpc: '2.0', id, result: value });
    const rpcError = (code: number, message: string) =>
      c.json({ jsonrpc: '2.0', id, error: { code, message } });

    switch (method) {
      case 'initialize':
        return result({
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: 'growth-os', version: '0.1.0' },
        });
      case 'notifications/initialized':
        // Notification: no id, empty 202.
        return new Response(null, { status: 202 });
      case 'tools/list':
        return result({
          tools: [
            {
              name: 'crm.listDueFollowups',
              description: 'List due (past due_at, not yet done) CRM followups.',
              inputSchema: { type: 'object', properties: {} },
            },
          ],
        });
      case 'tools/call': {
        const name = body?.params?.name;
        if (name !== 'crm.listDueFollowups') {
          return rpcError(-32602, `unknown tool: ${String(name)}`);
        }
        const followups = await deps.service.listDueFollowups();
        return result({ dueCount: followups.length, followups });
      }
      default:
        return rpcError(-32601, `method not found: ${method}`);
    }
  });

  return app;
}
