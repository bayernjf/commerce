import { ZeusClient, ZeusClientError, type DecisionResponse } from 'zeus-client';
import { CommerceError } from '../util/errors.js';
import type { CommerceDecision, CommerceDecisionInput, DecisionPort } from './types.js';
import type { ServiceCredentialProvider } from './service-credential-provider.js';

export interface ZeusDecisionClientOptions {
  baseUrl: string;
  /** Static bearer token (M3 dual-run fallback; removed in M4). Mutually exclusive with credentialProvider. */
  token?: string;
  /** Rotating service-identity credential pulled from model-hub. Mutually exclusive with token. */
  credentialProvider?: ServiceCredentialProvider;
  timeoutMs?: number;
}

/**
 * Real DecisionPort over zeus-client (the typed bearer client delivered in
 * M1). commerce-os never grades locally; when zeus is unreachable or rejects
 * a transport-level call, the action fails closed with DECISION_UNAVAILABLE
 * (503, retryable) rather than guessing a grade.
 *
 * The bearer credential may be a static token or a rotating service identity.
 * When a provider is supplied the client is rebuilt lazily on token rotation;
 * the 900s TTL is refreshed ahead of expiry so an in-flight call never presents
 * an expired credential.
 */
export class ZeusDecisionClient implements DecisionPort {
  private client: ZeusClient | undefined;
  private currentToken: string | undefined;
  private readonly baseUrl: string;
  private readonly staticToken: string | undefined;
  private readonly provider: ServiceCredentialProvider | undefined;
  private readonly timeoutMs: number | undefined;

  constructor(options: ZeusDecisionClientOptions) {
    if (!options.token && !options.credentialProvider) {
      throw new TypeError('ZeusDecisionClient: token or credentialProvider is required');
    }
    this.baseUrl = options.baseUrl;
    this.staticToken = options.token;
    this.provider = options.credentialProvider;
    this.timeoutMs = options.timeoutMs;
  }

  private async ensureClient(): Promise<ZeusClient> {
    const token = await this.resolveToken();
    if (!this.client || token !== this.currentToken) {
      this.currentToken = token;
      this.client = new ZeusClient({
        baseUrl: this.baseUrl,
        token,
        ...(this.timeoutMs ? { timeoutMs: this.timeoutMs } : {}),
      });
    }
    return this.client;
  }

  private async resolveToken(): Promise<string> {
    if (this.provider) return this.provider.getToken();
    if (this.staticToken) return this.staticToken;
    throw new CommerceError('CREDENTIAL_MISSING', 'decision credential is not configured', false);
  }

  async decide(input: CommerceDecisionInput): Promise<CommerceDecision> {
    try {
      const client = await this.ensureClient();
      const response = await client.decide({
        intent: input.intent,
        domain: input.domain,
        ...(input.amount ? { amount: input.amount } : {}),
        ...(input.impact ? { impact: input.impact } : {}),
        ...(input.reversibility ? { reversibility: input.reversibility } : {}),
        ...(input.riskTags ? { riskTags: input.riskTags } : {}),
        ...(input.proposal !== undefined ? { proposal: input.proposal } : {}),
        ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
      });
      return this.map(response);
    } catch (err) {
      throw this.wrap(err);
    }
  }

  async approve(decisionId: string, approver: string, comment?: string): Promise<CommerceDecision> {
    try {
      const client = await this.ensureClient();
      const response = await client.approve(decisionId, { decision: 'approve', approver, ...(comment ? { comment } : {}) });
      return this.map(response);
    } catch (err) {
      throw this.wrap(err);
    }
  }

  async reject(decisionId: string, approver: string, comment?: string): Promise<CommerceDecision> {
    try {
      const client = await this.ensureClient();
      const response = await client.approve(decisionId, { decision: 'reject', approver, ...(comment ? { comment } : {}) });
      return this.map(response);
    } catch (err) {
      throw this.wrap(err);
    }
  }

  private map(response: DecisionResponse): CommerceDecision {
    return {
      decisionId: response.decisionId,
      grade: response.grade,
      mode: response.mode,
      status: response.status,
      ruleId: response.ruleId,
      auditSeq: response.auditSeq,
    };
  }

  private wrap(err: unknown): CommerceError {
    if (err instanceof CommerceError) return err;
    if (err instanceof ZeusClientError) {
      // A business-level rejection (e.g. already decided) is non-retryable;
      // transport/5xx is retryable.
      return new CommerceError(
        'DECISION_UNAVAILABLE',
        `decision kernel rejected the request: ${err.message}`,
        err.retryable,
        { code: err.code, status: err.status },
      );
    }
    return new CommerceError('DECISION_UNAVAILABLE', `decision kernel call failed: ${(err as Error).message}`, true);
  }
}
