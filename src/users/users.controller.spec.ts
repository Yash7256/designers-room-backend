import { describe, expect, it, vi } from 'vitest';
import type { UserProfile } from './users.repository.js';
import { UsersController } from './users.controller.js';
import type { UsersService } from './users.service.js';

const profile = {
  id: 'user-1',
  email: 'user@example.com',
  name: 'User',
  role: 'ADMIN',
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  sessionsRevokedAt: null,
  googleId: 'private-sub',
  figmaId: 'private-figma-id',
  adminGoogleId: 'private-sub',
} as unknown as UserProfile;

const whitelistedKeys = ['id', 'email', 'name', 'role', 'createdAt'];

describe('UsersController', () => {
  it('GET /users/me returns only the whitelisted profile DTO', () => {
    const controller = new UsersController({} as UsersService);

    const result = controller.getProfile({ user: { profile } } as never);

    expect(Object.keys(result)).toEqual(whitelistedKeys);
    expect(result).toEqual({
      id: 'user-1',
      email: 'user@example.com',
      name: 'User',
      role: 'ADMIN',
      createdAt: profile.createdAt,
    });
    expect(result).not.toHaveProperty('googleId');
    expect(result).not.toHaveProperty('figmaId');
    expect(result).not.toHaveProperty('adminGoogleId');
    expect(result).not.toHaveProperty('sessionsRevokedAt');
  });

  it('PATCH /users/me also returns the whitelisted profile DTO', async () => {
    const usersService = {
      updateProfile: vi.fn().mockResolvedValue({ ...profile, name: 'Updated' }),
    };
    const controller = new UsersController(usersService as unknown as UsersService);

    const result = await controller.updateProfile(
      { user: { userId: 'user-1' } } as never,
      { name: 'Updated' },
    );

    expect(Object.keys(result)).toEqual(whitelistedKeys);
    expect(result.name).toBe('Updated');
    expect(usersService.updateProfile).toHaveBeenCalledWith('user-1', { name: 'Updated' });
  });
});
