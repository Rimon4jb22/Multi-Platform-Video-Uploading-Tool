import { WorkspaceSettings } from '../types';

export const INITIAL_SETTINGS: WorkspaceSettings = {
  workspaceName: 'MPVUT',
  timezone: 'Asia/Dhaka',
  defaultCategory: 'News Media',
  requireReview: false,
  retryTemporaryFailures: true,
  notifyOnFailure: true,
  autoPublish: false,
  enableOnlineVideoUrl: false,
  enableSeoAndInstantPublish: false,
  contentCategories: ['News Media', 'Funny Content', 'Business Content', 'General Content']
};
