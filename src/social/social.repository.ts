import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';

/**
 * Small social graph repository shared by the design-system and user modules.
 * Keeping it separate avoids a DesignSystemsModule <-> UsersModule cycle while
 * still giving both features one place for likes and follows.
 */
@Injectable()
export class SocialRepository {
  constructor(private readonly prisma: PrismaService) {}

  findLike(systemId: string, userId: string): Promise<{ id: string } | null> {
    return this.prisma.client.designSystemLike.findUnique({
      where: { systemId_userId: { systemId, userId } },
      select: { id: true },
    });
  }

  async createLike(systemId: string, userId: string): Promise<void> {
    await this.prisma.client.designSystemLike.create({
      data: { systemId, userId },
    });
  }

  async deleteLike(systemId: string, userId: string): Promise<void> {
    await this.prisma.client.designSystemLike.deleteMany({
      where: { systemId, userId },
    });
  }

  countLikes(systemId: string): Promise<number> {
    return this.prisma.client.designSystemLike.count({ where: { systemId } });
  }

  findFollow(followerId: string, followingId: string): Promise<{ id: string } | null> {
    return this.prisma.client.userFollow.findUnique({
      where: { followerId_followingId: { followerId, followingId } },
      select: { id: true },
    });
  }

  async createFollow(followerId: string, followingId: string): Promise<void> {
    await this.prisma.client.userFollow.create({
      data: { followerId, followingId },
    });
  }

  async deleteFollow(followerId: string, followingId: string): Promise<void> {
    await this.prisma.client.userFollow.deleteMany({
      where: { followerId, followingId },
    });
  }

  countFollowers(userId: string): Promise<number> {
    return this.prisma.client.userFollow.count({ where: { followingId: userId } });
  }

  countFollowing(userId: string): Promise<number> {
    return this.prisma.client.userFollow.count({ where: { followerId: userId } });
  }
}
