import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthzCacheService } from '../auth/authz-cache.service.js';
import { SocialRepository } from '../social/social.repository.js';
import { UsersRepository } from './users.repository.js';
import { UsersService } from './users.service.js';

const mockRepo = {
  findById: vi.fn(),
  updateProfile: vi.fn(),
  findByEmail: vi.fn(),
  create: vi.fn(),
};

const mockAuthzCache = {
  invalidate: vi.fn(),
  clear: vi.fn(),
};

const mockSocial = {
  findFollow: vi.fn(),
  createFollow: vi.fn(),
  deleteFollow: vi.fn(),
  countFollowers: vi.fn(),
};

const sampleUser = {
  id: 'cuser000000000000000001',
  email: 'jane@example.com',
  name: 'Jane Doe',
  createdAt: new Date(),
};

describe('UsersService', () => {
  let service: UsersService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new UsersService(
      mockRepo as unknown as UsersRepository,
      mockAuthzCache as unknown as AuthzCacheService,
      mockSocial as unknown as SocialRepository,
    );
  });

  describe('getProfile', () => {
    it('returns the user profile', async () => {
      mockRepo.findById.mockResolvedValue(sampleUser);

      const result = await service.getProfile(sampleUser.id);

      expect(result).toEqual(sampleUser);
      expect(mockRepo.findById).toHaveBeenCalledWith(sampleUser.id);
    });
  });

  describe('updateProfile', () => {
    it('updates and returns the updated profile', async () => {
      const updated = { ...sampleUser, name: 'Jane Updated' };
      mockRepo.updateProfile.mockResolvedValue(updated);

      const result = await service.updateProfile(sampleUser.id, {
        name: 'Jane Updated',
      });

      expect(result?.name).toBe('Jane Updated');
      expect(mockRepo.updateProfile).toHaveBeenCalledWith(sampleUser.id, {
        name: 'Jane Updated',
      });
      expect(mockAuthzCache.invalidate).toHaveBeenCalledWith(sampleUser.id);
    });
  });

  describe('follows', () => {
    it('creates a follow and returns the new follower count', async () => {
      mockRepo.findById.mockResolvedValue(sampleUser);
      mockSocial.findFollow.mockResolvedValue(null);
      mockSocial.countFollowers.mockResolvedValue(3);

      const result = await service.toggleFollow('follower-1', sampleUser.id);

      expect(mockSocial.createFollow).toHaveBeenCalledWith('follower-1', sampleUser.id);
      expect(result).toEqual({ following: true, followerCount: 3 });
    });

    it('removes an existing follow', async () => {
      mockRepo.findById.mockResolvedValue(sampleUser);
      mockSocial.findFollow.mockResolvedValue({ id: 'follow-1' });
      mockSocial.countFollowers.mockResolvedValue(2);

      const result = await service.toggleFollow('follower-1', sampleUser.id);

      expect(mockSocial.deleteFollow).toHaveBeenCalledWith('follower-1', sampleUser.id);
      expect(result).toEqual({ following: false, followerCount: 2 });
    });

    it('rejects following yourself', async () => {
      await expect(service.toggleFollow('same-id', 'same-id')).rejects.toThrow(
        'You cannot follow yourself',
      );
    });
  });
});
