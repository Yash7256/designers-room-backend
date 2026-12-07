import { Injectable } from '@nestjs/common';
import { DashboardRepository } from './dashboard.repository.js';
import type { DashboardStats } from './dashboard.types.js';

@Injectable()
export class DashboardService {
  constructor(private readonly repository: DashboardRepository) {}

  async getStats(userId: string): Promise<DashboardStats> {
    const data = await this.repository.getStats(userId);
    return {
      generatedAt: new Date().toISOString(),
      totals: data.totals,
      topDesigns: data.topDesigns.map((design) => ({
        ...design,
        updatedAt: design.updatedAt.toISOString(),
      })),
      recentActivity: data.recentActivity.map((activity) => ({
        ...activity,
        createdAt: activity.createdAt.toISOString(),
      })),
    };
  }
}
