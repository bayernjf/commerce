// Zeus decision client registry. Mirrors growth-os provider/decision registry:
//   - off (default)  -> deterministic OfflineZeusClient (zero network).
//   - online + url/token -> OnlineZeusClient over fetch.
//   - online without url/token -> RejectingZeusClient (422 on any call); it is
//     never silently downgraded to the offline fixture.

import type { AppConfig } from '../../config.js';
import { ServiceCredentialProvider } from '../../../auth/service-credential-provider.js';
import { OfflineZeusClient } from './offline.js';
import { OnlineZeusClient } from './http.js';
import { RejectingZeusClient } from './rejecting.js';
import type { ZeusDecisionClient } from './types.js';

export function createZeusDecisionClient(config: AppConfig): ZeusDecisionClient {
  if (config.zeusMode === 'online') {
    const provider =
      config.modelHubUrl && config.modelHubToken
        ? new ServiceCredentialProvider({ hubUrl: config.modelHubUrl, projectToken: config.modelHubToken })
        : undefined;
    if (!config.zeusUrl || (!config.zeusToken && !provider)) {
      return new RejectingZeusClient(
        'GA_ZEUS_MODE=online requires GA_ZEUS_URL and a zeus credential',
      );
    }
    return new OnlineZeusClient({
      baseUrl: config.zeusUrl,
      ...(config.zeusToken ? { token: config.zeusToken } : {}),
      ...(provider ? { credentialProvider: provider } : {}),
    });
  }
  return new OfflineZeusClient();
}
