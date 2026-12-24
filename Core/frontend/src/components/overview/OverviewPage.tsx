import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Award,
  BarChart3,
  Calendar,
  Clock,
  Download,
  ExternalLink,
  Layers,
  PlusCircle,
  RefreshCw,
  Settings,
  Share2,
  Sparkles,
  TrendingUp,
  Users,
  Video,
} from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { api, formatError } from '../../lib/api';
import { safeExternalUrl } from '../../lib/urlSafety';
import { escapeCsvCell } from '../../lib/csvSafety.mjs';
import {
  ROLE_BADGE_LABELS,
  canAccessPage,
  getRoleLevel,
} from '../../lib/rbac';
import { OverviewSummary } from '../../types';
import { PlatformIcon } from '../PlatformIcon';

type TimeWindow = 'today' | 'weekly' | 'monthly';
type RangePreset = 1 | 3 | 7 | 30 | 180;

interface TableRangeState {
  preset: RangePreset | 'custom';
  startDate: string;
  endDate: string;
}

function downloadCsv(
  filename: string,
  headers: string[],
  rows: Array<Array<string | number | boolean | null | undefined>>
) {
  const csvContent = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map(row =>
      row.map(cell => escapeCsvCell(typeof cell === 'boolean' ? String(cell) : cell)).join(',')
    ),
  ].join('\r\n');

  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

function formatNum(value: number | undefined | null): string {
  return (value ?? 0).toLocaleString();
}

function formatDateShort(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

const ROLE_SUBTITLES: Record<number, string> = {
  1: 'Your personal upload desk, daily publishing history, and assigned channel performance.',
  2: 'Self & uploader performance, daily publishing history, schedule recovery, and channel analytics.',
  3: 'Self & contributor performance, daily history, and cross-tier failure recovery.',
  4: 'Reach & top performer pulse, daily team & publishing history, channel health, and failure oversight.',
  5: 'Reach & top performer pulse, daily team & publishing history, channel health, and full workspace control.',
};

const RANGE_PRESETS: Array<{ label: string; days: RangePreset }> = [
  { label: '1D', days: 1 },
  { label: '3D', days: 3 },
  { label: '7D', days: 7 },
  { label: '30D', days: 30 },
  { label: '6M', days: 180 },
];

export const OverviewPage: React.FC = () => {
  const { currentUser, settings, setActivePage, retryJob, showToast } = useApp();
  const [summary, setSummary] = useState<OverviewSummary | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [activeWindow, setActiveWindow] = useState<TimeWindow>('monthly');
  const [teamRange, setTeamRange] = useState<TableRangeState>({
    preset: 30,
    startDate: '',
    endDate: '',
  });
  const [historyRange, setHistoryRange] = useState<TableRangeState>({
    preset: 30,
    startDate: '',
    endDate: '',
  });
  const [selfRange, setSelfRange] = useState<TableRangeState>({
    preset: 7,
    startDate: '',
    endDate: '',
  });
  const [selfViewMode, setSelfViewMode] = useState<'daily' | 'recent'>('daily');
  const [teamViewMode, setTeamViewMode] = useState<'daily' | 'summary'>('daily');
  const [historyViewMode, setHistoryViewMode] = useState<'daily' | 'monthly'>('daily');
  const [retryingId, setRetryingId] = useState<string | null>(null);

  const role = currentUser?.role;
  const roleLevel = getRoleLevel(role);

  const loadOverview = useCallback(
    async (isManual = false, signal?: AbortSignal) => {
      if (isManual) setRefreshing(true);
      else if (!summary) setLoading(true);
      setErrorMsg(null);
      try {
        const params = new URLSearchParams({ days: '30' });
        if (teamRange.preset === 'custom' && (teamRange.startDate || teamRange.endDate)) {
          if (teamRange.startDate) params.set('teamStartDate', teamRange.startDate);
          if (teamRange.endDate) params.set('teamEndDate', teamRange.endDate);
        } else {
          params.set('teamDays', String(teamRange.preset === 'custom' ? 30 : teamRange.preset));
        }

        if (historyRange.preset === 'custom' && (historyRange.startDate || historyRange.endDate)) {
          if (historyRange.startDate) params.set('historyStartDate', historyRange.startDate);
          if (historyRange.endDate) params.set('historyEndDate', historyRange.endDate);
        } else {
          params.set('historyDays', String(historyRange.preset === 'custom' ? 30 : historyRange.preset));
        }

        if (selfRange.preset === 'custom' && (selfRange.startDate || selfRange.endDate)) {
          if (selfRange.startDate) params.set('selfStartDate', selfRange.startDate);
          if (selfRange.endDate) params.set('selfEndDate', selfRange.endDate);
        } else {
          params.set('selfDays', String(selfRange.preset === 'custom' ? 7 : selfRange.preset));
        }

        const data = await api<OverviewSummary>(`overview/summary/?${params.toString()}`, { signal });
        if (signal?.aborted) return;
        setSummary(data);
      } catch (err) {
        if (signal?.aborted) return;
        const { message } = formatError(err, 'Could not load overview summary.');
        setErrorMsg(message);
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [teamRange, historyRange, selfRange]
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadOverview(false, controller.signal);
    return () => controller.abort();
  }, [loadOverview]);

  const handleRetry = async (jobId: string) => {
    setRetryingId(jobId);
    try {
      await retryJob(jobId);
      showToast('Retry started for job.', 'success');
      await loadOverview(true);
    } catch {

    } finally {
      setRetryingId(null);
    }
  };

  const kpis = summary?.kpis;
  const windowData = summary?.assetAnalytics?.[activeWindow];
  const windowLabel =
    activeWindow === 'today' ? 'Today (24h)' : activeWindow === 'weekly' ? 'Weekly (7d)' : 'Monthly (30d)';
  const teamRangeLabel = summary?.teamDateRange
    ? `${summary.teamDateRange.startDate} → ${summary.teamDateRange.endDate} (${summary.teamDateRange.days}d)`
    : 'Last 30 days';
  const historyRangeLabel = summary?.historyDateRange
    ? `${summary.historyDateRange.startDate} → ${summary.historyDateRange.endDate} (${summary.historyDateRange.days}d)`
    : 'Last 30 days';

  const renderMetricCards = () => {
    if (!kpis) return null;
    const top = kpis.topPerformer;

    if (roleLevel === 1) {
      return (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <MetricCard
            label="Total & Avg Reach"
            value={formatNum(kpis.totalReach)}
            sub={`Avg ${formatNum(kpis.avgReach)} reach / post · ${formatNum(kpis.rangedJobs)} in 30d`}
            icon={<TrendingUp className="w-4 h-4" />}
            tone="indigo"
          />
          <MetricCard
            label="My Total Uploads"
            value={formatNum(kpis.totalJobs)}
            sub={`${formatNum(kpis.publishedCount)} published · ${formatNum(kpis.inQueueCount)} in queue`}
            icon={<Video className="w-4 h-4" />}
            tone="emerald"
          />
          <MetricCard
            label="Assigned Channel Health"
            value={`${kpis.connectedAssetsCount}/${kpis.assignedAssetsCount}`}
            sub={`${kpis.reconnectAssetsCount} reconnect · ${kpis.disconnectedAssetsCount} offline`}
            icon={<Share2 className="w-4 h-4" />}
            tone={kpis.reconnectAssetsCount > 0 ? 'amber' : 'blue'}
          />
          <MetricCard
            label="My Failed Jobs"
            value={formatNum(kpis.failedCount)}
            sub={kpis.failedCount > 0 ? 'Notify Analyst/Executive to retry' : 'All uploads healthy'}
            icon={<AlertTriangle className="w-4 h-4" />}
            tone={kpis.failedCount > 0 ? 'rose' : 'slate'}
          />
        </div>
      );
    }

    if (roleLevel === 2) {
      return (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <MetricCard
            label="Assigned Reach & Avg"
            value={formatNum(kpis.totalReach)}
            sub={`Avg ${formatNum(kpis.avgReach)} reach / post`}
            icon={<TrendingUp className="w-4 h-4" />}
            tone="indigo"
          />
          <MetricCard
            label="Top Fellow (Reach + Uploads)"
            value={top ? top.name : 'No data'}
            sub={top ? `${formatNum(top.reach)} reach · ${top.totalJobs} uploads (${top.role})` : 'No uploader activity in range'}
            icon={<Award className="w-4 h-4" />}
            tone="amber"
          />
          <MetricCard
            label="Channel Health"
            value={`${kpis.connectedAssetsCount}/${kpis.assignedAssetsCount}`}
            sub={`${kpis.reconnectAssetsCount} reconnect · ${kpis.disconnectedAssetsCount} offline`}
            icon={<Share2 className="w-4 h-4" />}
            tone={kpis.reconnectAssetsCount > 0 ? 'rose' : 'blue'}
          />
          <MetricCard
            label="Queue & Failures"
            value={`${formatNum(kpis.upcoming24h)} due`}
            sub={`${formatNum(kpis.failedCount)} failed · ${formatNum(kpis.draftCount)} drafts`}
            icon={<Clock className="w-4 h-4" />}
            tone={kpis.failedCount > 0 ? 'rose' : 'emerald'}
          />
        </div>
      );
    }


    const betterSummary =
      roleLevel >= 4 && kpis.betterPerformers && kpis.betterPerformers.length > 1
        ? `Runner-up: ${kpis.betterPerformers[1].name} (${formatNum(kpis.betterPerformers[1].reach)} reach)`
        : top
        ? `${formatNum(top.reach)} reach · ${top.totalJobs} uploads (${top.role})`
        : 'No contributor activity in range';

    const onlineCount = kpis.onlineTeamCount ?? 1;
    const totalTeam = kpis.teamCount ?? 0;

    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <MetricCard
          label={roleLevel >= 4 ? 'Total & Avg Reach' : 'Assigned Reach & Avg'}
          value={formatNum(kpis.totalReach)}
          sub={`Avg ${formatNum(kpis.avgReach)} reach / post · ${formatNum(kpis.rangedJobs)} posts`}
          icon={<TrendingUp className="w-4 h-4" />}
          tone="indigo"
        />
        <MetricCard
          label={roleLevel >= 4 ? 'Best Performer (Team)' : 'Top Fellow (Reach + Uploads)'}
          value={top ? top.name : 'No data'}
          sub={betterSummary}
          icon={<Award className="w-4 h-4" />}
          tone="amber"
        />
        <MetricCard
          label="Channel Health"
          value={`${kpis.connectedAssetsCount}/${kpis.assignedAssetsCount}`}
          sub={`${kpis.reconnectAssetsCount} reconnect · ${kpis.disconnectedAssetsCount} offline`}
          icon={<Share2 className="w-4 h-4" />}
          tone={kpis.reconnectAssetsCount > 0 ? 'rose' : 'blue'}
        />
        <MetricCard
          label="Team Online"
          value={`${onlineCount} / ${totalTeam} Online`}
          sub={`${totalTeam} total team members · ${formatNum(kpis.failedCount)} failed`}
          icon={<Users className="w-4 h-4" />}
          tone="emerald"
        />
      </div>
    );
  };

  return (
    <div className="space-y-6">
      
      <div className="p-6 md:p-7 rounded-2xl bg-gradient-to-r from-indigo-900 via-indigo-800 to-purple-900 text-white shadow-md relative overflow-hidden">
        <div className="absolute -right-10 -bottom-10 w-64 h-64 bg-indigo-500/20 rounded-full blur-3xl pointer-events-none" />
        <div className="relative z-10 flex flex-col lg:flex-row lg:items-center justify-between gap-5">
          <div className="space-y-2">
            <div className="inline-flex flex-wrap items-center gap-2 px-3 py-1 rounded-full bg-white/10 backdrop-blur-md text-xs font-semibold text-indigo-100 border border-white/15">
              <Sparkles className="w-3.5 h-3.5 text-amber-300" />
              <span>{ROLE_BADGE_LABELS[currentUser.role] || currentUser.role}</span>
              <span className="text-white/40">·</span>
              <span>{settings.workspaceName}</span>
              <span className="text-white/40">·</span>
              <span>{settings.timezone}</span>
            </div>
            <h1 className="text-2xl md:text-3xl font-extrabold tracking-tight font-display">
              Welcome back, {currentUser.name}
            </h1>
            <p className="text-sm text-indigo-100/90 max-w-2xl">
              {ROLE_SUBTITLES[roleLevel] || ROLE_SUBTITLES[1]}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              onClick={() => loadOverview(true)}
              disabled={refreshing}
              className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-white font-semibold text-xs border border-white/15 transition-all cursor-pointer disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
            <button
              onClick={() => setActivePage('create')}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white text-indigo-950 font-bold text-xs shadow-sm hover:bg-indigo-50 transition-all cursor-pointer"
            >
              <PlusCircle className="w-4 h-4 text-indigo-600" />
              <span>Create & Publish</span>
            </button>
            {canAccessPage(role, 'calendar') && (
              <button
                onClick={() => setActivePage('calendar')}
                className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-white font-semibold text-xs border border-white/15 transition-all cursor-pointer"
              >
                <Calendar className="w-3.5 h-3.5 text-indigo-200" />
                <span>Calendar</span>
              </button>
            )}
            {canAccessPage(role, 'bulk-upload') && (
              <button
                onClick={() => setActivePage('bulk-upload')}
                className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-white font-semibold text-xs border border-white/15 transition-all cursor-pointer"
              >
                <Layers className="w-3.5 h-3.5 text-indigo-200" />
                <span>Bulk Upload</span>
              </button>
            )}
            {canAccessPage(role, 'settings') && (
              <button
                onClick={() => setActivePage('settings')}
                className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-white font-semibold text-xs border border-white/15 transition-all cursor-pointer"
              >
                <Settings className="w-3.5 h-3.5 text-indigo-200" />
                <span>Settings</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {errorMsg && (
        <div className="p-4 rounded-xl border border-rose-200 dark:border-rose-900/50 bg-rose-50 dark:bg-rose-950/30 text-rose-800 dark:text-rose-200 text-xs flex items-center justify-between gap-3">
          <span>{errorMsg}</span>
          <button
            onClick={() => loadOverview(true)}
            className="px-3 py-1 rounded-lg bg-rose-600 text-white font-semibold hover:bg-rose-700 cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {loading && !summary ? (
        <div className="py-16 text-center text-xs text-slate-500 dark:text-slate-400">
          Loading role-scoped overview...
        </div>
      ) : summary && (
        <>
          
          {renderMetricCards()}

          
          <div className="p-5 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs space-y-4">
            <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3 pb-3 border-b border-slate-100 dark:border-slate-800">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <Video className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                  <span>Self Performance & Personal Evaluation</span>
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Daily upload pace, 7-day & 6-month averages, rejected/failed count
                  {selfViewMode === 'daily' && summary.selfDateRange
                    ? ` (${summary.selfDateRange.startDate} → ${summary.selfDateRange.endDate})`
                    : ''}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {selfViewMode === 'daily' && (
                  <TableRangeControls
                    value={selfRange}
                    onChange={setSelfRange}
                    ariaPrefix="Self performance"
                  />
                )}
                <div className="inline-flex rounded-lg bg-slate-100 dark:bg-slate-800 p-1">
                  <button
                    onClick={() => setSelfViewMode('daily')}
                    className={`px-2.5 py-1 rounded-md text-xs font-semibold cursor-pointer ${
                      selfViewMode === 'daily'
                        ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-2xs'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    Daily Log
                  </button>
                  <button
                    onClick={() => setSelfViewMode('recent')}
                    className={`px-2.5 py-1 rounded-md text-xs font-semibold cursor-pointer ${
                      selfViewMode === 'recent'
                        ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-2xs'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    Last 5 Jobs
                  </button>
                </div>
                <button
                  onClick={() => {
                    if (selfViewMode === 'daily') {
                      const suffix = summary.selfDateRange
                        ? `${summary.selfDateRange.startDate}_to_${summary.selfDateRange.endDate}`
                        : '7d';
                      downloadCsv(
                        `self-performance-daily-${suffix}.csv`,
                        ['Date', 'Uploaded', 'Published', 'Scheduled', 'Rejected / Failed', 'Success Rate %', 'Reach', 'Views', 'Engagements'],
                        (summary.dailySelfPerformance || []).map(r => [
                          r.date, r.totalJobs, r.published, r.scheduled, r.failed,
                          r.successRate, r.reach, r.views, r.engagements,
                        ])
                      );
                    } else {
                      downloadCsv(
                        'self-performance-last-jobs.csv',
                        ['Content', 'Channel', 'Platform', 'Status', 'Views', 'Reach', 'Engagements', 'Created At'],
                        summary.myLastJobs.map(j => [
                          j.contentTitle, j.assetName, j.platform, j.status,
                          j.views, j.reach, j.engagements, j.createdAt || '',
                        ])
                      );
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Export CSV</span>
                </button>
              </div>
            </div>

            {summary.selfSummary && (
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <MiniStat
                  label="Uploaded Today"
                  value={formatNum(summary.selfSummary.uploadedToday)}
                  sub={`${summary.selfSummary.rejectedToday} rejected today`}
                />
                <MiniStat
                  label="Last 7 Days"
                  value={`${formatNum(summary.selfSummary.last7dTotal)} uploads`}
                  sub={`${summary.selfSummary.last7dDailyAvg}/day avg · ${summary.selfSummary.rejected7d} rejected`}
                />
                <MiniStat
                  label="Last 6 Months"
                  value={`${formatNum(summary.selfSummary.last6mTotal)} uploads`}
                  sub={`${summary.selfSummary.last6mDailyAvg}/day avg · ${summary.selfSummary.rejected6m} rejected`}
                />
                <MiniStat
                  label="Rejected / Failed"
                  value={formatNum(summary.selfSummary.rejectedTotal)}
                  sub="Total personal rejected/failed jobs"
                />
              </div>
            )}

            {selfViewMode === 'daily' ? (
              !summary.dailySelfPerformance || summary.dailySelfPerformance.length === 0 ? (
                <p className="text-xs text-slate-400 py-5 text-center">No personal uploads in this date range.</p>
              ) : (
                <div className="overflow-x-auto max-h-80 overflow-y-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="sticky top-0 bg-white dark:bg-slate-900">
                      <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-400 dark:text-slate-500 font-bold uppercase tracking-wider text-[10px]">
                        <th className="py-2 px-3">Date</th>
                        <th className="py-2 px-3 text-right">Uploaded</th>
                        <th className="py-2 px-3 text-right">Published</th>
                        <th className="py-2 px-3 text-right">Scheduled</th>
                        <th className="py-2 px-3 text-right">Rejected / Failed</th>
                        <th className="py-2 px-3 text-right">Success %</th>
                        <th className="py-2 px-3 text-right">Reach</th>
                        <th className="py-2 px-3 text-right">Views</th>
                        <th className="py-2 px-3 text-right">Engagements</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
                      {summary.dailySelfPerformance.map(row => (
                        <tr key={row.date} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                          <td className="py-2.5 px-3 font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                            {row.dateLabel}
                          </td>
                          <td className="py-2.5 px-3 text-right tabular-nums font-semibold">{formatNum(row.totalJobs)}</td>
                          <td className="py-2.5 px-3 text-right tabular-nums text-emerald-600 dark:text-emerald-400 font-semibold">{formatNum(row.published)}</td>
                          <td className="py-2.5 px-3 text-right tabular-nums text-amber-600 dark:text-amber-400">{formatNum(row.scheduled)}</td>
                          <td className="py-2.5 px-3 text-right tabular-nums text-rose-600 dark:text-rose-400">{formatNum(row.failed)}</td>
                          <td className="py-2.5 px-3 text-right tabular-nums">{row.successRate}%</td>
                          <td className="py-2.5 px-3 text-right tabular-nums font-semibold">{formatNum(row.reach)}</td>
                          <td className="py-2.5 px-3 text-right tabular-nums">{formatNum(row.views)}</td>
                          <td className="py-2.5 px-3 text-right tabular-nums">{formatNum(row.engagements)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            ) : summary.myLastJobs.length === 0 ? (
              <p className="text-xs text-slate-400 py-5 text-center">No uploads created by you yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-400 dark:text-slate-500 font-bold uppercase tracking-wider text-[10px]">
                      <th className="py-2 px-3">Content</th>
                      <th className="py-2 px-3">Channel</th>
                      <th className="py-2 px-3">Status</th>
                      <th className="py-2 px-3 text-right">Reach</th>
                      <th className="py-2 px-3 text-right">Views</th>
                      <th className="py-2 px-3 text-right">Engagements</th>
                      <th className="py-2 px-3 text-right">Created</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
                    {summary.myLastJobs.map(job => (
                      <tr key={job.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="py-2.5 px-3 font-semibold text-slate-900 dark:text-slate-100 max-w-xs truncate">
                          {job.contentTitle}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <PlatformIcon platform={job.platform} className="w-4 h-4 rounded" />
                            <span>{job.assetName}</span>
                          </div>
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                            job.status === 'Published'
                              ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-400 border-emerald-200 dark:border-emerald-900/40'
                              : job.status === 'Failed'
                              ? 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-400 border-rose-200 dark:border-rose-900/40'
                              : 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-400 border-amber-200 dark:border-amber-900/40'
                          }`}>
                            {job.status}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums font-semibold">{formatNum(job.reach)}</td>
                        <td className="py-2.5 px-3 text-right tabular-nums">{formatNum(job.views)}</td>
                        <td className="py-2.5 px-3 text-right tabular-nums">{formatNum(job.engagements)}</td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap text-slate-500">{formatDateShort(job.createdAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          
          {roleLevel >= 2 && (
            <div className="p-5 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs">
              <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3 mb-4 pb-3 border-b border-slate-100 dark:border-slate-800">
                <div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                    <Users className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                    <span>
                      {roleLevel === 2
                        ? 'Team Performance — Fellow Uploaders (L1)'
                        : roleLevel === 3
                        ? 'Team Performance — Assigned Contributors'
                        : 'Team Performance — Workspace Members'}
                    </span>
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Daily member breakdown ({teamRangeLabel})
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <TableRangeControls
                    value={teamRange}
                    onChange={setTeamRange}
                    ariaPrefix="Team performance"
                  />
                  <div className="inline-flex rounded-lg bg-slate-100 dark:bg-slate-800 p-1">
                    <button
                      onClick={() => setTeamViewMode('daily')}
                      className={`px-2.5 py-1 rounded-md text-xs font-semibold cursor-pointer ${
                        teamViewMode === 'daily'
                          ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-2xs'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      Daily
                    </button>
                    <button
                      onClick={() => setTeamViewMode('summary')}
                      className={`px-2.5 py-1 rounded-md text-xs font-semibold cursor-pointer ${
                        teamViewMode === 'summary'
                          ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-2xs'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      Range Total
                    </button>
                  </div>
                  <button
                    onClick={() => {
                      const suffix = summary.teamDateRange
                        ? `${summary.teamDateRange.startDate}_to_${summary.teamDateRange.endDate}`
                        : summary.scope;
                      if (teamViewMode === 'daily') {
                        downloadCsv(
                          `daily-team-performance-${suffix}.csv`,
                          ['Date', 'Name', 'Username', 'Role', 'Total Jobs', 'Published', 'Failed', 'Success Rate %', 'Reach', 'Views', 'Engagements'],
                          summary.dailyTeamPerformance.map(r => [
                            r.date, r.name, r.username, r.role, r.totalJobs, r.published, r.failed,
                            r.successRate, r.reach, r.views, r.engagements,
                          ])
                        );
                      } else {
                        downloadCsv(
                          `team-performance-summary-${suffix}.csv`,
                          ['Name', 'Username', 'Role', 'Total Jobs', 'Published', 'Scheduled', 'Failed', 'Success Rate %', 'Reach', 'Views', 'Engagements'],
                          summary.teamPerformance.map(m => [
                            m.name, m.username, m.role, m.totalJobs, m.published, m.scheduled, m.failed,
                            m.successRate, m.reach, m.views, m.engagements,
                          ])
                        );
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Export CSV</span>
                  </button>
                </div>
              </div>

              {teamViewMode === 'daily' ? (
                summary.dailyTeamPerformance.length === 0 ? (
                  <p className="text-xs text-slate-400 py-4">No daily team activity in this date range.</p>
                ) : (
                  <div className="overflow-x-auto max-h-96 overflow-y-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead className="sticky top-0 bg-white dark:bg-slate-900">
                        <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-400 dark:text-slate-500 font-bold uppercase tracking-wider text-[10px]">
                          <th className="py-2 px-3">Date</th>
                          <th className="py-2 px-3">Member</th>
                          <th className="py-2 px-3">Role</th>
                          <th className="py-2 px-3 text-right">Uploads</th>
                          <th className="py-2 px-3 text-right">Published</th>
                          <th className="py-2 px-3 text-right">Failed</th>
                          <th className="py-2 px-3 text-right">Reach</th>
                          <th className="py-2 px-3 text-right">Views</th>
                          <th className="py-2 px-3 text-right">Engagements</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
                        {summary.dailyTeamPerformance.map(row => (
                          <tr key={`${row.date}-${row.memberId}`} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                            <td className="py-2.5 px-3 whitespace-nowrap text-slate-600 dark:text-slate-300 font-medium">
                              {row.dateLabel}
                            </td>
                            <td className="py-2.5 px-3 font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                              {row.name} <span className="text-slate-400 font-normal">@{row.username}</span>
                            </td>
                            <td className="py-2.5 px-3 whitespace-nowrap">
                              <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                                {row.role}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-right tabular-nums">{formatNum(row.totalJobs)}</td>
                            <td className="py-2.5 px-3 text-right tabular-nums text-emerald-600 dark:text-emerald-400 font-semibold">{formatNum(row.published)}</td>
                            <td className="py-2.5 px-3 text-right tabular-nums text-rose-600 dark:text-rose-400">{formatNum(row.failed)}</td>
                            <td className="py-2.5 px-3 text-right tabular-nums font-semibold">{formatNum(row.reach)}</td>
                            <td className="py-2.5 px-3 text-right tabular-nums">{formatNum(row.views)}</td>
                            <td className="py-2.5 px-3 text-right tabular-nums">{formatNum(row.engagements)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )
              ) : summary.teamPerformance.length === 0 ? (
                <p className="text-xs text-slate-400 py-4">No contributor activity recorded in this range.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-400 dark:text-slate-500 font-bold uppercase tracking-wider text-[10px]">
                        <th className="py-2 px-3">Member</th>
                        <th className="py-2 px-3">Role</th>
                        <th className="py-2 px-3 text-right">Total</th>
                        <th className="py-2 px-3 text-right">Published</th>
                        <th className="py-2 px-3 text-right">Failed</th>
                        <th className="py-2 px-3 text-right">Reach</th>
                        <th className="py-2 px-3 text-right">Views</th>
                        <th className="py-2 px-3 text-right">Engagements</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
                      {summary.teamPerformance.map(member => (
                        <tr key={member.memberId} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                          <td className="py-2.5 px-3 font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                            {member.name} <span className="text-slate-400 font-normal">@{member.username}</span>
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                              {member.role}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-right tabular-nums">{formatNum(member.totalJobs)}</td>
                          <td className="py-2.5 px-3 text-right tabular-nums text-emerald-600 dark:text-emerald-400 font-semibold">{formatNum(member.published)}</td>
                          <td className="py-2.5 px-3 text-right tabular-nums text-rose-600 dark:text-rose-400">{formatNum(member.failed)}</td>
                          <td className="py-2.5 px-3 text-right tabular-nums font-semibold">{formatNum(member.reach)}</td>
                          <td className="py-2.5 px-3 text-right tabular-nums">{formatNum(member.views)}</td>
                          <td className="py-2.5 px-3 text-right tabular-nums">{formatNum(member.engagements)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          
          <div className="p-5 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs">
            <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3 mb-4 pb-3 border-b border-slate-100 dark:border-slate-800">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <Clock className="w-4 h-4 text-amber-500" />
                  <span>
                    {roleLevel === 1 ? 'My Publishing History (Daily / 6M)' : 'Publishing History (Daily / 6M)'}
                  </span>
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Daily publishing outcomes and reach ({historyRangeLabel})
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {historyViewMode === 'daily' && (
                  <TableRangeControls
                    value={historyRange}
                    onChange={setHistoryRange}
                    ariaPrefix="Publishing history"
                  />
                )}
                <div className="inline-flex rounded-lg bg-slate-100 dark:bg-slate-800 p-1">
                  <button
                    onClick={() => setHistoryViewMode('daily')}
                    className={`px-2.5 py-1 rounded-md text-xs font-semibold cursor-pointer ${
                      historyViewMode === 'daily'
                        ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-2xs'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    Daily
                  </button>
                  <button
                    onClick={() => setHistoryViewMode('monthly')}
                    className={`px-2.5 py-1 rounded-md text-xs font-semibold cursor-pointer ${
                      historyViewMode === 'monthly'
                        ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-2xs'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    Monthly (6M)
                  </button>
                </div>
                <button
                  onClick={() => {
                    const suffix = summary.historyDateRange
                      ? `${summary.historyDateRange.startDate}_to_${summary.historyDateRange.endDate}`
                      : summary.scope;
                    if (historyViewMode === 'daily') {
                      downloadCsv(
                        `daily-publishing-history-${suffix}.csv`,
                        ['Date', 'Total Jobs', 'Published', 'Scheduled', 'Failed', 'Success Rate %', 'Reach', 'Views', 'Engagements'],
                        summary.dailyPublishingHistory.map(r => [
                          r.date, r.totalJobs, r.published, r.scheduled, r.failed,
                          r.successRate, r.reach, r.views, r.engagements,
                        ])
                      );
                    } else {
                      downloadCsv(
                        `monthly-publishing-history-${summary.scope}.csv`,
                        ['Month', 'Total Jobs', 'Published', 'Scheduled', 'Failed', 'Success Rate %', 'Reach', 'Views', 'Engagements'],
                        summary.sixMonthTrackRecord.map(m => [
                          m.monthLabel, m.totalJobs, m.published, m.scheduled, m.failed,
                          m.successRate, m.reach, m.views, m.engagements,
                        ])
                      );
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Export CSV</span>
                </button>
              </div>
            </div>

            {historyViewMode === 'daily' ? (
              summary.dailyPublishingHistory.length === 0 ? (
                <p className="text-xs text-slate-400 py-4">No publishing activity in this date range.</p>
              ) : (
                <div className="overflow-x-auto max-h-96 overflow-y-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="sticky top-0 bg-white dark:bg-slate-900">
                      <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-400 dark:text-slate-500 font-bold uppercase tracking-wider text-[10px]">
                        <th className="py-2 px-3">Date</th>
                        <th className="py-2 px-3 text-right">Jobs</th>
                        <th className="py-2 px-3 text-right">Published</th>
                        <th className="py-2 px-3 text-right">Scheduled</th>
                        <th className="py-2 px-3 text-right">Failed</th>
                        <th className="py-2 px-3 text-right">Success %</th>
                        <th className="py-2 px-3 text-right">Reach</th>
                        <th className="py-2 px-3 text-right">Views</th>
                        <th className="py-2 px-3 text-right">Engagements</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
                      {summary.dailyPublishingHistory.map(row => (
                        <tr key={row.date} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                          <td className="py-2.5 px-3 font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                            {row.dateLabel}
                          </td>
                          <td className="py-2.5 px-3 text-right tabular-nums">{formatNum(row.totalJobs)}</td>
                          <td className="py-2.5 px-3 text-right tabular-nums text-emerald-600 dark:text-emerald-400 font-semibold">{formatNum(row.published)}</td>
                          <td className="py-2.5 px-3 text-right tabular-nums text-amber-600 dark:text-amber-400">{formatNum(row.scheduled)}</td>
                          <td className="py-2.5 px-3 text-right tabular-nums text-rose-600 dark:text-rose-400">{formatNum(row.failed)}</td>
                          <td className="py-2.5 px-3 text-right tabular-nums">{row.successRate}%</td>
                          <td className="py-2.5 px-3 text-right tabular-nums font-semibold">{formatNum(row.reach)}</td>
                          <td className="py-2.5 px-3 text-right tabular-nums">{formatNum(row.views)}</td>
                          <td className="py-2.5 px-3 text-right tabular-nums">{formatNum(row.engagements)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-400 dark:text-slate-500 font-bold uppercase tracking-wider text-[10px]">
                      <th className="py-2 px-3">Month</th>
                      <th className="py-2 px-3 text-right">Jobs</th>
                      <th className="py-2 px-3 text-right">Published</th>
                      <th className="py-2 px-3 text-right">Failed</th>
                      <th className="py-2 px-3 text-right">Success %</th>
                      <th className="py-2 px-3 text-right">Reach</th>
                      <th className="py-2 px-3 text-right">Views</th>
                      <th className="py-2 px-3 text-right">Engagements</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
                    {summary.sixMonthTrackRecord.map(row => (
                      <tr key={row.monthKey} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="py-2.5 px-3 font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                          {row.monthLabel}
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums">{formatNum(row.totalJobs)}</td>
                        <td className="py-2.5 px-3 text-right tabular-nums text-emerald-600 dark:text-emerald-400 font-semibold">{formatNum(row.published)}</td>
                        <td className="py-2.5 px-3 text-right tabular-nums text-rose-600 dark:text-rose-400">{formatNum(row.failed)}</td>
                        <td className="py-2.5 px-3 text-right tabular-nums">{row.successRate}%</td>
                        <td className="py-2.5 px-3 text-right tabular-nums font-semibold">{formatNum(row.reach)}</td>
                        <td className="py-2.5 px-3 text-right tabular-nums">{formatNum(row.views)}</td>
                        <td className="py-2.5 px-3 text-right tabular-nums">{formatNum(row.engagements)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          
          <div className="p-5 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100 dark:border-slate-800">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <BarChart3 className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                  <span>
                    {roleLevel >= 4 ? 'Channel Growth & Video Analytics' : 'Assigned Channel Growth & Video Analytics'}
                  </span>
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Performance breakdown across {windowLabel} — posts, reach, views, and top-performing videos.
                </p>
              </div>
              <div className="inline-flex rounded-lg bg-slate-100 dark:bg-slate-800 p-1">
                {(['today', 'weekly', 'monthly'] as TimeWindow[]).map(win => (
                  <button
                    key={win}
                    onClick={() => setActiveWindow(win)}
                    className={`px-3 py-1 rounded-md text-xs font-semibold capitalize transition-colors cursor-pointer ${
                      activeWindow === win
                        ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-2xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    {win === 'today' ? 'Today' : win === 'weekly' ? 'Weekly' : 'Monthly'}
                  </button>
                ))}
              </div>
            </div>

            {windowData && (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                  <MiniStat label="Posts" value={formatNum(windowData.summary.postsCount)} />
                  <MiniStat label="Published" value={formatNum(windowData.summary.publishedCount)} />
                  <MiniStat label="Failed" value={formatNum(windowData.summary.failedCount)} />
                  <MiniStat label="Reach" value={formatNum(windowData.summary.reach)} />
                  <MiniStat label="Views" value={formatNum(windowData.summary.views)} />
                  <MiniStat label="Engagements" value={formatNum(windowData.summary.engagements)} />
                </div>

                
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      Channel Breakdown ({windowLabel})
                    </h3>
                    <button
                      onClick={() =>
                        downloadCsv(
                          `channel-analytics-${activeWindow}.csv`,
                          ['Channel', 'Platform', 'Status', 'Followers', 'Posts', 'Published', 'Failed', 'Reach', 'Views', 'Engagements'],
                          windowData.assetBreakdown.map(a => [
                            a.assetName, a.platform, a.status, a.followers,
                            a.postsCount, a.publishedCount, a.failedCount,
                            a.reach, a.views, a.engagements,
                          ])
                        )
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      <Download className="w-3 h-3" />
                      <span>Export CSV</span>
                    </button>
                  </div>
                  {windowData.assetBreakdown.length === 0 ? (
                    <p className="text-xs text-slate-400 py-4">No channels assigned in this scope.</p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-400 dark:text-slate-500 font-bold uppercase tracking-wider text-[10px]">
                            <th className="py-2 px-3">Channel</th>
                            <th className="py-2 px-3">Status</th>
                            <th className="py-2 px-3 text-right">Followers</th>
                            <th className="py-2 px-3 text-right">Posts</th>
                            <th className="py-2 px-3 text-right">Published</th>
                            <th className="py-2 px-3 text-right">Reach</th>
                            <th className="py-2 px-3 text-right">Views</th>
                            <th className="py-2 px-3 text-right">Engagements</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
                          {windowData.assetBreakdown.map(asset => (
                            <tr key={asset.assetId} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                              <td className="py-2.5 px-3 font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                                <div className="flex items-center gap-2">
                                  <PlatformIcon platform={asset.platform} className="w-5 h-5 rounded" />
                                  <span>{asset.assetName}</span>
                                </div>
                              </td>
                              <td className="py-2.5 px-3 whitespace-nowrap">
                                <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                                  asset.status === 'Connected'
                                    ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-400 border-emerald-200 dark:border-emerald-900/40'
                                    : asset.status === 'Reconnect'
                                    ? 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-400 border-amber-200 dark:border-amber-900/40'
                                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-700'
                                }`}>
                                  {asset.status}
                                </span>
                              </td>
                              <td className="py-2.5 px-3 text-right tabular-nums">{asset.followers}</td>
                              <td className="py-2.5 px-3 text-right tabular-nums">{formatNum(asset.postsCount)}</td>
                              <td className="py-2.5 px-3 text-right tabular-nums">{formatNum(asset.publishedCount)}</td>
                              <td className="py-2.5 px-3 text-right tabular-nums font-semibold">{formatNum(asset.reach)}</td>
                              <td className="py-2.5 px-3 text-right tabular-nums">{formatNum(asset.views)}</td>
                              <td className="py-2.5 px-3 text-right tabular-nums">{formatNum(asset.engagements)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      Top Performing Videos ({windowLabel})
                    </h3>
                    <button
                      onClick={() =>
                        downloadCsv(
                          `top-videos-${activeWindow}.csv`,
                          ['Title', 'Channel', 'Platform', 'Creator', 'Reach', 'Views', 'Likes', 'Comments', 'Shares', 'Engagements', 'Published At'],
                          windowData.topVideos.map(v => [
                            v.title, v.assetName, v.platform, v.creatorName || '—',
                            v.reach, v.views, v.likes, v.comments, v.shares, v.engagements, v.publishedAt,
                          ])
                        )
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      <Download className="w-3 h-3" />
                      <span>Export CSV</span>
                    </button>
                  </div>
                  {windowData.topVideos.length === 0 ? (
                    <p className="text-xs text-slate-400 py-4">No published video metrics in this window yet.</p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-400 dark:text-slate-500 font-bold uppercase tracking-wider text-[10px]">
                            <th className="py-2 px-3">Video</th>
                            <th className="py-2 px-3">Channel</th>
                            {roleLevel >= 2 && <th className="py-2 px-3">Creator</th>}
                            <th className="py-2 px-3 text-right">Reach</th>
                            <th className="py-2 px-3 text-right">Views</th>
                            <th className="py-2 px-3 text-right">Engagements</th>
                            <th className="py-2 px-3 text-right">Date</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
                          {windowData.topVideos.map(video => (
                            <tr key={video.jobId} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                              <td className="py-2.5 px-3 font-semibold text-slate-900 dark:text-slate-100 max-w-xs truncate">
                                <div className="flex items-center gap-1.5">
                                  <span className="truncate">{video.title}</span>
                                  {safeExternalUrl(video.remotePostUrl) && (
                                    <a
                                      href={safeExternalUrl(video.remotePostUrl)}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="text-indigo-500 hover:text-indigo-600 shrink-0"
                                      title="Open live post"
                                    >
                                      <ExternalLink className="w-3 h-3" />
                                    </a>
                                  )}
                                </div>
                              </td>
                              <td className="py-2.5 px-3 whitespace-nowrap">
                                <div className="flex items-center gap-1.5">
                                  <PlatformIcon platform={video.platform} className="w-4 h-4 rounded" />
                                  <span>{video.assetName}</span>
                                </div>
                              </td>
                              {roleLevel >= 2 && (
                                <td className="py-2.5 px-3 whitespace-nowrap text-slate-600 dark:text-slate-300">
                                  {video.creatorName || '—'}
                                </td>
                              )}
                              <td className="py-2.5 px-3 text-right tabular-nums font-semibold">{formatNum(video.reach)}</td>
                              <td className="py-2.5 px-3 text-right tabular-nums">{formatNum(video.views)}</td>
                              <td className="py-2.5 px-3 text-right tabular-nums">{formatNum(video.engagements)}</td>
                              <td className="py-2.5 px-3 text-right whitespace-nowrap text-slate-500">{formatDateShort(video.publishedAt)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>

          
          {summary.failedJobs.length > 0 && (
            <div className="p-5 rounded-xl border border-rose-200/80 dark:border-rose-900/40 bg-white dark:bg-slate-900 shadow-2xs">
              <div className="flex flex-wrap items-center justify-between gap-3 mb-4 pb-3 border-b border-slate-100 dark:border-slate-800">
                <div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-rose-500" />
                    <span>
                      {roleLevel === 1
                        ? 'My Failed Jobs'
                        : roleLevel >= 4
                        ? 'Workspace Failed Jobs (All Tiers)'
                        : 'Failed Jobs on Assigned Channels'}
                    </span>
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {roleLevel === 1
                      ? 'Uploads that failed. Contact an Analyst or Executive to retry.'
                      : 'Includes failed jobs across contributors (including seniors) so nothing gets stuck.'}
                  </p>
                </div>
                <button
                  onClick={() =>
                    downloadCsv(
                      `failed-jobs-${summary.scope}.csv`,
                      ['Content', 'Channel', 'Platform', 'Creator', 'Role', 'Error', 'Updated At'],
                      summary.failedJobs.map(j => [
                        j.contentTitle,
                        j.assetName,
                        j.platform,
                        j.creatorName || currentUser.name,
                        j.creatorRole || currentUser.role,
                        j.lastError || 'Unknown error',
                        j.updatedAt || '',
                      ])
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Export CSV</span>
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-400 dark:text-slate-500 font-bold uppercase tracking-wider text-[10px]">
                      <th className="py-2 px-3">Content</th>
                      <th className="py-2 px-3">Channel</th>
                      {roleLevel >= 2 && <th className="py-2 px-3">Creator</th>}
                      <th className="py-2 px-3">Error Reason</th>
                      <th className="py-2 px-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
                    {summary.failedJobs.map(job => (
                      <tr key={job.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="py-2.5 px-3 font-semibold text-slate-900 dark:text-slate-100 max-w-xs truncate">
                          {job.contentTitle}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <PlatformIcon platform={job.platform} className="w-4 h-4 rounded" />
                            <span>{job.assetName}</span>
                          </div>
                        </td>
                        {roleLevel >= 2 && (
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <span className="font-medium">{job.creatorName || '—'}</span>
                            {job.creatorRole && (
                              <span className={`ml-1.5 text-[10px] px-1.5 py-0.5 rounded font-semibold ${
                                job.isSeniorJob
                                  ? 'bg-purple-50 dark:bg-purple-950/60 text-purple-700 dark:text-purple-300'
                                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                              }`}>
                                {job.creatorRole}
                              </span>
                            )}
                          </td>
                        )}
                        <td className="py-2.5 px-3 text-rose-600 dark:text-rose-400 max-w-sm truncate">
                          {job.lastError || 'Publishing failed'}
                        </td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap">
                          {job.canRetry ? (
                            <button
                              onClick={() => handleRetry(job.id)}
                              disabled={retryingId === job.id}
                              className="px-2.5 py-1 text-[11px] font-semibold text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/50 hover:bg-amber-100 rounded border border-amber-300 dark:border-amber-800 transition-colors cursor-pointer disabled:opacity-50"
                            >
                              {retryingId === job.id ? 'Retrying...' : '↻ Retry'}
                            </button>
                          ) : (
                            <button
                              onClick={() => setActivePage('library')}
                              className="text-slate-500 hover:text-indigo-600 text-xs font-semibold cursor-pointer"
                            >
                              View →
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          
          {roleLevel >= 2 && summary.upcomingSchedule.length > 0 && (
            <div className="p-5 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs">
              <div className="flex flex-wrap items-center justify-between gap-3 mb-4 pb-3 border-b border-slate-100 dark:border-slate-800">
                <div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                    <Clock className="w-4 h-4 text-amber-500" />
                    <span>Upcoming Scheduled Queue</span>
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Next scheduled releases across your scoped channels
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() =>
                      downloadCsv(
                        `upcoming-schedule-${summary.scope}.csv`,
                        ['Content', 'Channel', 'Platform', 'Creator', 'Scheduled Time', 'Aspect Ratio'],
                        summary.upcomingSchedule.map(j => [
                          j.contentTitle, j.assetName, j.platform, j.creatorName || '—',
                          j.scheduledTime || '', j.videoAspectRatio || '',
                        ])
                      )
                    }
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <Download className="w-3 h-3" />
                    <span>Export CSV</span>
                  </button>
                  {canAccessPage(role, 'calendar') && (
                    <button
                      onClick={() => setActivePage('calendar')}
                      className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                    >
                      Open Calendar →
                    </button>
                  )}
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-400 dark:text-slate-500 font-bold uppercase tracking-wider text-[10px]">
                      <th className="py-2 px-3">Content</th>
                      <th className="py-2 px-3">Channel</th>
                      <th className="py-2 px-3">Creator</th>
                      <th className="py-2 px-3">Scheduled For</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
                    {summary.upcomingSchedule.map(job => (
                      <tr key={job.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="py-2.5 px-3 font-semibold text-slate-900 dark:text-slate-100 max-w-xs truncate">
                          {job.contentTitle}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <PlatformIcon platform={job.platform} className="w-4 h-4 rounded" />
                            <span>{job.assetName}</span>
                          </div>
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap text-slate-600 dark:text-slate-300">
                          {job.creatorName || '—'}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap tabular-nums text-slate-600 dark:text-slate-300">
                          {formatDateShort(job.scheduledTime)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
};

interface TableRangeControlsProps {
  value: TableRangeState;
  onChange: (next: TableRangeState) => void;
  ariaPrefix: string;
}

const TableRangeControls: React.FC<TableRangeControlsProps> = ({ value, onChange, ariaPrefix }) => (
  <div className="flex flex-wrap items-center gap-1.5">
    <div className="inline-flex rounded-lg bg-slate-100 dark:bg-slate-800 p-0.5">
      {RANGE_PRESETS.map(p => (
        <button
          key={p.days}
          onClick={() => onChange({ preset: p.days, startDate: '', endDate: '' })}
          className={`px-2 py-1 rounded-md text-[11px] font-semibold cursor-pointer transition-colors ${
            value.preset === p.days
              ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-2xs'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          {p.label}
        </button>
      ))}
    </div>
    <input
      type="date"
      value={value.startDate}
      onChange={e => onChange({ preset: 'custom', startDate: e.target.value, endDate: value.endDate })}
      aria-label={`${ariaPrefix} start date`}
      className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-[11px] text-slate-700 dark:text-slate-200"
    />
    <span className="text-[11px] text-slate-400">–</span>
    <input
      type="date"
      value={value.endDate}
      onChange={e => onChange({ preset: 'custom', startDate: value.startDate, endDate: e.target.value })}
      aria-label={`${ariaPrefix} end date`}
      className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-[11px] text-slate-700 dark:text-slate-200"
    />
  </div>
);

interface MetricCardProps {
  label: string;
  value: string;
  sub: string;
  icon: React.ReactNode;
  tone: 'indigo' | 'emerald' | 'amber' | 'rose' | 'blue' | 'slate';
}

const TONE_CLASSES: Record<MetricCardProps['tone'], string> = {
  indigo: 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400',
  emerald: 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400',
  amber: 'bg-amber-50 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400',
  rose: 'bg-rose-50 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400',
  blue: 'bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400',
  slate: 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400',
};

const MetricCard: React.FC<MetricCardProps> = ({ label, value, sub, icon, tone }) => (
  <div className="p-5 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs">
    <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
      <span className="font-semibold uppercase tracking-wider text-[10px]">{label}</span>
      <div className={`w-8 h-8 rounded-lg flex items-center justify-center ${TONE_CLASSES[tone]}`}>
        {icon}
      </div>
    </div>
    <div className="text-2xl font-extrabold text-slate-900 dark:text-white mt-2 mb-1 tabular-nums truncate">
      {value}
    </div>
    <div className="text-xs text-slate-500 dark:text-slate-400 truncate">{sub}</div>
  </div>
);

const MiniStat: React.FC<{ label: string; value: string; sub?: string }> = ({ label, value, sub }) => (
  <div className="p-3 rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40">
    <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">
      {label}
    </div>
    <div className="text-lg font-extrabold text-slate-900 dark:text-white mt-0.5 tabular-nums">
      {value}
    </div>
    {sub && (
      <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
        {sub}
      </div>
    )}
  </div>
);
