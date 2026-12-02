// Pulls a short-lived service-identity JWT from model-hub and caches it with a
// refresh window, so the zeus connector presents a rotating credential instead
// of the shared static zeus token.

const DEFAULT_REFRESH_AHEAD_MS = 60_000;

export interface ServiceCredentialProviderConfig {
  hubUrl: string;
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
      throw new Error('model-hub returned no service credential for this project');
    }
    this.token = pulled.credential;
    this.expiresAtMs = now + pulled.expires_in * 1000 - (this.config.refreshAheadMs ?? DEFAULT_REFRESH_AHEAD_MS);
    return this.token;
  }

  private async pull(): Promise<PullResponse> {
    const url = `${this.config.hubUrl.replace(/\/$/, '')}/pub/v1/service-credentials`;
    const res = await fetch(url, { headers: { authorization: `Bearer ${this.config.projectToken}` } });
    if (!res.ok) {
      throw new Error(`credential pull rejected: ${res.status}`);
    }
    return (await res.json()) as PullResponse;
  }
}
