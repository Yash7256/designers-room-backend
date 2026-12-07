import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

const CALLBACK_PATH = /^\/auth\/(google|figma)\/callback(?:\/|\?|$)/;

function callbackProvider(originalUrl: string): string | null {
  return CALLBACK_PATH.exec(originalUrl)?.[1] ?? null;
}

@Injectable()
export class OAuthCallbackRedirectMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction): void {
    const hasOAuthState = (req.headers.cookie ?? '')
      .split(';')
      .some((part) => {
        const name = part.trim().split('=')[0];
        return name === 'oauth-state' || name === 'oauth-state.sig';
      });

    if (hasOAuthState) {
      next();
      return;
    }

    const webAppUrl = (process.env['WEB_APP_URL'] ?? 'http://localhost:3000').replace(/\/$/, '');
    const queryIndex = req.originalUrl.indexOf('?');
    const query = new URLSearchParams(queryIndex === -1 ? '' : req.originalUrl.slice(queryIndex + 1));
    const providerError = query.get('error');
    if (providerError) {
      res.redirect(`${webAppUrl}/login?error=${providerError === 'access_denied' ? 'oauth-cancelled' : 'oauth-failed'}`);
      return;
    }

    // The API-host callback falls back through the frontend proxy so the
    // browser can send the host-only OAuth state cookie created on that host.
    // Mark the fallback to break a cleanly bounded loop when cookies are off.
    if (query.get('oauth_proxy') === '1') {
      res.redirect(`${webAppUrl}/login?error=oauth-failed`);
      return;
    }

    const provider = callbackProvider(req.originalUrl);
    if (!provider) {
      res.redirect(`${webAppUrl}/login?error=oauth-failed`);
      return;
    }

    query.set('oauth_proxy', '1');
    res.redirect(`${webAppUrl}/api/auth/${provider}/callback?${query.toString()}`);
  }
}
