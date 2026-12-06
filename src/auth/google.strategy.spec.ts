import { UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import type { Profile } from 'passport-google-oauth20';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { GoogleStrategy } from './google.strategy.js';

const CALLBACK_URL = 'https://auth.anviklabs.site/auth/google/callback';

type StrategyMock = GoogleStrategy & {
  redirect: ReturnType<typeof vi.fn>;
  fail: ReturnType<typeof vi.fn>;
  error: ReturnType<typeof vi.fn>;
  success: ReturnType<typeof vi.fn>;
  _oauth2: { getOAuthAccessToken: ReturnType<typeof vi.fn> };
  userProfile: ReturnType<typeof vi.fn>;
};

function configService(): ConfigService {
  const values: Record<string, string> = {
    GOOGLE_CLIENT_ID: 'client-id',
    GOOGLE_CLIENT_SECRET: 'client-secret',
    GOOGLE_CALLBACK_URL: CALLBACK_URL,
  };

  return {
    getOrThrow: (key: string) => {
      const value = values[key];
      if (value === undefined) throw new Error(`Missing ${key}`);
      return value;
    },
  } as unknown as ConfigService;
}

function createStrategy(): StrategyMock {
  const strategy = new GoogleStrategy(configService()) as StrategyMock;
  strategy.redirect = vi.fn();
  strategy.fail = vi.fn();
  strategy.error = vi.fn();
  strategy.success = vi.fn();
  strategy._oauth2.getOAuthAccessToken = vi.fn();
  strategy.userProfile = vi.fn();
  return strategy;
}

function googleProfile(overrides: Record<string, unknown> = {}): Profile {
  return {
    id: 'google-id',
    displayName: 'Ada Lovelace',
    emails: [{ value: 'Ada@Example.com', verified: true }],
    _json: { email_verified: true },
    ...overrides,
  } as unknown as Profile;
}

function startAuthorization(strategy: StrategyMock): {
  state: string;
  verifier: string;
  session: Record<string, unknown>;
} {
  const req = { query: {}, session: {} } as unknown as Request;
  strategy.authenticate(req);

  expect(strategy.error).not.toHaveBeenCalled();
  expect(strategy.redirect).toHaveBeenCalledOnce();

  const location = new URL(strategy.redirect.mock.calls[0]![0] as string);
  const state = location.searchParams.get('state');
  expect(state).toBeTruthy();

  const session = req.session as Record<string, Record<string, { handle: string; code_verifier: string }>>;
  const stored = Object.values(session)[0]!['state']!;
  expect(stored.handle).toBe(state);

  return { state: state!, verifier: stored.code_verifier, session: req.session as Record<string, unknown> };
}

describe('GoogleStrategy', () => {
  it('requires and normalizes a verified Google email', () => {
    const identity = createStrategy().validate('', '', googleProfile());

    expect(identity).toEqual({
      googleId: 'google-id',
      email: 'ada@example.com',
      name: 'Ada Lovelace',
      emailVerified: true,
    });
  });

  it('marks an unverified Google email so AuthService rejects the login', () => {
    const identity = createStrategy().validate(
      '',
      '',
      googleProfile({ emails: [{ value: 'ada@example.com', verified: false }], _json: { email_verified: false } }),
    );

    expect(identity.emailVerified).toBe(false);
  });

  it('rejects a Google profile without an email', () => {
    const strategy = createStrategy();

    expect(() => strategy.validate('', '', googleProfile({ emails: [] }))).toThrow(UnauthorizedException);
  });

  it('sends state and an S256 PKCE challenge using the configured callback URL', () => {
    const strategy = createStrategy();
    const req = { query: {}, session: {} } as unknown as Request;

    strategy.authenticate(req);

    expect(strategy.error).not.toHaveBeenCalled();
    expect(strategy.redirect).toHaveBeenCalledOnce();
    const location = new URL(strategy.redirect.mock.calls[0]![0] as string);
    expect(location.origin + location.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(location.searchParams.get('redirect_uri')).toBe(CALLBACK_URL);
    expect(location.searchParams.get('code_challenge_method')).toBe('S256');

    const state = location.searchParams.get('state');
    const challenge = location.searchParams.get('code_challenge');
    expect(state).toBeTruthy();
    expect(challenge).toBeTruthy();

    const session = req.session as Record<string, Record<string, { handle: string; code_verifier: string }>>;
    const stored = Object.values(session)[0]!['state']!;
    expect(stored.handle).toBe(state);
    expect(stored.code_verifier.length).toBeGreaterThanOrEqual(43);
    expect(challenge).toBe(createHash('sha256').update(stored.code_verifier).digest('base64url'));
  });

  it('rejects a callback whose state does not match the signed cookie session', () => {
    const strategy = createStrategy();
    const { session } = startAuthorization(strategy);

    strategy.authenticate({ query: { code: 'code', state: 'wrong-state' }, session } as unknown as Request);

    expect(strategy.fail).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Invalid authorization request state.' }),
      403,
    );
    expect(strategy._oauth2.getOAuthAccessToken).not.toHaveBeenCalled();
  });

  it('exchanges the authorization code with the stored PKCE verifier', async () => {
    const strategy = createStrategy();
    const { state, verifier, session } = startAuthorization(strategy);
    const profile = googleProfile();

    strategy._oauth2.getOAuthAccessToken.mockImplementation(
      (_code: string, _params: unknown, callback: (...args: unknown[]) => void) => {
        callback(null, 'google-access-token', undefined, {});
      },
    );
    strategy.userProfile.mockImplementation(
      (_accessToken: string, done: (error: unknown, value?: Profile) => void) => {
        done(null, profile);
      },
    );

    strategy.authenticate({ query: { code: 'auth-code', state }, session } as unknown as Request);

    await vi.waitFor(() => expect(strategy.success).toHaveBeenCalledOnce());
    expect(strategy._oauth2.getOAuthAccessToken).toHaveBeenCalledWith(
      'auth-code',
      expect.objectContaining({ code_verifier: verifier, redirect_uri: CALLBACK_URL }),
      expect.any(Function),
    );
    expect(strategy.success).toHaveBeenCalledWith(
      {
        googleId: 'google-id',
        email: 'ada@example.com',
        name: 'Ada Lovelace',
        emailVerified: true,
      },
      expect.anything(),
    );
  });
});
