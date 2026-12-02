import { describe, expect, it } from 'vitest';
import { parseManualCode } from '../../../src/execution/cli/gsc-auth.js';

const STATE = 'expected-state';

describe('GSC manual authorization fallback', () => {
  it('extracts a code from a redirect URL and verifies state', () => {
    expect(
      parseManualCode('http://127.0.0.1:53682/?code=4/abc&state=expected-state', STATE),
    ).toBe('4/abc');
  });

  it('accepts a raw authorization code', () => {
    expect(parseManualCode('  4/raw-code  ', STATE)).toBe('4/raw-code');
  });

  it('rejects a mismatched state', () => {
    expect(() =>
      parseManualCode('http://127.0.0.1:53682/?code=4/abc&state=stale', STATE),
    ).toThrow(/state mismatch/);
  });

  it('rejects a redirect without a code', () => {
    expect(() => parseManualCode('http://127.0.0.1:53682/?state=expected-state', STATE)).toThrow(
      /no code parameter/,
    );
  });

  it('surfaces a consent error', () => {
    expect(() =>
      parseManualCode('http://127.0.0.1:53682/?error=access_denied&state=expected-state', STATE),
    ).toThrow(/error=access_denied/);
  });
});
