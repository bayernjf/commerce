import { CommerceError } from '../util/errors.js';

// Pulls a short-lived service-identity JWT from model-hub and caches it with a
// refresh window, so a long-lived caller can present a rotating credential to
// its audience services instead of a shared static token.

const DEFAULT_REFRESH_AHEAD_MS = 60_000;

export interface ServiceCredentialProviderConfig {
  /** model-hub base URL (no trailing slash). */
  hubUrl: string;
  /** Caller's per-project token, used once to authenticate the pull. */
  projectToken: string;
  /** How early to refresh before the credential's TTL elapses. */
  refreshAheadMs?: number;
}

interface PullResponse {
  credential: string | null;
  expires_in: number | null;
  grants: { audience: string; scopes: string[] }[];
}

export class ServiceCredentialProvider {
  private token: string | undefined;
  private expiresAtMs = 0;

  constructor(private readonly config: ServiceCredentialProviderConfig) {}

  async getToken(): Promise<string> {
    const now = Date.now();
    if (this.token && now < this.expiresAtMs) {
      return this.token;
    }
    const pulled = await this.pull();
    if (!pulled.credential || !pulled.expires_in) {
      throw new CommerceError(
        'DECISION_UNAVAILABLE',
        'model-hub returned no service credential for this project',
        true,
      );
    }
    this.token = pulled.credential;
    const refreshAheadMs = this.config.refreshAheadMs ?? DEFAULT_REFRESH_AHEAD_MS;
    this.expiresAtMs = now + pulled.expires_in * 1000 - refreshAheadMs;
    return this.token;
  }

  private async pull(): Promise<PullResponse> {
    const url = `${this.config.hubUrl.replace(/\/$/, '')}/pub/v1/service-credentials`;
    let res: Response;
    try {
      res = await fetch(url, {
        headers: { authorization: `Bearer ${this.config.projectToken}` },
      });
    } catch (err) {
      throw new CommerceError(
        'DECISION_UNAVAILABLE',
        `credential pull failed: ${(err as Error).message}`,
        true,
      );
    }
    if (!res.ok) {
      throw new CommerceError(
        'DECISION_UNAVAILABLE',
        `credential pull rejected: ${res.status}`,
        res.status >= 500,
      );
    }
    return (await res.json()) as PullResponse;
  }
}
