export type DashboardActivityType = 'follow' | 'like' | 'fork';

export interface DashboardTotals {
  designs: number;
  published: number;
  drafts: number;
  versions: number;
  followers: number;
  following: number;
  peopleUsing: number;
  forksReceived: number;
  likesReceived: number;
  viewsReceived: number;
  exports: number;
  // Platform-wide numbers so the dashboard can show the community the user
  // joined without a separate endpoint.
  communityDesigns: number;
  communityDesigners: number;
}

export interface DashboardTopDesign {
  id: string;
  name: string;
  slug: string;
  visibility: string;
  viewCount: number;
  likeCount: number;
  forkCount: number;
  updatedAt: Date;
}

export interface DashboardActivity {
  id: string;
  type: DashboardActivityType;
  actorName: string;
  designName: string | null;
  createdAt: Date;
}

export interface DashboardStatsData {
  totals: DashboardTotals;
  topDesigns: DashboardTopDesign[];
  recentActivity: DashboardActivity[];
}

export interface DashboardStats {
  generatedAt: string;
  totals: DashboardTotals;
  topDesigns: Array<Omit<DashboardTopDesign, 'updatedAt'> & { updatedAt: string }>;
  recentActivity: Array<Omit<DashboardActivity, 'createdAt'> & { createdAt: string }>;
}
