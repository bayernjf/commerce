import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../../src/execution/config.js';

const PUBLISH = 'GROWTH_ENABLE_PUBLISH';
const GITHUB = 'GA_GITHUB_MODE';

function clean() {
  delete process.env[PUBLISH];
  delete process.env[GITHUB];
}

describe('GROWTH_ENABLE_PUBLISH gate (permissions isolation)', () => {
  afterEach(clean);

  it('defaults to publish disabled: GA_GITHUB_MODE=online is gated off', () => {
    process.env[GITHUB] = 'online';
    const c = loadConfig();
    expect(c.publishEnabled).toBe(false);
    expect(c.githubMode).toBe('off');
  });

  it('enables the real publisher only with both switches on', () => {
    process.env[PUBLISH] = 'true';
    process.env[GITHUB] = 'online';
    const c = loadConfig();
    expect(c.publishEnabled).toBe(true);
    expect(c.githubMode).toBe('online');
  });

  it('keeps github off when GA_GITHUB_MODE is off even if publish is enabled', () => {
    process.env[PUBLISH] = 'true';
    process.env[GITHUB] = 'off';
    const c = loadConfig();
    expect(c.publishEnabled).toBe(true);
    expect(c.githubMode).toBe('off');
  });

  it('stays gated off when publish is explicitly false', () => {
    process.env[PUBLISH] = 'false';
    process.env[GITHUB] = 'online';
    const c = loadConfig();
    expect(c.publishEnabled).toBe(false);
    expect(c.githubMode).toBe('off');
  });
});
