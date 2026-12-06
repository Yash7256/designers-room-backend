import { Controller, Get, HttpCode, HttpStatus, Post, Req, Res, UnauthorizedException, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ApiTags } from '@nestjs/swagger';
import { AuthService } from './auth.service.js';
import { AuthzCacheService } from './authz-cache.service.js';
import { Public } from './decorators/public.decorator.js';
import {
  LOGGED_IN_COOKIE,
  loggedInCookieOptions,
  refreshCookieName,
  refreshCookieOptions,
} from './token.service.js';
import type { GoogleIdentity } from './google.strategy.js';
import { GoogleAuthGuard } from './google-auth.guard.js';

function readCookie(req: Request, name: string): string | undefined {
  return req.headers.cookie?.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${name}=`))?.slice(name.length + 1);
}

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly authzCache: AuthzCacheService,
  ) {}

  @Get('google')
  @Public()
  @UseGuards(GoogleAuthGuard)
  googleLogin() {}

  @Get('google/callback')
  @Public()
  @UseGuards(GoogleAuthGuard)
  async googleCallback(@Req() req: Request & { user: GoogleIdentity }, @Res() res: Response) {
    const result = await this.authService.loginWithGoogle(req.user, this.authService.metadata(req));
    this.setSessionCookies(res, result.refresh_token);
    return res.redirect(`${this.webAppUrl()}/auth/callback`);
  }

  @Post('refresh')
  @Public()
  @HttpCode(HttpStatus.OK)
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    try {
      const result = await this.authService.refresh(readCookie(req, this.cookieName()), this.authService.metadata(req));
      const profile = await this.authzCache.get(result.userId);
      if (!profile) {
        this.clearSessionCookies(res);
        throw new UnauthorizedException('User no longer exists');
      }
      this.setSessionCookies(res, result.refresh_token);
      return {
        access_token: result.access_token,
        user: {
          id: profile.id,
          email: profile.email,
          name: profile.name,
          role: profile.role,
        },
      };
    } catch (error) {
      if (error instanceof UnauthorizedException) this.clearSessionCookies(res);
      throw error;
    }
  }

  @Post('logout')
  @Public()
  @HttpCode(HttpStatus.OK)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.authService.logout(readCookie(req, this.cookieName()));
    this.clearSessionCookies(res);
    return { success: true };
  }

  @Post('logout-all')
  @HttpCode(HttpStatus.OK)
  async logoutAll(@Req() req: Request & { user: { userId: string } }, @Res({ passthrough: true }) res: Response) {
    await this.authService.logoutAll(req.user.userId);
    this.clearSessionCookies(res);
    return { success: true };
  }

  private isProd() { return process.env.NODE_ENV === 'production'; }
  private cookieName() { return refreshCookieName(this.isProd()); }
  private webAppUrl() { return (process.env.WEB_APP_URL ?? 'http://localhost:3000').replace(/\/$/, ''); }
  private setRefresh(res: Response, token: string) { res.cookie(this.cookieName(), token, refreshCookieOptions(this.isProd())); }
  private setSessionCookies(res: Response, token: string) {
    this.setRefresh(res, token);
    res.cookie(LOGGED_IN_COOKIE, '1', loggedInCookieOptions(this.isProd()));
  }
  private clearSessionCookies(res: Response) {
    const isProd = this.isProd();
    res.clearCookie(this.cookieName(), { ...refreshCookieOptions(isProd), maxAge: 0 });
    res.clearCookie(LOGGED_IN_COOKIE, { ...loggedInCookieOptions(isProd), maxAge: 0 });
  }
}
