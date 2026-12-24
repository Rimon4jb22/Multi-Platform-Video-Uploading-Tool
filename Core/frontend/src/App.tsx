/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { Component, ErrorInfo, ReactNode, useEffect, useState, lazy, Suspense } from 'react';
import { AlertTriangle } from 'lucide-react';
import { AppProvider, useApp } from './context/AppContext';
import { canAccessPage } from './lib/rbac';
import { Sidebar } from './components/layout/Sidebar';
import { Topbar } from './components/layout/Topbar';
import { OverviewPage } from './components/overview/OverviewPage';
import { ToastContainer } from './components/common/ToastContainer';
import { LoginPage } from './components/auth/LoginPage';

interface ErrorBoundaryProps {
  children: ReactNode;
  resetKey?: string;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

class PageErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, errorMessage: '' };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, errorMessage: error?.message || 'Unexpected rendering error' };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Page render error:', error, info);
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, errorMessage: '' });
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div role="alert" className="my-12 mx-auto max-w-lg rounded-2xl border border-rose-200 dark:border-rose-900/60 bg-white dark:bg-slate-900 p-6 text-center shadow-sm space-y-3">
          <h2 className="text-base font-bold text-slate-900 dark:text-white">Something went wrong loading this view</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 font-mono break-words">{this.state.errorMessage}</p>
          <div className="flex justify-center gap-2 pt-2">
            <button
              type="button"
              onClick={() => this.setState({ hasError: false, errorMessage: '' })}
              className="px-4 py-2 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white"
            >
              Try Again
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              Reload Page
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}


const CreateWizard = lazy(() => import('./components/create/CreateWizard').then(m => ({ default: m.CreateWizard })));
const BulkUploadPage = lazy(() => import('./components/create/BulkUploadPage').then(m => ({ default: m.BulkUploadPage })));
const ContentQueuePage = lazy(() => import('./components/queue/ContentQueuePage').then(m => ({ default: m.ContentQueuePage })));
const PublishingCalendarPage = lazy(() => import('./components/calendar/PublishingCalendarPage').then(m => ({ default: m.PublishingCalendarPage })));
const AnalyticsPage = lazy(() => import('./components/analytics/AnalyticsPage').then(m => ({ default: m.AnalyticsPage })));
const SocialAssetsPage = lazy(() => import('./components/assets/SocialAssetsPage').then(m => ({ default: m.SocialAssetsPage })));
const TeamPermissionsPage = lazy(() => import('./components/team/TeamPermissionsPage').then(m => ({ default: m.TeamPermissionsPage })));
const SettingsPage = lazy(() => import('./components/settings/SettingsPage').then(m => ({ default: m.SettingsPage })));

const PageFallback: React.FC = () => (
  <div className="py-20 flex flex-col items-center justify-center text-slate-400 gap-2">
    <div className="w-5 h-5 border-2 border-indigo-600 border-t-transparent rounded-full animate-spin" />
    <span className="text-xs">Loading view...</span>
  </div>
);

const MainLayout: React.FC = () => {
  const {
    activePage,
    currentUser,
    isAuthenticated,
    isLoading,
    systemInfo,
    setEditingDraft,
    setPendingCalendarSchedule,
    setActivePage
  } = useApp();
  const [isClockBannerDismissed, setIsClockBannerDismissed] = useState(false);
  const [serverFetchSnapshot, setServerFetchSnapshot] = useState<{ serverMs: number; clientMs: number } | null>(null);

  useEffect(() => {
    const parsed = systemInfo?.serverTime ? Date.parse(systemInfo.serverTime) : NaN;
    if (Number.isFinite(parsed)) {
      setServerFetchSnapshot({ serverMs: parsed, clientMs: Date.now() });
    } else {
      setServerFetchSnapshot(null);
    }
  }, [systemInfo?.serverTime]);

  const clockStatus = systemInfo?.clockStatus;
  const browserDriftSeconds = serverFetchSnapshot
    ? Math.round((serverFetchSnapshot.clientMs - serverFetchSnapshot.serverMs) / 1000)
    : 0;
  const effectiveDriftSeconds = clockStatus?.synced
    ? (clockStatus.drifted ? clockStatus.driftSeconds : 0)
    : (Math.abs(browserDriftSeconds) > 120 ? browserDriftSeconds : 0);
  const showClockDriftBanner = !isClockBannerDismissed && Math.abs(effectiveDriftSeconds) > 60;
  const formatDrift = (sec: number) => {
    const abs = Math.abs(sec);
    if (abs >= 3600) return `${(abs / 3600).toFixed(1)}h`;
    return `${Math.round(abs / 60)}m`;
  };
  const [isSidebarOpen, setIsSidebarOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true
  );
  const [createWizardKey, setCreateWizardKey] = useState(0);

  const handleNewPost = () => {
    setEditingDraft(null);
    setPendingCalendarSchedule(null);
    setCreateWizardKey(prev => prev + 1);
    setActivePage('create');
  };

  if (isLoading) {
    return <div className="min-h-screen flex items-center justify-center bg-slate-950 text-slate-300">Connecting to workspace…</div>;
  }

  if (!isAuthenticated) {
    return (
      <>
        <LoginPage />
        <ToastContainer />
      </>
    );
  }

  return (
    <div className="h-screen w-screen overflow-hidden bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex print:block print:h-auto print:w-auto print:overflow-visible print:bg-white print:text-slate-900">
      
      <Sidebar isOpen={isSidebarOpen} onClose={() => setIsSidebarOpen(false)} />

      
      <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden print:block print:h-auto print:overflow-visible">
        <Topbar
          onToggleSidebar={() => setIsSidebarOpen(prev => !prev)}
          onNewPost={handleNewPost}
        />

        {showClockDriftBanner && (
          <div
            role="alert"
            className="mx-4 md:mx-8 mt-3 px-4 py-2.5 rounded-xl border border-amber-300 dark:border-amber-800/80 bg-amber-50 dark:bg-amber-950/50 text-amber-900 dark:text-amber-200 text-xs flex items-center justify-between gap-3 shrink-0"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
              <span className="leading-snug">
                <strong>Server Clock Drift Detected:</strong> Host OS clock is{' '}
                {effectiveDriftSeconds > 0 ? 'behind' : 'ahead'} by ~{formatDrift(effectiveDriftSeconds)}.{' '}
                {clockStatus?.usingSoftwareClock
                  ? 'MPVUT is automatically using its software network-synced UTC clock for schedules.'
                  : 'Please sync the server host clock (NTP) so scheduled posts run on time.'}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setIsClockBannerDismissed(true)}
              className="px-2 py-1 rounded-md text-[11px] font-semibold hover:bg-amber-200/60 dark:hover:bg-amber-900/60 shrink-0 cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}

        <main className={`flex-1 overflow-y-auto p-4 md:p-8 w-full mx-auto transition-all print:overflow-visible print:p-0 print:max-w-none ${
          activePage === 'bulk-upload' ? 'max-w-[1720px] 2xl:max-w-[1920px]' : 'max-w-7xl'
        }`}>
          <PageErrorBoundary resetKey={activePage}>
            <Suspense fallback={<PageFallback />}>
              {(!canAccessPage(currentUser?.role, activePage) || activePage === 'overview') && <OverviewPage />}
              {canAccessPage(currentUser?.role, 'library') && activePage === 'library' && <ContentQueuePage />}
              {canAccessPage(currentUser?.role, 'create') && activePage === 'create' && <CreateWizard key={createWizardKey} />}
              {canAccessPage(currentUser?.role, 'bulk-upload') && activePage === 'bulk-upload' && <BulkUploadPage />}
              {canAccessPage(currentUser?.role, 'calendar') && activePage === 'calendar' && <PublishingCalendarPage />}
              {canAccessPage(currentUser?.role, 'analytics') && activePage === 'analytics' && <AnalyticsPage />}
              {canAccessPage(currentUser?.role, 'assets') && activePage === 'assets' && <SocialAssetsPage />}
              {canAccessPage(currentUser?.role, 'team') && activePage === 'team' && <TeamPermissionsPage />}
              {canAccessPage(currentUser?.role, 'settings') && activePage === 'settings' && <SettingsPage />}
            </Suspense>
          </PageErrorBoundary>
        </main>
      </div>

      <ToastContainer />
    </div>
  );
};

export default function App() {
  return (
    <AppProvider>
      <MainLayout />
    </AppProvider>
  );
}
