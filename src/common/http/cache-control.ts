import type { NextFunction, Request, Response } from 'express';

export const NO_STORE = 'no-store';
export const PRIVATE_NO_STORE = 'no-store, no-cache, must-revalidate, private';

export function defaultCacheControl(
  _req: Request,
  res: Response,
  next: NextFunction,
): void {
  res.setHeader('Cache-Control', NO_STORE);
  next();
}

export function isPrivatePath(path: string): boolean {
  return (
    path === '/auth' ||
    path.startsWith('/auth/') ||
    path === '/users' ||
    path.startsWith('/users/')
  );
}

/** Override the default no-store with stronger private headers for user data. */
export function privateCacheControl(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (isPrivatePath(req.path)) {
    res.setHeader('Cache-Control', PRIVATE_NO_STORE);
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  }
  next();
}
