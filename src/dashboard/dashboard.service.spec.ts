import { describe, expect, it, vi } from 'vitest';
import type { DashboardRepository } from './dashboard.repository.js';
import { DashboardService } from './dashboard.service.js';

const date = new Date('2026-12-06T12:00:00.000Z');

const totals = {
  designs: 4,
  published: 2,
  drafts: 2,
  versions: 7,
  followers: 3,
  following: 1,
  peopleUsing: 2,
  forksReceived: 3,
  likesReceived: 5,
  viewsReceived: 42,
  exports: 9,
  communityDesigns: 120,
  communityDesigners: 48,
};

describe('DashboardService', () => {
  it('serializes dates and returns the aggregate payload', async () => {
    const repository = {
      getStats: vi.fn().mockResolvedValue({
        totals,
        topDesigns: [
          {
            id: 'system-1',
            name: 'Brand',
            slug: 'brand-slug',
            visibility: 'PUBLIC',
            viewCount: 20,
            likeCount: 4,
            forkCount: 2,
            updatedAt: date,
          },
        ],
        recentActivity: [
          {
            id: 'follow-1',
            type: 'follow',
            actorName: 'Jane',
            designName: null,
            createdAt: date,
          },
        ],
      }),
    };
    const service = new DashboardService(repository as unknown as DashboardRepository);

    const result = await service.getStats('user-1');

    expect(repository.getStats).toHaveBeenCalledWith('user-1');
    expect(result.totals).toEqual(totals);
    expect(result.topDesigns[0]?.updatedAt).toBe('2026-12-06T12:00:00.000Z');
    expect(result.recentActivity[0]?.createdAt).toBe('2026-12-06T12:00:00.000Z');
    expect(typeof result.generatedAt).toBe('string');
  });
});
