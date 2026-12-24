export type ContentCategory = string;

export type PlatformType = 'Facebook' | 'YouTube' | 'TikTok' | 'Instagram';

export type JobStatus = 'Published' | 'Scheduled' | 'Publishing' | 'Failed' | 'Draft' | 'Ready';

export type UserRole = 'Uploader' | 'Analyst' | 'Executive' | 'Manager' | 'Super Admin';

export interface SocialAsset {
  id: string;
  platform: PlatformType;
  name: string;
  handle: string;
  status: 'Connected' | 'Reconnect' | 'Disconnected';
  icon: string;
  followers?: string;
  hasCredentials?: boolean;
  connectedAt?: string;
}

export type SocialAssetInput = Omit<SocialAsset, 'id'> & {
  id?: string;
  apiCredentials?: Record<string, string>;
};

export interface TeamMember {
  id: string;
  name: string;
  username: string;
  email: string | null;
  phone: string;
  empId: string;
  password?: string;
  hasSecondPassword?: boolean;
  secondPassword?: string;
  clearSecondPassword?: boolean;
  role: UserRole;
  assignedAssetIds: string[];
  moduleAccess?: string[];
  status: 'Active' | 'Inactive';
  avatar: string;
  lastActive: string;
}

export interface PublishingJob {
  id: string;
  contentId: string;
  contentTitle: string;
  contentCategory: ContentCategory;
  contentStatus?: string;
  createdAt: string;
  assetId: string;
  assetName: string;
  platform: PlatformType;
  caption?: string;
  scheduledTime: string;
  status: JobStatus;
  progress?: number;
  attempt: number;
  maxAttempts: number;
  lastError?: string;
  workerThread?: string;
  executionLogs?: string[];
  publishedUrl?: string;
  videoVariantId?: string | null;
  thumbnailVariantId?: string | null;
  videoAspectRatio?: MediaAspect | '';
}

export type MediaAspect = 'square' | 'portrait' | 'landscape';
export type MediaKind = 'video' | 'thumbnail';
export interface DraftMediaVariant {
  file: File;
  mediaKind: MediaKind;
  aspectRatio: MediaAspect;
  width: number;
  height: number;
}
export interface StoredMediaVariant {
  id: string;
  mediaKind: MediaKind;
  aspectRatio: MediaAspect;
  fileName: string;
  width: number;
  height: number;
  processingStatus: 'Pending' | 'Processing' | 'Ready' | 'Failed';
  processingError: string;
}

export interface ContentDraft {
  id?: string;
  type: ContentCategory;
  sourcePath: string;
  sourceUrl: string;
  mediaVariants?: DraftMediaVariant[];
  existingMediaVariants?: StoredMediaVariant[];
  mediaSelections?: Partial<Record<MediaKind, Partial<Record<MediaAspect, number>>>>;

  verticalFile?: File;
  verticalFileName?: string;
  verticalVideoDimensions?: { width: number; height: number } | null;
  verticalThumb?: File;
  verticalThumbName?: string;

  youtubeFile?: File;
  youtubeFileName?: string;
  youtubeVideoDimensions?: { width: number; height: number } | null;
  youtubeThumb?: File;
  youtubeThumbName?: string;

  selectedAssetIds: string[];

  assetCaptions: Record<string, string>;

  assetFirstComments?: Record<string, string>;

  ytMetadata: Record<string, {
    title: string;
    desc: string;
    tags: string;
    firstComment?: string;
  }>;

  assetTiming: Record<string, 'now' | 'schedule'>;
  assetTimes: Record<string, string>;
}

export interface ContentItem {
  id: string;
  title: string;
  category: ContentCategory;
  createdAt: string;
  createdBy?: string | null;
  sourceType: 'local' | 'url';
  sourceInfo: string;
  verticalVideoName?: string;
  verticalThumbName?: string;
  youtubeVideoName?: string;
  youtubeThumbName?: string;
  selectedAssetIds: string[];
  platforms: PlatformType[];
  status: JobStatus;
  dateDisplay: string;
  jobs: PublishingJob[];
  mediaVariants?: StoredMediaVariant[];
  assetCaptions: Record<string, string>;
  assetFirstComments?: Record<string, string>;
  ytMetadata?: Record<string, { title: string; desc: string; tags: string; firstComment?: string }>;
}

export interface WorkspaceSettings {
  workspaceName: string;
  timezone: string;
  defaultCategory: ContentCategory;
  requireReview: boolean;
  retryTemporaryFailures: boolean;
  notifyOnFailure: boolean;
  autoPublish: boolean;
  enableOnlineVideoUrl: boolean;
  enableSeoAndInstantPublish: boolean;
  contentCategories: string[];
}

export interface SystemInfoCounts {
  contents: number;
  assets: number;
  members: number;
  jobs: number;
  failedJobs: number;
  scheduledJobs: number;
  publishedJobs: number;
}

export interface ClockStatus {
  serverUtcNow: string;
  softwareUtcNow: string;
  driftSeconds: number;
  drifted: boolean;
  synced: boolean;
  source?: string | null;
  usingSoftwareClock: boolean;
}

export interface SystemInfo {
  version: string;
  build: string;
  database: string;
  pythonVersion?: string;
  djangoVersion?: string;
  mediaStorageBytes?: number;
  mediaStoragePath?: string;
  serverTime?: string;
  clockStatus?: ClockStatus;
  celeryEager?: boolean;
  counts?: SystemInfoCounts;
}

export interface HandleAnalytics {
  id: string;
  name: string;
  handle: string;
  platform: PlatformType;
  status: 'Connected' | 'Reconnect' | 'Disconnected';
  followers: number;
  followerGain: number;
  views: number;
  viewsGain: number;
  reach: number;
  engagements: number;
  publishedCount: number;
  scheduledCount: number;
  readyCount: number;
  failedCount: number;
  totalJobs: number;
  syncStatus: string;
  syncNote: string;
  lastSyncedAt: string | null;
}

export interface PlatformAnalytics {
  platform: PlatformType;
  handleCount: number;
  connectedCount: number;
  followers: number;
  followerGain: number;
  views: number;
  viewsGain: number;
  reach: number;
  engagements: number;
  publishedCount: number;
  scheduledCount: number;
  readyCount: number;
  failedCount: number;
  totalJobs: number;
  shareOfPublishedPct: number;
  shareOfViewsPct: number;
  syncStatus: string;
  syncNote: string;
  lastSyncedAt: string | null;
  handles: HandleAnalytics[];
}

export interface CategoryAnalytics {
  category: string;
  contentCount: number;
  totalJobs: number;
  publishedCount: number;
  scheduledCount: number;
  failedCount: number;
  views: number;
  reach: number;
  engagements: number;
  shareOfContentPct: number;
  platformDistribution: Record<PlatformType, number>;
}

export interface AnalyticsTrendPoint {
  date: string;
  label: string;
  publishedCount: number;
  scheduledCount: number;
  followers: number;
  views: number;
  reach: number;
}

export interface TopContentItem {
  jobId: string;
  title: string;
  category: string;
  platform: PlatformType;
  assetName: string;
  assetHandle: string;
  remotePostUrl: string;
  views: number;
  reach: number;
  likes: number;
  comments: number;
  shares: number;
  watchMinutes?: number;
  avgViewDurationSec?: number;
  retentionCurve?: Array<{ pct: number; watchRatio: number }>;
  publishedAt: string;
}

export interface CategoryPlatformPair {
  category: string;
  platform: PlatformType;
  views: number;
  engagements: number;
  publishedCount: number;
  avgViewsPerPost: number;
}

export interface AnalyticsSummaryResponse {
  filters: {
    days: number;
    platform: string;
    category: string;
    assetId?: string;
    status?: string;
    startDate?: string;
    endDate?: string;
    availableCategories: string[];
    availablePlatforms: PlatformType[];
    availableHandles?: Array<{
      id: string;
      name: string;
      handle: string;
      platform: PlatformType;
    }>;
  };
  summary: {
    totalFollowers: number;
    followerGain: number;
    totalViews: number;
    viewsGain: number;
    totalReach: number;
    totalEngagements: number;
    totalWatchMinutes?: number;
    avgViewDurationSec?: number;
    totalShares?: number;
    totalContents: number;
    totalJobs: number;
    publishedJobs: number;
    scheduledJobs: number;
    readyJobs: number;
    failedJobs: number;
    successRate: number;
    connectedAssets: number;
    totalAssets: number;
    lastSyncedAt: string | null;
  };
  platforms: PlatformAnalytics[];
  categories: CategoryAnalytics[];
  trend: AnalyticsTrendPoint[];
  topContent: TopContentItem[];
  bottomContent?: TopContentItem[];
  bestCategoryPlatforms?: CategoryPlatformPair[];
}

export interface OverviewJobRow {
  id: string;
  contentId: string;
  contentTitle: string;
  assetId: string;
  assetName: string;
  platform: PlatformType;
  status: JobStatus;
  scheduledTime: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  videoAspectRatio: string;
  lastError: string;
  attempt: number;
  maxAttempts: number;
  remotePostUrl: string;
  canRetry: boolean;
  creatorName: string;
  creatorRole: string;
  isSeniorJob: boolean;
  views: number;
  reach: number;
  likes: number;
  comments: number;
  shares: number;
  engagements: number;
}

export interface OverviewSixMonthRow {
  monthKey: string;
  monthLabel: string;
  totalJobs: number;
  published: number;
  scheduled: number;
  failed: number;
  successRate: number;
  views: number;
  reach: number;
  engagements: number;
}

export interface OverviewWindowData {
  summary: {
    postsCount: number;
    publishedCount: number;
    failedCount: number;
    views: number;
    reach: number;
    engagements: number;
  };
  topVideos: Array<{
    jobId: string;
    title: string;
    assetName: string;
    platform: PlatformType;
    status: JobStatus;
    publishedAt: string;
    creatorName: string;
    creatorRole: string;
    remotePostUrl: string;
    views: number;
    reach: number;
    likes: number;
    comments: number;
    shares: number;
    engagements: number;
  }>;
  assetBreakdown: Array<{
    assetId: string;
    assetName: string;
    platform: PlatformType;
    status: 'Connected' | 'Reconnect' | 'Disconnected';
    followers: string;
    followersNum: number;
    postsCount: number;
    publishedCount: number;
    failedCount: number;
    views: number;
    reach: number;
    engagements: number;
  }>;
}

export interface OverviewTeamRow {
  memberId: string;
  name: string;
  username: string;
  role: UserRole;
  roleLevel: number;
  totalJobs: number;
  published: number;
  scheduled: number;
  failed: number;
  successRate: number;
  views: number;
  reach: number;
  engagements: number;
}

export interface OverviewDiagnostic {
  id: string;
  severity: 'critical' | 'warning' | 'info';
  area: string;
  title: string;
  detail: string;
  targetPage: string;
}

export interface OverviewDailyHistoryRow {
  date: string;
  dateLabel: string;
  totalJobs: number;
  published: number;
  scheduled: number;
  failed: number;
  successRate: number;
  views: number;
  reach: number;
  engagements: number;
}

export interface OverviewDailyTeamRow {
  date: string;
  dateLabel: string;
  memberId: string;
  name: string;
  username: string;
  role: UserRole;
  roleLevel: number;
  totalJobs: number;
  published: number;
  scheduled: number;
  failed: number;
  successRate: number;
  views: number;
  reach: number;
  engagements: number;
}

export interface OverviewSummary {
  role: UserRole;
  roleLevel: number;
  scope: 'personal' | 'assigned' | 'workspace';
  dateRange: {
    days: number;
    startDate: string;
    endDate: string;
    maxDays: number;
  };
  teamDateRange?: {
    days: number;
    startDate: string;
    endDate: string;
    maxDays: number;
  };
  historyDateRange?: {
    days: number;
    startDate: string;
    endDate: string;
    maxDays: number;
  };
  selfDateRange?: {
    days: number;
    startDate: string;
    endDate: string;
    maxDays: number;
  };
  generatedAt: string;
  kpis: {
    totalJobs: number;
    rangedJobs: number;
    publishedCount: number;
    inQueueCount: number;
    failedCount: number;
    draftCount: number;
    successRate: number;
    upcoming24h: number;
    totalViews30d: number;
    totalReach30d: number;
    totalReach: number;
    avgReach: number;
    totalEngagements30d: number;
    assignedAssetsCount: number;
    connectedAssetsCount: number;
    reconnectAssetsCount: number;
    disconnectedAssetsCount: number;
    teamCount: number | null;
    onlineTeamCount?: number | null;
    aspectRatioMix: Record<string, number>;
    topPerformer: OverviewTeamRow | null;
    betterPerformers: OverviewTeamRow[];
  };
  selfSummary?: {
    uploadedToday: number;
    last7dTotal: number;
    last7dDailyAvg: number;
    last6mTotal: number;
    last6mDailyAvg: number;
    rejectedToday: number;
    rejected7d: number;
    rejected6m: number;
    rejectedTotal: number;
  };
  dailySelfPerformance?: OverviewDailyHistoryRow[];
  myLastJobs: OverviewJobRow[];
  sixMonthTrackRecord: OverviewSixMonthRow[];
  dailyPublishingHistory: OverviewDailyHistoryRow[];
  dailyTeamPerformance: OverviewDailyTeamRow[];
  assetAnalytics: {
    today: OverviewWindowData;
    weekly: OverviewWindowData;
    monthly: OverviewWindowData;
  };
  failedJobs: OverviewJobRow[];
  upcomingSchedule: OverviewJobRow[];
  coverageAlerts: Array<{
    assetId: string;
    assetName: string;
    platform: PlatformType;
    status: string;
  }>;
  teamPerformance: OverviewTeamRow[];
  systemHealth: {
    assets: {
      total: number;
      connected: number;
      reconnect: number;
      disconnected: number;
      attentionList: Array<{ id: string; name: string; platform: PlatformType; status: string }>;
    };
    oauthGateway: Array<{ platform: PlatformType; configured: boolean; hasClientId: boolean }>;
    tunnel: { active: boolean; publicUrl: string };
    workspace: {
      retryTemporaryFailures: boolean;
      requireReview: boolean;
      autoPublish: boolean;
      enableSeoAndInstantPublish: boolean;
    };
    diagnostics: OverviewDiagnostic[];
  } | null;
}
