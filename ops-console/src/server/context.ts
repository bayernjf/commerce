import { loadConfig, type Config } from './config.js';
import { CommerceUpstream } from './upstream/commerce.js';
import { ModelHubUpstream } from './upstream/model-hub.js';
import { ServiceCredentialProvider } from './upstream/service-credential-provider.js';
import { ZeusUpstream } from './upstream/zeus.js';

export interface ServerContext {
  config: Config;
  zeus: ZeusUpstream;
  commerce: CommerceUpstream;
  modelHub: ModelHubUpstream;
}

let instance: ServerContext | null = null;

/** Singleton upstream clients; process-local, tokens stay server-side. */
export function getContext(): ServerContext {
  if (instance) return instance;
  const config = loadConfig();
  // One rotating credential covers both zeus and commerce-os: model-hub mints
  // a single JWT whose aud/scope are the union of this project's enabled
  // grants. Commerce-os no longer accepts a static fallback, so an unset
  // MODEL_HUB_TOKEN leaves its upstream calls fail-closed with 503.
  const credential = config.modelHub.token
    ? new ServiceCredentialProvider({
        hubUrl: config.modelHub.baseUrl,
        projectToken: config.modelHub.token,
      })
    : undefined;
  instance = {
    config,
    zeus: new ZeusUpstream(config.zeus.baseUrl, credential ?? config.zeus.token),
    commerce: new CommerceUpstream(config.commerce.baseUrl, credential),
    modelHub: new ModelHubUpstream(
      config.modelHub.baseUrl,
      config.modelHub.username,
      config.modelHub.password,
    ),
  };
  return instance;
}

/** Test-only factory. */
export function createContext(overrides: {
  zeus: ZeusUpstream;
  commerce: CommerceUpstream;
  modelHub?: ModelHubUpstream;
  config?: Config;
}): ServerContext {
  const config = overrides.config ?? loadConfig();
  return {
    config,
    zeus: overrides.zeus,
    commerce: overrides.commerce,
    modelHub:
      overrides.modelHub ??
      new ModelHubUpstream(
        config.modelHub.baseUrl,
        config.modelHub.username,
        config.modelHub.password,
      ),
  };
}
