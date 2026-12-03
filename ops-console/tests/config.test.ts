import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig, resetConfigCache } from '../src/server/config.js';

/** Secrets that must never fall back to a hardcoded default. Static upstream
 *  tokens are intentionally excluded: service-identity credentials replace
 *  them, so they are optional during and after the M4 migration. */
const REQUIRED_SECRETS = [
  'OPS_SESSION_SECRET',
  'OPS_OWNER_PASSWORD',
  'OPS_OPERATOR_PASSWORD',
] as const;

const SECRET_VALUES: Record<string, string> = {
  OPS_SESSION_SECRET: 'test-session-secret',
  OPS_OWNER_PASSWORD: 'test-owner-password',
  OPS_OPERATOR_PASSWORD: 'test-operator-password',
  ZEUS_INTERNAL_TOKEN: 'test-zeus-token',
};

const ALL_SECRETS = [...REQUIRED_SECRETS, 'ZEUS_INTERNAL_TOKEN', 'MODEL_HUB_TOKEN'] as const;

const ORIGINAL_ENV: Record<string, string | undefined> = {};
for (const name of ALL_SECRETS) {
  ORIGINAL_ENV[name] = process.env[name];
}

beforeEach(() => {
  for (const [name, value] of Object.entries(SECRET_VALUES)) {
    process.env[name] = value;
  }
  resetConfigCache();
});

afterEach(() => {
  for (const [name, value] of Object.entries(ORIGINAL_ENV)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  resetConfigCache();
});

describe('config fail-closed on missing secrets', () => {
  it('loads when every required secret is present', () => {
    const cfg = loadConfig();
    expect(cfg.sessionSecret).toBe('test-session-secret');
    expect(cfg.accounts.owner.password).toBe('test-owner-password');
    expect(cfg.accounts.operator.password).toBe('test-operator-password');
    expect(cfg.zeus.token).toBe('test-zeus-token');
    expect(cfg.commerce).toEqual({ baseUrl: 'http://127.0.0.1:3021' });
  });

  it('keeps non-sensitive defaults for non-secret config', () => {
    const cfg = loadConfig();
    expect(cfg.host).toBe('127.0.0.1');
    expect(cfg.port).toBe(3022);
    expect(cfg.accounts.owner.username).toBe('owner');
    expect(cfg.zeus.baseUrl).toBe('http://127.0.0.1:3020');
  });

  for (const name of REQUIRED_SECRETS) {
    it(`refuses to start when ${name} is missing`, () => {
      delete process.env[name];
      resetConfigCache();
      expect(() => loadConfig()).toThrow(new RegExp(`Missing required secret env ${name}`));
    });

    it(`refuses to start when ${name} is empty`, () => {
      process.env[name] = '';
      resetConfigCache();
      expect(() => loadConfig()).toThrow(new RegExp(`Missing required secret env ${name}`));
    });
  }

  it('allows an empty zeus static token when model-hub credential mode is configured', () => {
    delete process.env.ZEUS_INTERNAL_TOKEN;
    process.env.MODEL_HUB_TOKEN = 'test-project-token';
    resetConfigCache();
    const cfg = loadConfig();
    expect(cfg.zeus.token).toBeUndefined();
    expect(cfg.commerce).toEqual({ baseUrl: 'http://127.0.0.1:3021' });
    expect(cfg.modelHub.token).toBe('test-project-token');
  });
});
