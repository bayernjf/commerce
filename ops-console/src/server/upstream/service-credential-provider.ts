import { UpstreamError } from './http.js';

// Pulls a short-lived service-identity JWT from model-hub and caches it with a
// refresh window, so the console presents a rotating credential to zeus and
// commerce-os instead of a shared static token.

const DEFAULT_REFRESH_AHEAD_MS = 60_000;

/** Anything that can supply a bearer token on demand (static or rotating). */
export interface TokenSource {
  getToken(): Promise<string>;
}

export interface ServiceCredentialProviderConfig {
  /** model-hub base URL (no trailing slash). */
  hubUrl: string;
  /** Caller's per-project token, used once to authenticate the pull. */
  projectToken: string;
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
      throw new UpstreamError(503, 'UPSTREAM_UNAVAILABLE', 'model-hub returned no service credential for this project');
    }
    this.token = pulled.credential;
    this.expiresAtMs = now + pulled.expires_in * 1000 - (this.config.refreshAheadMs ?? DEFAULT_REFRESH_AHEAD_MS);
    return this.token;
  }

  private async pull(): Promise<PullResponse> {
    const url = `${this.config.hubUrl.replace(/\/$/, '')}/pub/v1/service-credentials`;
    let res: Response;
    try {
      res = await fetch(url, { headers: { authorization: `Bearer ${this.config.projectToken}` } });
    } catch (thrown) {
      const cause = thrown instanceof Error ? (thrown.stack ?? thrown.message) : String(thrown);
      console.error(`[ops-console] credential pull from ${url} unreachable: ${cause}`);
      throw new UpstreamError(503, 'UPSTREAM_UNAVAILABLE', 'upstream unavailable');
    }
    if (!res.ok) {
      throw new UpstreamError(res.status, 'UPSTREAM_ERROR', `credential pull rejected: ${res.status}`);
    }
    return (await res.json()) as PullResponse;
  }
}
