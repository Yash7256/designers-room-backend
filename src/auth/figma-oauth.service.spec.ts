import { ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FIGMA_AUTHORIZATION_URL,
  FIGMA_PROFILE_URL,
  FIGMA_SCOPE,
  FIGMA_TOKEN_URL,
  FigmaOAuthService,
  type FigmaIdentity,
} from './figma-oauth.service.js';

const CALLBACK_URL = 'https://auth.anviklabs.site/auth/figma/callback';

type Session = Record<string, unknown>;

function configService(values: Record<string, string> = {}): ConfigService {
  return {
    get: (key: string) => values[key],
  } as unknown as ConfigService;
}

function configured(): ConfigService {
  return configService({
    FIGMA_CLIENT_ID: 'figma-client-id',
    FIGMA_CLIENT_SECRET: 'figma-client-secret',
    FIGMA_CALLBACK_URL: CALLBACK_URL,
  });
}

function startAuthorization(service: FigmaOAuthService): {
  url: URL;
  state: string;
  session: Session;
} {
  const session: Session = {};
  const url = new URL(service.authorizationUrl(session));
  const state = url.searchParams.get('state');
  expect(state).toBeTruthy();
  return { url, state: state!, session };
}

function storedState(session: Session): { state: string; verifier: string; issuedAt: number } {
  return session['figmaOAuth'] as { state: string; verifier: string; issuedAt: number };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const profile = {
  id: '1234567890',
  email: 'Ada@Example.com',
  handle: 'ada',
};

describe('FigmaOAuthService', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('reports whether the provider is configured', () => {
    expect(new FigmaOAuthService(configService()).isConfigured()).toBe(false);
    expect(new FigmaOAuthService(configured()).isConfigured()).toBe(true);
  });

  it('refuses to start a flow when unconfigured', () => {
    expect(() => new FigmaOAuthService(configService()).authorizationUrl({})).toThrow(
      ServiceUnavailableException,
    );
  });

  it('builds an authorization URL with state and an S256 PKCE challenge', () => {
    const service = new FigmaOAuthService(configured());
    const { url, state, session } = startAuthorization(service);

    expect(url.origin + url.pathname).toBe(FIGMA_AUTHORIZATION_URL);
    expect(url.searchParams.get('client_id')).toBe('figma-client-id');
    expect(url.searchParams.get('redirect_uri')).toBe(CALLBACK_URL);
    expect(url.searchParams.get('scope')).toBe(FIGMA_SCOPE);
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');

    const challenge = url.searchParams.get('code_challenge');
    const stored = storedState(session);
    expect(stored.state).toBe(state);
    expect(stored.verifier.length).toBeGreaterThanOrEqual(43);
    expect(challenge).toBe(createHash('sha256').update(stored.verifier).digest('base64url'));
  });

  it('rejects a callback with no stored state', async () => {
    const service = new FigmaOAuthService(configured());

    await expect(service.exchangeCode({}, 'code', 'state')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects a mismatched state before exchanging the code', async () => {
    const service = new FigmaOAuthService(configured());
    const { session } = startAuthorization(service);

    await expect(service.exchangeCode(session, 'code', 'wrong-state')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(session['figmaOAuth']).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects an expired state', async () => {
    const service = new FigmaOAuthService(configured());
    const { state, session } = startAuthorization(service);
    storedState(session).issuedAt = Date.now() - 11 * 60 * 1000;

    await expect(service.exchangeCode(session, 'code', state)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it('exchanges the code with HTTP Basic auth and the PKCE verifier, then reads the profile', async () => {
    const service = new FigmaOAuthService(configured());
    const { state, session } = startAuthorization(service);
    const verifier = storedState(session).verifier;

    vi.mocked(fetch)
      .mockResolvedValueOnce(jsonResponse({ access_token: 'figma-access-token' }))
      .mockResolvedValueOnce(jsonResponse(profile));

    const identity = await service.exchangeCode(session, 'auth-code', state);

    expect(identity).toEqual<FigmaIdentity>({
      figmaId: '1234567890',
      email: 'ada@example.com',
      name: 'ada',
    });

    const [tokenUrl, tokenInit] = vi.mocked(fetch).mock.calls[0]!;
    expect(tokenUrl).toBe(FIGMA_TOKEN_URL);
    expect(tokenInit?.method).toBe('POST');
    expect(tokenInit?.headers).toMatchObject({
      Authorization: `Basic ${Buffer.from('figma-client-id:figma-client-secret').toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    });
    const body = tokenInit?.body as URLSearchParams;
    expect(body.get('redirect_uri')).toBe(CALLBACK_URL);
    expect(body.get('code')).toBe('auth-code');
    expect(body.get('grant_type')).toBe('authorization_code');
    expect(body.get('code_verifier')).toBe(verifier);

    const [profileUrl, profileInit] = vi.mocked(fetch).mock.calls[1]!;
    expect(profileUrl).toBe(FIGMA_PROFILE_URL);
    expect(profileInit?.headers).toMatchObject({
      Authorization: 'Bearer figma-access-token',
    });
  });

  it('rejects a token response without an access token', async () => {
    const service = new FigmaOAuthService(configured());
    const { state, session } = startAuthorization(service);
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({}));

    await expect(service.exchangeCode(session, 'code', state)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('rejects a failed token exchange', async () => {
    const service = new FigmaOAuthService(configured());
    const { state, session } = startAuthorization(service);
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ error: 'invalid_grant' }, 400));

    await expect(service.exchangeCode(session, 'code', state)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('rejects a profile without an email address', async () => {
    const service = new FigmaOAuthService(configured());
    const { state, session } = startAuthorization(service);
    vi.mocked(fetch)
      .mockResolvedValueOnce(jsonResponse({ access_token: 'figma-access-token' }))
      .mockResolvedValueOnce(jsonResponse({ id: '123', handle: 'ada' }));

    await expect(service.exchangeCode(session, 'code', state)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('turns network failures into OAuth failures instead of server errors', async () => {
    const service = new FigmaOAuthService(configured());
    const { state, session } = startAuthorization(service);
    vi.mocked(fetch).mockRejectedValueOnce(new Error('network down'));

    await expect(service.exchangeCode(session, 'code', state)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });
});
