import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  ContentItem, SocialAsset, SocialAssetInput, TeamMember, PublishingJob, WorkspaceSettings,
  ContentDraft, SystemInfo
} from '../types';
import { INITIAL_SETTINGS } from '../data/initialData';
import { ApiError, api, apiList, apiUpload, formatError, jsonBody } from '../lib/api';
import { canAccessPage, hasMinRole } from '../lib/rbac';
import { classifyMediaAspect, describeMissingVideoDestinations, getMissingVideoDestinations } from '../lib/mediaRouting';

interface ToastMessage { id: string; text: string; type?: 'success' | 'info' | 'error'; code?: string }
interface AuthStatus { bootstrapRequired: boolean; brandName?: string }

interface AppContextType {
  isAuthenticated: boolean;
  isLoading: boolean;
  bootstrapRequired: boolean;
  login: (username: string, pass: string, secondPass?: string) => Promise<{ error?: string; secondPasswordRequired?: boolean }>;
  bootstrapAdmin: (name: string, username: string, phone: string, email: string, password: string) => Promise<string | null>;
  logout: () => void;
  currentUser: TeamMember;
  appVersion: string;
  appBuild: string;
  databaseEngine: string;
  systemInfo: SystemInfo | null;
  members: TeamMember[];
  addMember: (m: Omit<TeamMember, 'id'>) => Promise<boolean>;
  updateMember: (m: TeamMember) => Promise<boolean>;
  deleteMember: (id: string) => Promise<boolean>;
  assets: SocialAsset[];
  accessibleAssets: SocialAsset[];
  addAsset: (a: SocialAssetInput) => Promise<boolean>;
  updateAsset: (a: SocialAsset) => Promise<boolean>;
  deleteAsset: (id: string) => Promise<boolean>;
  reloadAssets: () => Promise<void>;
  contents: ContentItem[];
  allJobs: PublishingJob[];
  createContent: (draft: ContentDraft, autoPublish?: boolean, navigateOnSuccess?: boolean, skipRefresh?: boolean) => Promise<void>;
  saveDraftContent: (draft: ContentDraft, navigateOnSuccess?: boolean, skipRefresh?: boolean) => Promise<void>;
  retryJob: (jobId: string) => Promise<void>;
  retryJobs: (jobIds: string[]) => Promise<void>;
  retryAllFailed: () => Promise<void>;
  deleteContent: (contentId: string) => Promise<void>;
  settings: WorkspaceSettings;
  updateSettings: (s: WorkspaceSettings) => Promise<void>;
  activePage: string;
  setActivePage: (p: string) => void;
  editingDraft: ContentDraft | null;
  setEditingDraft: (d: ContentDraft | null) => void;
  pendingCalendarSchedule: string | null;
  setPendingCalendarSchedule: (value: string | null) => void;
  isDark: boolean;
  toggleTheme: () => void;
  toasts: ToastMessage[];
  showToast: (text: string, type?: 'success' | 'info' | 'error', code?: string) => void;
  showError: (error: unknown, fallback?: string) => void;
  dismissToast: (id: string) => void;
  workerQueueActiveCount: number;
  refreshWorkspace: (memberRole?: TeamMember['role']) => Promise<void>;
}

const AppContext = createContext<AppContextType | undefined>(undefined);

const PAGE_PATHS: Record<string, string> = {
  overview: '/overview',
  library: '/content-log',
  create: '/create',
  'bulk-upload': '/bulk-upload',
  calendar: '/calendar',
  analytics: '/analytics',
  assets: '/assets',
  team: '/team',
  settings: '/settings'
};

const PATH_TO_PAGE: Record<string, string> = {
  '/overview': 'overview',
  '/library': 'library',
  '/content-log': 'library',
  '/create': 'create',
  '/bulk-upload': 'bulk-upload',
  '/calendar': 'calendar',
  '/analytics': 'analytics',
  '/assets': 'assets',
  '/team': 'team',
  '/settings': 'settings'
};

const PAGE_TITLES: Record<string, string> = {
  overview: 'Overview',
  library: 'Content Publishing Log',
  create: 'Create & Queue Video',
  'bulk-upload': 'Bulk Video Upload Studio',
  calendar: 'Publishing Calendar',
  analytics: 'Performance & Analytics',
  assets: 'Connected Social Assets',
  team: 'Team & Asset Permissions',
  settings: 'Workspace Settings'
};

function getPageFromPathname(pathname: string): string {
  const normalized = pathname.replace(/\/+$/, '').toLowerCase() || '/';
  return PATH_TO_PAGE[normalized] || 'overview';
}

function getPathForPage(page: string): string {
  return PAGE_PATHS[page] || '/overview';
}

const EMPTY_MEMBER: TeamMember = {
  id: '', name: '', username: '', email: null, phone: '', empId: '', role: 'Uploader',
  assignedAssetIds: [], status: 'Inactive', avatar: '', lastActive: ''
};

function toFormData(draft: ContentDraft, status: 'Draft' | 'Ready', autoPublish = false, timezone = 'Asia/Dhaka'): FormData {
  const data = new FormData();
  const selectedAssetIds = draft.selectedAssetIds || [];
  const assetCaptions = draft.assetCaptions || {};
  const ytMetadata = draft.ytMetadata || {};
  const selectedYoutubeTitle = selectedAssetIds
    .map(assetId => ytMetadata[assetId]?.title?.trim())
    .find((title): title is string => Boolean(title));
  const selectedCaption = selectedAssetIds
    .map(assetId => assetCaptions[assetId]?.trim())
    .find((caption): caption is string => Boolean(caption));
  const firstTitle = selectedYoutubeTitle
    || selectedCaption?.slice(0, 120)
    || draft.youtubeFileName || draft.verticalFileName || 'Untitled video content';
  const fields: Record<string, string> = {
    title: firstTitle,
    category: draft.type,
    sourceType: draft.sourceUrl ? 'url' : 'local',
    sourceInfo: draft.sourceUrl || draft.sourcePath || '',
    status,
    dateDisplay: status === 'Draft' ? 'Draft' : 'Waiting for platform connection',
    selectedAssetIds: JSON.stringify(selectedAssetIds),
    platforms: JSON.stringify([]),
    assetCaptions: JSON.stringify(assetCaptions),
    assetFirstComments: JSON.stringify(draft.assetFirstComments || {}),
    ytMetadata: JSON.stringify(ytMetadata),
    assetTiming: JSON.stringify(draft.assetTiming || {}),
    assetTimes: JSON.stringify(draft.assetTimes || {}),
    legacyVideoAspects: JSON.stringify({
      vertical: draft.verticalVideoDimensions
        ? classifyMediaAspect(draft.verticalVideoDimensions.width, draft.verticalVideoDimensions.height)
        : null,
      youtube: draft.youtubeVideoDimensions
        ? classifyMediaAspect(draft.youtubeVideoDimensions.width, draft.youtubeVideoDimensions.height)
        : null
    }),
    timezone,
    autoPublish: String(autoPublish)
  };
  Object.entries(fields).forEach(([key, value]) => data.append(key, value));
  const variants = draft.mediaVariants || [];
  if (draft.verticalFile instanceof File) data.append('verticalVideo', draft.verticalFile);
  if (draft.verticalThumb instanceof File && !variants.some(variant => variant.file === draft.verticalThumb)) data.append('verticalThumb', draft.verticalThumb);
  if (draft.youtubeFile instanceof File) data.append('youtubeVideo', draft.youtubeFile);
  if (draft.youtubeThumb instanceof File && !variants.some(variant => variant.file === draft.youtubeThumb)) data.append('youtubeThumb', draft.youtubeThumb);
  const metadata = variants.map((variant, index) => {
    const key = `mediaVariant_${index}`;
    data.append(key, variant.file);
    return { key, mediaKind: variant.mediaKind, aspectRatio: variant.aspectRatio, width: variant.width, height: variant.height };
  });
  if (metadata.length) data.append('mediaVariants', JSON.stringify(metadata));
  data.append('mediaSelections', JSON.stringify(draft.mediaSelections || {}));
  if (draft.id) {
    if (!draft.verticalFileName && !draft.verticalFile) data.append('removeVerticalVideo', '1');
    if (!draft.verticalThumbName && !draft.verticalThumb) data.append('removeVerticalThumb', '1');
    if (!draft.youtubeFileName && !draft.youtubeFile) data.append('removeYoutubeVideo', '1');
    if (!draft.youtubeThumbName && !draft.youtubeThumb) data.append('removeYoutubeThumb', '1');
  }
  return data;
}

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [isDark, setIsDark] = useState(() => localStorage.getItem('sp_theme') !== 'light');
  const [activePage, setActivePageState] = useState(() =>
    typeof window !== 'undefined' ? getPageFromPathname(window.location.pathname) : 'overview'
  );
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [bootstrapRequired, setBootstrapRequired] = useState(false);
  const [currentUser, setCurrentUser] = useState<TeamMember>(EMPTY_MEMBER);
  const [appVersion, setAppVersion] = useState(__APP_VERSION__);
  const [appBuild, setAppBuild] = useState(__APP_BUILD__);
  const [databaseEngine, setDatabaseEngine] = useState('');
  const [systemInfo, setSystemInfo] = useState<SystemInfo | null>(null);
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [assets, setAssets] = useState<SocialAsset[]>([]);
  const [contents, setContents] = useState<ContentItem[]>([]);
  const [settings, setSettings] = useState<WorkspaceSettings>(INITIAL_SETTINGS);
  const [editingDraft, setEditingDraft] = useState<ContentDraft | null>(null);
  const [pendingCalendarSchedule, setPendingCalendarSchedule] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const pollingErrorShown = useRef(false);
  const contentPollInFlight = useRef(false);

  const normalizeMember = useCallback((member: TeamMember) => ({
    ...member,
    id: String(member.id),
    assignedAssetIds: (member.assignedAssetIds || []).map(String)
  }), []);
  const normalizeContent = useCallback((content: ContentItem) => ({
    ...content,
    id: String(content.id),
    selectedAssetIds: (content.selectedAssetIds || []).map(String),
    assetCaptions: content.assetCaptions || {},
    assetFirstComments: content.assetFirstComments || {},
    ytMetadata: content.ytMetadata || {},
    jobs: (content.jobs || []).map(job => ({
      ...job,
      id: String(job.id), contentId: String(job.contentId), assetId: String(job.assetId)
    }))
  }), []);

  const showToast = useCallback((text: string, type: 'success' | 'info' | 'error' = 'info', code?: string) => {
    const id = `${Date.now()}${Math.random().toString().slice(2, 6)}`;
    const safeText = text.trim() || 'The action could not be completed. Please try again.';
    setToasts(prev => [...prev, { id, text: safeText, type, code: type === 'error' ? code || 'SMP-VALIDATION' : undefined }]);
    window.setTimeout(() => setToasts(prev => prev.filter(t => t.id !== id)), type === 'error' ? 12000 : 4000);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts(prev => prev.filter(t => t.id !== id));
  }, []);

  const showError = useCallback((error: unknown, fallback?: string) => {
    const details = formatError(error, fallback);
    showToast(details.message, 'error', details.code);
  }, [showToast]);

  useEffect(() => {
    const onWindowError = (event: ErrorEvent) => {
      showError(event.error || event.message, 'An unexpected application error occurred. Refresh and retry.');
    };
    const onUnhandledRejection = (event: PromiseRejectionEvent) => {
      showError(event.reason, 'An unexpected background operation failed. Retry the action.');
    };
    window.addEventListener('error', onWindowError);
    window.addEventListener('unhandledrejection', onUnhandledRejection);
    return () => {
      window.removeEventListener('error', onWindowError);
      window.removeEventListener('unhandledrejection', onUnhandledRejection);
    };
  }, [showError]);

  const refreshWorkspace = useCallback(async (memberRole = currentUser?.role || 'Uploader') => {
    if (hasMinRole(memberRole, 'Analyst')) {
      await api('jobs/advance-due/', { method: 'POST' });
    }
    const [assetData, memberData, contentData, settingData, sysData] = await Promise.all([
      apiList<SocialAsset>('assets/'),
      hasMinRole(memberRole, 'Executive') ? apiList<TeamMember>('members/') : Promise.resolve([] as TeamMember[]),
      apiList<ContentItem>('content/'),
      api<WorkspaceSettings>('settings/'),
      api<SystemInfo>('system/').catch(err => {
        console.error('Failed to fetch system info:', err);
        return null;
      })
    ]);
    setAssets((assetData || []).map(asset => ({ ...asset, id: String(asset.id) })));
    setMembers((memberData || []).map(normalizeMember));
    setContents((contentData || []).map(normalizeContent));
    if (settingData) setSettings(settingData);
    setSystemInfo(sysData);
    if (sysData?.version) setAppVersion(sysData.version);
    if (sysData?.build) setAppBuild(sysData.build);
    setDatabaseEngine(sysData?.database || 'Unavailable');
  }, [currentUser?.role, normalizeContent, normalizeMember]);

  const restoreSession = useCallback(async () => {
    try {
      const status = await api<AuthStatus>('auth/status/');
      setBootstrapRequired(status.bootstrapRequired);
      const initialBrand = status.brandName?.trim();
      if (initialBrand) {
        setSettings(prev => ({ ...prev, workspaceName: initialBrand }));
      }
      try {
        const user = await api<TeamMember>('auth/me/');
        setCurrentUser(normalizeMember(user));
        await refreshWorkspace(user.role);
        setIsAuthenticated(true);
      } catch (error) {
        setIsAuthenticated(false);
        if (!(error instanceof ApiError && error.status === 401)) {
          console.error('Failed to restore signed-in workspace:', error);
          showError(error, 'Could not restore the signed-in workspace. Refresh and retry.');
        }
      }
    } catch (error) {
      console.error('Failed to reach authentication status endpoint:', error);
      showError(error, 'Could not connect to the application server. Check that it is running, then retry.');
    } finally {
      setIsLoading(false);
    }
  }, [normalizeMember, refreshWorkspace, showError]);

  useEffect(() => {
    const brandName = settings.workspaceName?.trim() || 'MPVUT';
    if (isLoading || !isAuthenticated) {
      document.title = `${brandName} - Sign In`;
      return;
    }
    const title = PAGE_TITLES[activePage];
    document.title = title ? `${brandName} - ${title}` : brandName;
  }, [activePage, isAuthenticated, isLoading, settings.workspaceName]);

  useEffect(() => {
    if (!isAuthenticated || typeof window === 'undefined') return;
    const normalized = window.location.pathname.replace(/\/+$/, '').toLowerCase() || '/';
    if (!(normalized in PATH_TO_PAGE) || !canAccessPage(currentUser.role, activePage)) {
      setActivePageState('overview');
      window.history.replaceState(
        { page: 'overview' },
        '',
        `/overview${window.location.search}${window.location.hash}`
      );
    }
  }, [isAuthenticated, activePage, currentUser]);

  useEffect(() => {
    const handlePopState = (event: PopStateEvent) => {
      const statePage = typeof event.state?.page === 'string' && event.state.page in PAGE_PATHS
        ? event.state.page
        : null;
      const resolvedPage = statePage ?? getPageFromPathname(window.location.pathname);
      setActivePageState(resolvedPage);
      if (isAuthenticated) {
        const normalized = window.location.pathname.replace(/\/+$/, '').toLowerCase() || '/';
        if (!(normalized in PATH_TO_PAGE)) {
          window.history.replaceState(
            { page: 'overview' },
            '',
            `/overview${window.location.search}${window.location.hash}`
          );
        }
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [isAuthenticated]);

  const setActivePage = (page: string) => {
    const normalizedPage = page in PAGE_PATHS ? page : 'overview';
    setActivePageState(normalizedPage);
    if (typeof window !== 'undefined' && isAuthenticated) {
      const newPath = getPathForPage(normalizedPage);
      if (window.location.pathname !== newPath) {
        window.history.pushState({ page: normalizedPage }, '', newPath);
      }
    }
  };

  useEffect(() => { void restoreSession(); }, [restoreSession]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark);
    document.body.classList.toggle('dark', isDark);
    document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
    localStorage.setItem('sp_theme', isDark ? 'dark' : 'light');
  }, [isDark]);


  useEffect(() => {
    if (!isAuthenticated) return;
    const pollQueue = async () => {
      if (document.visibilityState !== 'visible' || contentPollInFlight.current) return;
      contentPollInFlight.current = true;
      try {
        if (hasMinRole(currentUser.role, 'Analyst')) {
          await api('jobs/advance-due/', { method: 'POST' });
        }
        const data = await apiList<ContentItem>('content/');
        pollingErrorShown.current = false;
        setContents((data || []).map(normalizeContent));
      } catch (error) {
        console.error('Queue polling failed:', error);
        if (!pollingErrorShown.current) {
          pollingErrorShown.current = true;
          showError(error, 'Could not refresh the queue. Check the server connection.');
        }
      } finally {
        contentPollInFlight.current = false;
      }
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') void pollQueue();
    };
    void pollQueue();
    const timer = window.setInterval(() => void pollQueue(), 5000);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [currentUser?.role, isAuthenticated, normalizeContent, showError]);

  const login = async (username: string, password: string, secondPassword?: string) => {
    try {
      const payload = secondPassword
        ? { username, password, secondPassword }
        : { username, password };
      const response = await api<TeamMember & { secondPasswordRequired?: boolean }>('auth/login/', {
        method: 'POST',
        body: jsonBody(payload),
      });
      if (response.secondPasswordRequired && !response.id) {
        return { secondPasswordRequired: true };
      }
      const user = normalizeMember(response);
      await refreshWorkspace(user.role);
      setCurrentUser(user);
      setIsAuthenticated(true);
      setBootstrapRequired(false);
      showToast(`Welcome, ${user.name}`, 'success');
      return {};
    } catch (error) {
      const details = formatError(error, 'Could not sign in and load the workspace. Check the server connection and retry.');
      return { error: `${details.message} (Error code: ${details.code})` };
    }
  };

  const bootstrapAdmin = async (name: string, username: string, phone: string, email: string, password: string) => {
    try {
      const user = normalizeMember(await api<TeamMember>('auth/bootstrap/', { method: 'POST', body: jsonBody({ name, username, phone, email, password }) }));
      await refreshWorkspace(user.role);
      setCurrentUser(user);
      setIsAuthenticated(true);
      setBootstrapRequired(false);
      showToast('Workspace owner created', 'success');
      return null;
    } catch (error) {
      const details = formatError(error, 'Could not create the workspace owner. Check the entered details and retry.');
      return `${details.message} (Error code: ${details.code})`;
    }
  };

  const logout = () => {
    void api('auth/logout/', { method: 'POST' }).catch(error => {
      showError(error, 'The server could not confirm sign-out. The local session was cleared.');
    }).finally(() => {
      setIsAuthenticated(false);
      setCurrentUser(EMPTY_MEMBER);
      setSystemInfo(null);
      setEditingDraft(null);
      setPendingCalendarSchedule(null);
      setActivePage('overview');
      setAssets([]); setMembers([]); setContents([]);
      showToast('Signed out', 'info');
    });
  };

  const accessibleAssets = useMemo(() => assets.filter(asset =>
    hasMinRole(currentUser?.role, 'Manager') || currentUser?.assignedAssetIds?.includes('all') || currentUser?.assignedAssetIds?.includes(asset.id)
  ), [assets, currentUser]);
  const scopedContents = useMemo(() => {
    if (hasMinRole(currentUser?.role, 'Manager')) return contents;
    const allowedIds = new Set(accessibleAssets.map(a => a.id));
    return contents.map(item => ({
      ...item,
      jobs: (item.jobs || []).filter(job => allowedIds.has(String(job.assetId)))
    }));
  }, [contents, accessibleAssets, currentUser?.role]);
  const allJobs = useMemo(() => scopedContents.flatMap(item => item.jobs || []), [scopedContents]);

  const createContent = async (draft: ContentDraft, autoPublish = false, navigateOnSuccess = true, skipRefresh = false) => {
    if (!draft.selectedAssetIds?.length) { showToast('Select at least one destination.', 'error'); return; }
    const missingVideos = getMissingVideoDestinations(draft, accessibleAssets);
    if (missingVideos.length) {
      showToast(`Video missing for ${describeMissingVideoDestinations(missingVideos)}. Choose a video in the matching media section.`, 'error');
      return;
    }
    try {
      const form = toFormData(draft, 'Ready', autoPublish, settings.timezone);
      if (draft.id) await apiUpload(`content/${draft.id}/`, form, undefined, 'PATCH');
      else await apiUpload('content/', form);
    } catch (error) {
      console.error('Failed to create content:', error);
      showError(error, 'Could not save the content to the queue. Review the form and retry.');
      throw error;
    }
    let refreshed = skipRefresh;
    if (!skipRefresh) {
      try {
        await refreshWorkspace();
        refreshed = true;
      } catch (error) {
        console.error('Failed to refresh workspace after content creation:', error);
        showToast('Content was saved to the local queue, but the list could not refresh. Reload to sync the view.', 'info');
      }
    }
    if (navigateOnSuccess) {
      if (refreshed) {
        const isAnyScheduled = (draft.selectedAssetIds || []).some(id => draft.assetTiming?.[id] === 'schedule');
        showToast(
          isAnyScheduled ? 'Content scheduled for publishing.' : 'Publishing started! Check Content Log for progress.',
          'success'
        );
      }
      setEditingDraft(null); setActivePage('library');
    }
  };

  const saveDraftContent = async (draft: ContentDraft, navigateOnSuccess = true, skipRefresh = false) => {
    try {
      const form = toFormData(draft, 'Draft', false, settings.timezone);
      if (draft.id) await api(`content/${draft.id}/`, { method: 'PATCH', body: form });
      else await api('content/', { method: 'POST', body: form });
    } catch (error) {
      console.error('Failed to save draft:', error);
      showError(error, 'Could not save the draft. Review the form and retry.');
      throw error;
    }
    let refreshed = skipRefresh;
    if (!skipRefresh) {
      try {
        await refreshWorkspace();
        refreshed = true;
      } catch (error) {
        console.error('Failed to refresh workspace after saving draft:', error);
        showToast('Draft saved, but the workspace list could not refresh. Reload to sync the view.', 'info');
      }
    }
    if (navigateOnSuccess) {
      if (refreshed) showToast('Draft saved', 'success');
      setEditingDraft(null); setActivePage('library');
    }
  };

  const refreshAfterMutation = async (recordName: string, action = 'saved', memberRole?: TeamMember['role']) => {
    try {
      await refreshWorkspace(memberRole);
      return true;
    } catch (error) {
      console.error(`Failed to refresh workspace after ${recordName} ${action}:`, error);
      showToast(`${recordName} ${action}, but the workspace list could not refresh. Reload to sync the view.`, 'info');
      return false;
    }
  };

  const addAsset = async (asset: SocialAssetInput): Promise<boolean> => {
    try {
      await api('assets/', { method: 'POST', body: jsonBody({ ...asset, status: 'Disconnected' }) });
    } catch (error) { showError(error, 'Could not save the destination. Review the details and retry.'); return false; }
    const refreshed = await refreshAfterMutation('Destination');
    if (refreshed) showToast('Destination saved. Platform publishing is not connected.', 'success');
    return true;
  };
  const updateAsset = async (asset: SocialAsset): Promise<boolean> => {
    try {
      await api(`assets/${asset.id}/`, { method: 'PATCH', body: jsonBody(asset) });
    } catch (error) { showError(error, 'Could not update the destination. Review the details and retry.'); return false; }
    const refreshed = await refreshAfterMutation('Destination');
    if (refreshed) showToast('Destination updated', 'success');
    return true;
  };
  const deleteAsset = async (id: string): Promise<boolean> => {
    try { await api(`assets/${id}/`, { method: 'DELETE' }); }
    catch (error) { showError(error, 'Could not remove the destination. Refresh and retry.'); return false; }
    const refreshed = await refreshAfterMutation('Destination', 'removed');
    if (refreshed) showToast('Destination removed', 'info');
    return true;
  };
  const reloadAssets = async (): Promise<void> => {
    try {
      const assetData = await apiList<SocialAsset>('assets/');
      setAssets((assetData || []).map(asset => ({ ...asset, id: String(asset.id) })));
    } catch (error) {
      console.error('Failed to reload assets:', error);
    }
  };
  const addMember = async (member: Omit<TeamMember, 'id'>): Promise<boolean> => {
    try { await api('members/', { method: 'POST', body: jsonBody(member) }); }
    catch (error) { showError(error, 'Could not save the team member. Check the entered details and retry.'); return false; }
    const refreshed = await refreshAfterMutation('Team member');
    if (refreshed) showToast('Team member saved', 'success');
    return true;
  };
  const updateMember = async (member: TeamMember): Promise<boolean> => {
    let updated: TeamMember;
    const payload = currentUser?.role === 'Executive'
      ? {
          assignedAssetIds: member.assignedAssetIds,
          ...(member.password ? { password: member.password } : {}),
        }
      : member;
    try {
      updated = normalizeMember(await api<TeamMember>(`members/${member.id}/`, { method: 'PATCH', body: jsonBody(payload) }));
    } catch (error) { showError(error, 'Could not update the team member. Check the entered details and retry.'); return false; }
    const isCurrentUser = updated.id === currentUser.id;
    if (isCurrentUser) setCurrentUser(updated);
    const refreshed = await refreshAfterMutation('Team member', 'saved', isCurrentUser ? updated.role : currentUser.role);
    if (refreshed) showToast('Team member updated', 'success');
    return true;
  };
  const deleteMember = async (id: string): Promise<boolean> => {
    try { await api(`members/${id}/`, { method: 'DELETE' }); }
    catch (error) { showError(error, 'Could not remove the team member. Refresh and retry.'); return false; }
    const refreshed = await refreshAfterMutation('Team member', 'removed');
    if (refreshed) showToast('Team member removed', 'info');
    return true;
  };

  const retryJob = async (id: string) => {
    if (!settings.retryTemporaryFailures) {
      const msg = 'Job retries are disabled in workspace settings.';
      showToast(msg, 'error');
      throw new Error(msg);
    }
    try { await api(`jobs/${id}/retry/`, { method: 'POST', body: '{}' }); await refreshWorkspace(); showToast('Publishing started!', 'info'); }
    catch (error) { showError(error, 'Could not retry this queue item. Refresh and retry.'); throw error; }
  };
  const retryJobs = async (ids: string[]) => {
    if (!settings.retryTemporaryFailures) { showToast('Job retries are disabled in workspace settings.', 'error'); return; }
    const outcomes = await Promise.all(ids.map(async id => {
      try {
        await api(`jobs/${id}/retry/`, { method: 'POST', body: '{}' });
        return { success: true as const };
      } catch (error) {
        return { success: false as const, error };
      }
    }));
    const retried = outcomes.filter(outcome => outcome.success).length;
    const firstFailure = outcomes.find(outcome => !outcome.success);
    if (firstFailure && !firstFailure.success) showError(firstFailure.error, 'Some queue items could not be retried. Refresh and retry.');
    if (retried > 0) {
      const refreshed = await refreshAfterMutation('Retry request', 'completed');
      if (refreshed) showToast(`${retried} job(s) publishing started! Check Content Log for progress.`, 'info');
    }
  };
  const retryAllFailed = async () => {
    if (!settings.retryTemporaryFailures) { showToast('Job retries are disabled in workspace settings.', 'error'); return; }
    try { const result = await api<{ retried_count: number }>('jobs/retry_all_failed/', { method: 'POST', body: '{}' }); await refreshWorkspace(); showToast(`${result?.retried_count ?? 0} job(s) publishing started! Check Content Log for progress.`, 'info'); }
    catch (error) { console.error('Failed to retry all failed jobs:', error); showError(error, 'Could not retry failed queue items. Refresh and retry.'); }
  };
  const deleteContent = async (id: string) => {
    try { await api(`content/${id}/`, { method: 'DELETE' }); await refreshWorkspace(); showToast('Content removed', 'info'); }
    catch (error) { showError(error, 'Could not remove this content. Refresh and retry.'); }
  };
  const updateSettings = async (next: WorkspaceSettings) => {
    try { await api('settings/1/', { method: 'PUT', body: jsonBody(next) }); setSettings(next); showToast('Workspace settings saved', 'success'); }
    catch (error) { showError(error, 'Could not save workspace settings. Review the values and retry.'); throw error; }
  };

  const value: AppContextType = {
    isAuthenticated, isLoading, bootstrapRequired, login, bootstrapAdmin, logout,
    currentUser, appVersion, appBuild, databaseEngine, systemInfo, members, addMember, updateMember, deleteMember,
    assets, accessibleAssets, addAsset, updateAsset, deleteAsset, reloadAssets,
    contents: scopedContents, allJobs, createContent, saveDraftContent, retryJob, retryJobs, retryAllFailed,
    deleteContent, settings, updateSettings, activePage, setActivePage,
    editingDraft, setEditingDraft, pendingCalendarSchedule, setPendingCalendarSchedule,
    isDark, toggleTheme: () => setIsDark(value => !value),
    toasts, showToast, showError, dismissToast, workerQueueActiveCount: allJobs.filter(job => ['Ready', 'Scheduled', 'Failed'].includes(job.status)).length,
    refreshWorkspace
  };

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
};

export const useApp = () => {
  const context = useContext(AppContext);
  if (!context) throw new Error('useApp must be used within an AppProvider');
  return context;
};
