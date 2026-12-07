import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import type {
  DashboardActivity,
  DashboardStatsData,
  DashboardTopDesign,
} from './dashboard.types.js';

/**
 * Read-only aggregate queries for the signed-in user's dashboard. Everything is
 * derived from current rows so the endpoint stays correct without background
 * jobs or denormalized counters (apart from viewCount, which is incremental).
 */
@Injectable()
export class DashboardRepository {
  constructor(private readonly prisma: PrismaService) {}

  async getStats(userId: string): Promise<DashboardStatsData> {
    const [
      designs,
      published,
      drafts,
      versions,
      followers,
      following,
      views,
      likesReceived,
      exports,
      communityDesigns,
      communityDesigners,
      peopleRows,
      forksReceived,
      recentFollows,
      recentLikes,
      recentForks,
      topRows,
    ] = await Promise.all([
      this.prisma.client.designSystem.count({ where: { userId } }),
      this.prisma.client.designSystem.count({ where: { userId, visibility: 'PUBLIC' } }),
      this.prisma.client.designSystem.count({ where: { userId, visibility: { not: 'PUBLIC' } } }),
      this.prisma.client.designSystemVersion.count({ where: { system: { userId } } }),
      this.prisma.client.userFollow.count({ where: { followingId: userId } }),
      this.prisma.client.userFollow.count({ where: { followerId: userId } }),
      this.prisma.client.designSystem.aggregate({
        where: { userId },
        _sum: { viewCount: true },
      }),
      this.prisma.client.designSystemLike.count({
        where: { system: { userId }, NOT: { userId } },
      }),
      this.prisma.client.exportLog.count({ where: { system: { userId } } }),
      this.prisma.client.designSystem.count({ where: { visibility: 'PUBLIC' } }),
      this.prisma.client.designSystem.findMany({
        where: { visibility: 'PUBLIC' },
        select: { userId: true },
        distinct: ['userId'],
      }),
      this.prisma.client.designSystem.findMany({
        where: { forkedFrom: { userId }, NOT: { userId } },
        select: { userId: true },
        distinct: ['userId'],
      }),
      this.prisma.client.designSystem.count({
        where: { forkedFrom: { userId }, NOT: { userId } },
      }),
      this.prisma.client.userFollow.findMany({
        where: { followingId: userId },
        orderBy: { createdAt: 'desc' },
        take: 8,
        select: {
          id: true,
          createdAt: true,
          follower: { select: { name: true } },
        },
      }),
      this.prisma.client.designSystemLike.findMany({
        where: { system: { userId }, NOT: { userId } },
        orderBy: { createdAt: 'desc' },
        take: 8,
        select: {
          id: true,
          createdAt: true,
          user: { select: { name: true } },
          system: { select: { name: true } },
        },
      }),
      this.prisma.client.designSystem.findMany({
        where: { forkedFrom: { userId }, NOT: { userId } },
        orderBy: { createdAt: 'desc' },
        take: 8,
        select: {
          id: true,
          createdAt: true,
          user: { select: { name: true } },
          forkedFrom: { select: { name: true } },
        },
      }),
      this.prisma.client.designSystem.findMany({
        where: { userId },
        orderBy: { updatedAt: 'desc' },
        take: 6,
        select: {
          id: true,
          name: true,
          slug: true,
          visibility: true,
          viewCount: true,
          updatedAt: true,
          _count: { select: { likes: true, forks: true } },
        },
      }),
    ]);

    const recentActivity: DashboardActivity[] = [
      ...recentFollows.map((follow) => ({
        id: `follow-${follow.id}`,
        type: 'follow' as const,
        actorName: follow.follower.name,
        designName: null,
        createdAt: follow.createdAt,
      })),
      ...recentLikes.map((like) => ({
        id: `like-${like.id}`,
        type: 'like' as const,
        actorName: like.user.name,
        designName: like.system.name,
        createdAt: like.createdAt,
      })),
      ...recentForks.map((fork) => ({
        id: `fork-${fork.id}`,
        type: 'fork' as const,
        actorName: fork.user.name,
        designName: fork.forkedFrom?.name ?? null,
        createdAt: fork.createdAt,
      })),
    ]
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, 8);

    const topDesigns: DashboardTopDesign[] = topRows.map((row) => ({
      id: row.id,
      name: row.name,
      slug: row.slug,
      visibility: row.visibility,
      viewCount: row.viewCount,
      likeCount: row._count.likes,
      forkCount: row._count.forks,
      updatedAt: row.updatedAt,
    }));

    return {
      totals: {
        designs,
        published,
        drafts,
        versions,
        followers,
        following,
        peopleUsing: peopleRows.length,
        forksReceived,
        likesReceived,
        viewsReceived: views._sum.viewCount ?? 0,
        exports,
        communityDesigns,
        communityDesigners: communityDesigners.length,
      },
      topDesigns,
      recentActivity,
    };
  }
}
