import { describe, expect, it, vi } from 'vitest';
import type { NextFunction, Request, Response } from 'express';
import {
  NO_STORE,
  PRIVATE_NO_STORE,
  defaultCacheControl,
  isPrivatePath,
  privateCacheControl,
} from './cache-control.js';

describe('defaultCacheControl', () => {
  it('sets no-store by default and continues', () => {
    const setHeader = vi.fn();
    const next = vi.fn() as NextFunction;

    defaultCacheControl(
      {} as Request,
      { setHeader } as unknown as Response,
      next,
    );

    expect(setHeader).toHaveBeenCalledWith('Cache-Control', NO_STORE);
    expect(next).toHaveBeenCalledOnce();
  });
});

describe('isPrivatePath', () => {
  it('matches auth, user, and design-system paths', () => {
    expect(isPrivatePath('/auth')).toBe(true);
    expect(isPrivatePath('/auth/refresh')).toBe(true);
    expect(isPrivatePath('/users')).toBe(true);
    expect(isPrivatePath('/users/me')).toBe(true);
    expect(isPrivatePath('/design-systems')).toBe(true);
    expect(isPrivatePath('/design-systems/id-1/export')).toBe(true);
    expect(isPrivatePath('//users/me')).toBe(false);
    expect(isPrivatePath('/health/live')).toBe(false);
    expect(isPrivatePath('/presets')).toBe(false);
    expect(isPrivatePath('/s/public-slug')).toBe(false);
  });
});

describe('privateCacheControl', () => {
  for (const path of ['/auth/refresh', '/users/me', '/design-systems/id-1']) {
    it(`sets private no-store headers for ${path}`, () => {
      const setHeader = vi.fn();
      const next = vi.fn() as NextFunction;

      privateCacheControl(
        { path } as Request,
        { setHeader } as unknown as Response,
        next,
      );

      expect(setHeader).toHaveBeenCalledWith('Cache-Control', PRIVATE_NO_STORE);
      expect(setHeader).toHaveBeenCalledWith('Pragma', 'no-cache');
      expect(setHeader).toHaveBeenCalledWith('Expires', '0');
      expect(next).toHaveBeenCalledOnce();
    });
  }

  it('does not override public paths', () => {
    const setHeader = vi.fn();
    const next = vi.fn() as NextFunction;

    privateCacheControl(
      { path: '/health/live' } as Request,
      { setHeader } as unknown as Response,
      next,
    );

    expect(setHeader).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledOnce();
  });
});
