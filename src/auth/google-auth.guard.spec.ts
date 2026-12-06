import { describe, expect, it } from 'vitest';
import { googleFailureCode } from './google-auth.guard.js';

describe('Google OAuth failure mapping', () => {
  it('maps explicit user cancellation to a safe frontend code', () => {
    expect(googleFailureCode({ query: { error: 'access_denied' } } as never)).toBe('oauth-cancelled');
  });

  it('maps all other provider failures to a generic safe code', () => {
    expect(googleFailureCode({ query: { error: 'server_error' } } as never)).toBe('oauth-failed');
    expect(googleFailureCode({ query: {} } as never)).toBe('oauth-failed');
  });
});
