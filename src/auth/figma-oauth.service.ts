import {
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const FIGMA_AUTHORIZATION_URL = 'https://www.figma.com/oauth';
export const FIGMA_TOKEN_URL = 'https://api.figma.com/v1/oauth/token';
export const FIGMA_PROFILE_URL = 'https://api.figma.com/v1/me';

// Minimum scope needed for GET /v1/me. Figma login never reads files.
export const FIGMA_SCOPE = 'current_user:read';

const STATE_TTL_MS = 10 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 10_000;
// Stored inside the signed `oauth-state` cookie session, like Passport's
// Google state. The cookie itself expires after 10 minutes.
const SESSION_KEY = 'figmaOAuth';

export interface FigmaIdentity {
  figmaId: string;
  email: string;
  name: string;
}

interface FigmaSettings {
  clientId: string;
  clientSecret: string;
  callbackUrl: string;
}

interface FigmaOAuthState {
  state: string;
  verifier: string;
  issuedAt: number;
}

export type OAuthSession = Record<string, unknown>;

function isFigmaOAuthState(value: unknown): value is FigmaOAuthState {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate['state'] === 'string' &&
    typeof candidate['verifier'] === 'string' &&
    typeof candidate['issuedAt'] === 'number'
  );
}

function safeEqual(left: string, right: string): boolean {
  const received = Buffer.from(left, 'utf8');
  const expected = Buffer.from(right, 'utf8');
  return received.length === expected.length && timingSafeEqual(received, expected);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Figma OAuth 2.0 authorization-code flow.
 *
 * Figma is not an OIDC provider, so there is no Passport strategy. The flow
 * uses the same signed `oauth-state` cookie session as Google and adds S256
 * PKCE. Per Figma's docs the token endpoint expects HTTP Basic client
 * authentication, so the exchange is performed directly instead of through
 * passport-oauth2 (which posts the secret in the request body).
 */
@Injectable()
export class FigmaOAuthService {
  constructor(private readonly config: ConfigService) {}

  isConfigured(): boolean {
    return this.settings() !== null;
  }

  authorizationUrl(session: OAuthSession): string {
    const settings = this.settingsOrThrow();
    const state = randomBytes(32).toString('base64url');
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');

    session[SESSION_KEY] = {
      state,
      verifier,
      issuedAt: Date.now(),
    } satisfies FigmaOAuthState;

    const url = new URL(FIGMA_AUTHORIZATION_URL);
    url.searchParams.set('client_id', settings.clientId);
    url.searchParams.set('redirect_uri', settings.callbackUrl);
    url.searchParams.set('scope', FIGMA_SCOPE);
    url.searchParams.set('state', state);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('code_challenge', challenge);
    url.searchParams.set('code_challenge_method', 'S256');
    return url.toString();
  }

  async exchangeCode(
    session: OAuthSession,
    code: string,
    state: string,
  ): Promise<FigmaIdentity> {
    const settings = this.settingsOrThrow();
    const stored = session[SESSION_KEY];
    // State is single-use: clear it before any network call.
    delete session[SESSION_KEY];

    if (!isFigmaOAuthState(stored)) {
      throw new UnauthorizedException('Missing Figma OAuth state');
    }
    if (Date.now() - stored.issuedAt > STATE_TTL_MS) {
      throw new UnauthorizedException('Expired Figma OAuth state');
    }
    if (!safeEqual(state, stored.state)) {
      throw new UnauthorizedException('Invalid Figma OAuth state');
    }

    const accessToken = await this.requestAccessToken(settings, code, stored.verifier);
    return this.requestProfile(accessToken);
  }

  private settings(): FigmaSettings | null {
    const clientId = this.config.get<string>('FIGMA_CLIENT_ID')?.trim();
    const clientSecret = this.config.get<string>('FIGMA_CLIENT_SECRET')?.trim();
    const callbackUrl = this.config.get<string>('FIGMA_CALLBACK_URL')?.trim();
    if (!clientId || !clientSecret || !callbackUrl) return null;
    return { clientId, clientSecret, callbackUrl };
  }

  private settingsOrThrow(): FigmaSettings {
    const settings = this.settings();
    if (!settings) {
      throw new ServiceUnavailableException('Figma login is not configured');
    }
    return settings;
  }

  private async requestAccessToken(
    settings: FigmaSettings,
    code: string,
    verifier: string,
  ): Promise<string> {
    const basic = Buffer.from(
      `${settings.clientId}:${settings.clientSecret}`,
      'utf8',
    ).toString('base64');

    const body = new URLSearchParams({
      redirect_uri: settings.callbackUrl,
      code,
      grant_type: 'authorization_code',
      code_verifier: verifier,
    });

    const response = await this.request(FIGMA_TOKEN_URL, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        Authorization: `Basic ${basic}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body,
    });

    if (!response.ok) {
      throw new UnauthorizedException(
        `Figma token exchange failed (${response.status})`,
      );
    }

    const payload = await this.parseJson(response);
    if (!isRecord(payload) || typeof payload['access_token'] !== 'string' || payload['access_token'] === '') {
      throw new UnauthorizedException('Figma did not return an access token');
    }
    return payload['access_token'];
  }

  private async requestProfile(accessToken: string): Promise<FigmaIdentity> {
    const response = await this.request(FIGMA_PROFILE_URL, {
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
    });

    if (!response.ok) {
      throw new UnauthorizedException(`Figma profile request failed (${response.status})`);
    }

    const payload = await this.parseJson(response);
    if (!isRecord(payload)) {
      throw new UnauthorizedException('Figma returned an invalid profile');
    }

    const rawId = payload['id'];
    const figmaId =
      typeof rawId === 'string'
        ? rawId
        : typeof rawId === 'number'
          ? String(rawId)
          : null;
    const email =
      typeof payload['email'] === 'string' ? payload['email'].trim().toLowerCase() : '';

    if (!figmaId || !email) {
      throw new UnauthorizedException('Figma did not provide an email address');
    }

    const handle =
      typeof payload['handle'] === 'string' ? payload['handle'].trim() : '';
    const name = handle || email.split('@')[0] || 'Figma user';

    return { figmaId, email, name };
  }

  private async request(url: string, init: RequestInit): Promise<Response> {
    try {
      return await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      // Network failures and timeouts are OAuth failures, not 500s.
      throw new UnauthorizedException('Figma OAuth request failed');
    }
  }

  private async parseJson(response: Response): Promise<unknown> {
    try {
      return await response.json();
    } catch {
      throw new UnauthorizedException('Figma returned an invalid response');
    }
  }
}
