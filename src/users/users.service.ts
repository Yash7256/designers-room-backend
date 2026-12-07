import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuthzCacheService } from '../auth/authz-cache.service.js';
import { SocialRepository } from '../social/social.repository.js';
import { UsersRepository } from './users.repository.js';
import { UpdateProfileDto } from './dto/update-profile.dto.js';

@Injectable()
export class UsersService {
  constructor(
    private readonly usersRepository: UsersRepository,
    private readonly authzCache: AuthzCacheService,
    private readonly social: SocialRepository,
  ) {}

  getProfile(id: string) {
    return this.usersRepository.findById(id);
  }

  async updateProfile(id: string, dto: UpdateProfileDto) {
    const profile = await this.usersRepository.updateProfile(id, dto);
    await this.authzCache.invalidate(id);
    return profile;
  }

  async toggleFollow(
    followerId: string,
    followingId: string,
  ): Promise<{ following: boolean; followerCount: number }> {
    if (followerId === followingId) {
      throw new BadRequestException('You cannot follow yourself');
    }

    const target = await this.usersRepository.findById(followingId);
    if (!target) throw new NotFoundException('User not found');

    const existing = await this.social.findFollow(followerId, followingId);
    if (existing) await this.social.deleteFollow(followerId, followingId);
    else await this.social.createFollow(followerId, followingId);

    return {
      following: existing === null,
      followerCount: await this.social.countFollowers(followingId),
    };
  }

  async getFollowStatus(
    followerId: string,
    followingId: string,
  ): Promise<{ following: boolean; followerCount: number }> {
    const target = await this.usersRepository.findById(followingId);
    if (!target) throw new NotFoundException('User not found');

    if (followerId === followingId) {
      return {
        following: false,
        followerCount: await this.social.countFollowers(followingId),
      };
    }

    const existing = await this.social.findFollow(followerId, followingId);
    return {
      following: existing !== null,
      followerCount: await this.social.countFollowers(followingId),
    };
  }
}
