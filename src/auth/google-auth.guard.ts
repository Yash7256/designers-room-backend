import { Injectable } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import type { ExecutionContext } from '@nestjs/common';
import type { Request, Response } from 'express';

export function googleFailureCode(request: Pick<Request, 'query'>): string {
  return request.query['error'] === 'access_denied' ? 'oauth-cancelled' : 'oauth-failed';
}

@Injectable()
export class GoogleAuthGuard extends AuthGuard('google') {
  async canActivate(context: ExecutionContext): Promise<boolean> {
    try {
      return Boolean(await super.canActivate(context));
    } catch {
      const request = context.switchToHttp().getRequest<Request>();
      const response = context.switchToHttp().getResponse<Response>();
      const webAppUrl = (process.env['WEB_APP_URL'] ?? 'http://localhost:3000').replace(/\/$/, '');
      response.redirect(`${webAppUrl}/login?error=${googleFailureCode(request)}`);
      return false;
    }
  }
}
