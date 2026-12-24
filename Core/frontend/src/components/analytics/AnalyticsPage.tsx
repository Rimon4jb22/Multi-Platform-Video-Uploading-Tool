import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useApp } from '../../context/AppContext';
import { hasMinRole } from '../../lib/rbac';
import { safeExternalUrl } from '../../lib/urlSafety';
import {
  Activity,
  AlertCircle,
  ArrowUpDown,
  Award,
  BarChart3,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  ExternalLink,
  Eye,
  Filter,
  Heart,
  Layers,
  LineChart,
  MessageSquare,
  PieChart,
  Printer,
  RefreshCw,
  RotateCcw,
  Share2,
  Sparkles,
  TrendingUp,
  Users
} from 'lucide-react';
import { PlatformIcon } from '../PlatformIcon';
import { AnalyticsSummaryResponse } from '../../types';
import { api, ApiError } from '../../lib/api';
import { metricsSyncLabel } from '../../lib/analyticsStatus';
import { escapeCsvCell } from '../../lib/csvSafety.mjs';
import {
  AreaTrendChart,
  CategoryStackedChart,
  DonutShareChart,
  formatCompact,
  PLATFORM_COLORS,
  PlatformComparisonChart
} from './AnalyticsCharts';
import { AnalyticsPrintReport } from './AnalyticsPrintReport';

type TrendMetric = 'publishing' | 'views' | 'reach' | 'followers';
type CompareMetric = 'followers' | 'views' | 'reach' | 'engagements' | 'publishedCount';
type DonutMetric = 'published' | 'views' | 'followers' | 'category';
type SortMetric = 'views' | 'followers' | 'followerGain' | 'reach' | 'engagements' | 'publishedCount';

function formatGain(n: number): string {
  if (!n) return '0';
  return `${n > 0 ? '+' : ''}${formatCompact(n)}`;
}

function syncBadgeStyle(status: string): string {
  switch (status) {
    case 'ok':
      return 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800/60';
    case 'partial':
    case 'scope_limited':
      return 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800/60';
    case 'error':
      return 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800/60';
    default:
      return 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700';
  }
}

export const AnalyticsPage: React.FC = () => {
  const { settings, showToast, accessibleAssets, currentUser } = useApp();
  const isManagerOrAbove = hasMinRole(currentUser?.role, 'Manager');
  const allowedPlatforms = useMemo(
    () => new Set(accessibleAssets.map(a => a.platform)),
    [accessibleAssets]
  );


  const [days, setDays] = useState<number>(30);
  const [useCustomDates, setUseCustomDates] = useState<boolean>(false);
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');
  const [platformFilter, setPlatformFilter] = useState<string>('All');
  const [handleFilter, setHandleFilter] = useState<string>('All');
  const [categoryFilter, setCategoryFilter] = useState<string>('All');
  const [statusFilter, setStatusFilter] = useState<string>('All');
  const [sortBy, setSortBy] = useState<SortMetric>('views');


  const [trendMetric, setTrendMetric] = useState<TrendMetric>('publishing');
  const [trendMode, setTrendMode] = useState<'area' | 'bar'>('area');
  const [compareMetric, setCompareMetric] = useState<CompareMetric>('followers');
  const [donutMetric, setDonutMetric] = useState<DonutMetric>('published');
  const [decisionTab, setDecisionTab] = useState<'best' | 'worst' | 'matrix'>('best');

  const [data, setData] = useState<AnalyticsSummaryResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [syncing, setSyncing] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [expandedPlatforms, setExpandedPlatforms] = useState<Record<string, boolean>>({
    YouTube: true,
    Facebook: false,
    Instagram: false,
    TikTok: false
  });

  const loadSummary = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const params = new URLSearchParams({ days: String(days) });
      if (useCustomDates && startDate) params.set('startDate', startDate);
      if (useCustomDates && endDate) params.set('endDate', endDate);
      if (platformFilter !== 'All') params.set('platform', platformFilter);
      if (handleFilter !== 'All') params.set('assetId', handleFilter);
      if (categoryFilter !== 'All') params.set('category', categoryFilter);
      if (statusFilter !== 'All') params.set('status', statusFilter);

      const res = await api<AnalyticsSummaryResponse>(`analytics/summary/?${params.toString()}`, { signal });
      if (signal?.aborted) return;
      setData(res);
    } catch (err) {
      if (signal?.aborted) return;
      const msg = err instanceof Error ? err.message : 'Failed to load analytics summary.';
      setErrorMsg(msg);
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
      }
    }
  }, [days, useCustomDates, startDate, endDate, platformFilter, handleFilter, categoryFilter, statusFilter]);

  useEffect(() => {
    const controller = new AbortController();
    void loadSummary(controller.signal);
    return () => controller.abort();
  }, [loadSummary]);

  const handleSyncMetrics = async () => {
    setSyncing(true);
    try {
      const res = await api<{ syncedAt: string; assetCount: number; results: Array<{ syncStatus: string }> }>(
        'analytics/sync/',
        { method: 'POST' }
      );
      const okCount = res.results.filter(r => r.syncStatus === 'ok').length;
      showToast(
        `Synced ${res.assetCount} social assets (${okCount} full live sync).`,
        'success'
      );
      await loadSummary();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to sync platform metrics.';
      const code = err instanceof ApiError ? err.code : undefined;
      showToast(msg, 'error', code);
    } finally {
      setSyncing(false);
    }
  };

  const resetFilters = () => {
    setDays(30);
    setUseCustomDates(false);
    setStartDate('');
    setEndDate('');
    setPlatformFilter('All');
    setHandleFilter('All');
    setCategoryFilter('All');
    setStatusFilter('All');
  };

  const hasActiveFilters =
    days !== 30 ||
    useCustomDates ||
    platformFilter !== 'All' ||
    handleFilter !== 'All' ||
    categoryFilter !== 'All' ||
    statusFilter !== 'All';

  const togglePlatformExpand = (plt: string) => {
    setExpandedPlatforms(prev => ({ ...prev, [plt]: !prev[plt] }));
  };

  const availableCategories = useMemo(() => {
    if (data?.filters.availableCategories?.length) return data.filters.availableCategories;
    return settings.contentCategories?.length ? settings.contentCategories : ['News Media'];
  }, [data, settings.contentCategories]);

  const availableHandles = useMemo(() => {
    const handles = data?.filters.availableHandles || [];
    if (platformFilter === 'All') return handles;
    return handles.filter(h => h.platform === platformFilter);
  }, [data, platformFilter]);

  const visiblePlatforms = useMemo(() => {
    const list = data?.platforms || [];
    if (isManagerOrAbove) return list;
    return list.filter(p => allowedPlatforms.has(p.platform) && p.handleCount > 0);
  }, [data, isManagerOrAbove, allowedPlatforms]);

  const sortedPlatforms = useMemo(() => {
    const list = [...visiblePlatforms];
    list.sort((a, b) => (b[sortBy] || 0) - (a[sortBy] || 0));
    return list;
  }, [visiblePlatforms, sortBy]);

  const sortedCategories = useMemo(() => {
    const list = [...(data?.categories || [])];
    list.sort((a, b) => {
      if (sortBy === 'followers' || sortBy === 'followerGain') {
        return b.contentCount - a.contentCount;
      }
      return (b[sortBy] || 0) - (a[sortBy] || 0);
    });
    return list;
  }, [data, sortBy]);


  const insights = useMemo(() => {
    if (!data) return null;
    const plts = visiblePlatforms;
    const topAudiencePlt = [...plts].sort((a, b) => b.followers - a.followers || b.publishedCount - a.publishedCount)[0];
    const topViewsPlt = [...plts].sort((a, b) => b.views - a.views || b.publishedCount - a.publishedCount)[0];
    const topCat = [...(data.categories || [])].sort((a, b) => b.views - a.views || b.publishedCount - a.publishedCount)[0];
    return {
      topAudiencePlt,
      topViewsPlt,
      topCat
    };
  }, [data, visiblePlatforms]);


  const timelinePoints = useMemo(() => {
    return (data?.trend || []).map(pt => {
      let value = pt.publishedCount;
      let secondaryValue = pt.scheduledCount;
      if (trendMetric === 'views') {
        value = pt.views;
        secondaryValue = 0;
      } else if (trendMetric === 'reach') {
        value = pt.reach;
        secondaryValue = 0;
      } else if (trendMetric === 'followers') {
        value = pt.followers;
        secondaryValue = 0;
      }
      return {
        date: pt.date,
        label: pt.label,
        value,
        secondaryValue,
        tooltipLines: [
          `Pub: ${pt.publishedCount}`,
          `Sched: ${pt.scheduledCount}`,
          `Views: ${formatCompact(pt.views)}`,
          `Followers: ${formatCompact(pt.followers)}`
        ]
      };
    });
  }, [data, trendMetric]);


  const platformCompareItems = useMemo(() => {
    return sortedPlatforms.map(p => ({
      platform: p.platform,
      value: p[compareMetric] || 0,
      subLabel: `${p.handleCount} ${p.handleCount === 1 ? 'handle' : 'handles'}`
    }));
  }, [sortedPlatforms, compareMetric]);


  const donutData = useMemo(() => {
    if (!data) return { slices: [], centerLabel: 'Total', centerValue: '0' };
    if (donutMetric === 'category') {
      const catColors = ['#4f46e5', '#0ea5e9', '#10b981', '#f59e0b', '#ec4899', '#8b5cf6'];
      const total = data.categories.reduce((s, c) => s + c.contentCount, 0);
      return {
        centerLabel: 'Contents',
        centerValue: formatCompact(total),
        slices: data.categories.map((c, idx) => ({
          label: c.category,
          value: c.contentCount,
          color: catColors[idx % catColors.length],
          pct: total > 0 ? Math.round((c.contentCount / total) * 100) : 0
        }))
      };
    }

    const total = visiblePlatforms.reduce((s, p) => {
      const v = donutMetric === 'published' ? p.publishedCount : donutMetric === 'views' ? p.views : p.followers;
      return s + v;
    }, 0);

    return {
      centerLabel: donutMetric === 'published' ? 'Published' : donutMetric === 'views' ? 'Views' : 'Followers',
      centerValue: formatCompact(total),
      slices: visiblePlatforms.map(p => {
        const val = donutMetric === 'published' ? p.publishedCount : donutMetric === 'views' ? p.views : p.followers;
        return {
          label: p.platform,
          value: val,
          color: PLATFORM_COLORS[p.platform]?.hex || '#64748b',
          pct: total > 0 ? Math.round((val / total) * 100) : 0
        };
      })
    };
  }, [data, donutMetric, visiblePlatforms]);

  const activeWindowLabel = useCustomDates && (startDate || endDate)
    ? `${startDate || 'Start'} to ${endDate || 'Today'}`
    : `Last ${days} Days`;

  const activeFilterSummary = [
    `Platform: ${platformFilter}`,
    handleFilter !== 'All'
      ? `Handle: ${data?.filters.availableHandles?.find(h => h.id === handleFilter)?.name || handleFilter}`
      : 'Handle: All',
    `Category: ${categoryFilter}`,
    `Status: ${statusFilter}`,
  ].join(' · ');

  const exportCsv = () => {
    if (!data) return;
    const s = data.summary;
    const rows: Array<Array<string | number>> = [
      [
        'Section',
        'Date / Period',
        'Platform',
        'Handle / Item',
        'Category',
        'Status / Info',
        'Followers',
        'Follower Gain',
        'Views',
        'Reach',
        'Engagements',
        'Published',
        'Scheduled',
        'Failed',
        'Details / URL',
      ],
      [
        'Executive Summary',
        activeWindowLabel,
        platformFilter,
        `${s.connectedAssets}/${s.totalAssets} connected handles`,
        categoryFilter,
        `Delivery ${s.successRate}% (${s.totalContents} contents, ${s.totalJobs} jobs)`,
        s.totalFollowers,
        s.followerGain,
        s.totalViews,
        s.totalReach,
        s.totalEngagements,
        s.publishedJobs,
        s.scheduledJobs,
        s.failedJobs,
        `ViewsGain=${s.viewsGain}; Shares=${s.totalShares || 0}; WatchMin=${s.totalWatchMinutes || 0}; AvgViewSec=${s.avgViewDurationSec || 0}; Filters=[${activeFilterSummary}]`,
      ],
    ];

    for (const pt of data.trend) {
      rows.push([
        'Daily Trend',
        pt.date,
        platformFilter,
        pt.label,
        categoryFilter,
        'Daily Snapshot',
        pt.followers,
        0,
        pt.views,
        pt.reach,
        0,
        pt.publishedCount,
        pt.scheduledCount,
        0,
        '',
      ]);
    }

    for (const p of sortedPlatforms) {
      rows.push([
        'Platform Total',
        activeWindowLabel,
        p.platform,
        `${p.handleCount} handles`,
        categoryFilter,
        p.syncStatus,
        p.followers,
        p.followerGain,
        p.views,
        p.reach,
        p.engagements,
        p.publishedCount,
        p.scheduledCount,
        p.failedCount,
        `ViewsGain=${p.viewsGain}; PublishedShare=${p.shareOfPublishedPct}%; ViewsShare=${p.shareOfViewsPct}%`,
      ]);
      for (const h of p.handles) {
        rows.push([
          'Handle Breakdown',
          activeWindowLabel,
          p.platform,
          `${h.name} (${h.handle || 'no-handle'})`,
          categoryFilter,
          `${h.status} / ${h.syncStatus}`,
          h.followers,
          h.followerGain,
          h.views,
          h.reach,
          h.engagements,
          h.publishedCount,
          h.scheduledCount,
          h.failedCount,
          h.syncNote || '',
        ]);
      }
    }

    for (const c of sortedCategories) {
      rows.push([
        'Content Category',
        activeWindowLabel,
        'All',
        `${c.contentCount} content items`,
        c.category,
        'Category Total',
        0,
        0,
        c.views,
        c.reach,
        c.engagements,
        c.publishedCount,
        c.scheduledCount,
        c.failedCount,
        '',
      ]);
    }

    for (const pair of data.bestCategoryPlatforms || []) {
      rows.push([
        'Category x Platform',
        activeWindowLabel,
        pair.platform,
        `${pair.avgViewsPerPost} avg views/post`,
        pair.category,
        'Matrix Pair',
        0,
        0,
        pair.views,
        0,
        pair.engagements,
        pair.publishedCount,
        0,
        0,
        '',
      ]);
    }

    for (const item of data.topContent || []) {
      const itemEng = item.likes + item.comments + item.shares;
      rows.push([
        'Top Content',
        item.publishedAt || '',
        item.platform,
        item.title,
        item.category,
        `Published (${item.assetName})`,
        0,
        0,
        item.views,
        item.reach,
        itemEng,
        1,
        0,
        0,
        item.remotePostUrl || '',
      ]);
    }

    for (const item of data.bottomContent || []) {
      const itemEng = item.likes + item.comments + item.shares;
      rows.push([
        'Needs Attention Content',
        item.publishedAt || '',
        item.platform,
        item.title,
        item.category,
        `Attention (${item.assetName})`,
        0,
        0,
        item.views,
        item.reach,
        itemEng,
        1,
        0,
        0,
        item.remotePostUrl || '',
      ]);
    }

    const csv = '\uFEFF' + rows.map(r => r.map(escapeCsvCell).join(',')).join('\r\n');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    link.download = `smpmt-analytics-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(link.href);
    showToast(`Exported ${rows.length - 1} analytics rows as CSV`, 'success');
  };

  const printReport = () => {
    window.print();
  };

  const summary = data?.summary;

  return (
    <>
      {data && (
        <AnalyticsPrintReport
          data={data}
          workspaceName={settings.workspaceName}
          timezone={settings.timezone}
          preparedBy={currentUser?.name || currentUser?.username || 'Workspace Member'}
          preparedRole={currentUser?.role || 'Member'}
          sortedPlatforms={sortedPlatforms}
          sortedCategories={sortedCategories}
          windowLabel={activeWindowLabel}
          filterSummary={activeFilterSummary}
        />
      )}
      <div className="space-y-6 print:hidden">
      
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-slate-200/80 dark:border-slate-800/80">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold font-display text-slate-900 dark:text-white tracking-tight">
              Executive Performance & Analytics
            </h1>
            <span className="hidden print:inline-block text-xs font-semibold text-slate-500">
              · {settings.workspaceName}
            </span>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Visual insights across all connected social handles, platforms, and content categories.
            {summary?.lastSyncedAt && (
              <span className="ml-2 text-indigo-600 dark:text-indigo-400 font-medium">
                Last synced: {new Date(summary.lastSyncedAt).toLocaleString()}
              </span>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 print:hidden">
          <button
            type="button"
            onClick={handleSyncMetrics}
            disabled={syncing}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white shadow-2xs transition-colors cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
            <span>{syncing ? 'Syncing Live Metrics...' : 'Sync Live Metrics'}</span>
          </button>

          <button
            type="button"
            onClick={printReport}
            disabled={!data}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700/60 disabled:opacity-50 text-slate-700 dark:text-slate-200 shadow-2xs transition-colors cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5 text-slate-500" />
            <span>Print / Save PDF</span>
          </button>

          <button
            type="button"
            onClick={exportCsv}
            disabled={!data}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700/60 disabled:opacity-50 text-slate-700 dark:text-slate-200 shadow-2xs transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-slate-500" />
            <span>Export CSV</span>
          </button>
        </div>
      </div>

      
      <div className="p-3.5 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs space-y-2.5 print:hidden">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400 mr-1">
              <Filter className="w-3.5 h-3.5" />
              Window:
            </span>
            {[
              { label: '7D', value: 7 },
              { label: '30D', value: 30 },
              { label: '90D', value: 90 },
              { label: 'All Time', value: 0 }
            ].map(opt => (
              <button
                key={opt.value}
                type="button"
                onClick={() => {
                  setUseCustomDates(false);
                  setDays(opt.value);
                }}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  !useCustomDates && days === opt.value
                    ? 'bg-indigo-600 text-white shadow-2xs'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-700'
                }`}
              >
                {opt.label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setUseCustomDates(v => !v)}
              className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                useCustomDates
                  ? 'bg-indigo-600 text-white shadow-2xs'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-700'
              }`}
            >
              Custom Range
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {useCustomDates && (
              <div className="flex items-center gap-1.5 text-xs">
                <input
                  type="date"
                  aria-label="Start date"
                  value={startDate}
                  onChange={e => setStartDate(e.target.value)}
                  className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200"
                />
                <span className="text-slate-400">to</span>
                <input
                  type="date"
                  aria-label="End date"
                  value={endDate}
                  onChange={e => setEndDate(e.target.value)}
                  className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200"
                />
              </div>
            )}

            <select
              aria-label="Filter by platform"
              value={platformFilter}
              onChange={e => {
                setPlatformFilter(e.target.value);
                setHandleFilter('All');
              }}
              className="px-2.5 py-1.5 rounded-lg text-xs font-semibold border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200"
            >
              <option value="All">All Platforms</option>
              {(isManagerOrAbove
                ? ['YouTube', 'Facebook', 'Instagram', 'TikTok']
                : Array.from(allowedPlatforms)
              ).map(plt => (
                <option key={plt} value={plt}>{plt}</option>
              ))}
            </select>

            <select
              aria-label="Filter by handle"
              value={handleFilter}
              onChange={e => setHandleFilter(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg text-xs font-semibold border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200"
            >
              <option value="All">All Handles ({availableHandles.length})</option>
              {availableHandles.map(h => (
                <option key={h.id} value={h.id}>
                  {h.name} ({h.platform})
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by content category"
              value={categoryFilter}
              onChange={e => setCategoryFilter(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg text-xs font-semibold border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200"
            >
              <option value="All">All Categories</option>
              {availableCategories.map(cat => (
                <option key={cat} value={cat}>{cat}</option>
              ))}
            </select>

            <select
              aria-label="Filter by job status"
              value={statusFilter}
              onChange={e => setStatusFilter(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg text-xs font-semibold border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200"
            >
              <option value="All">All Statuses</option>
              <option value="Published">Published</option>
              <option value="Scheduled">Scheduled</option>
              <option value="Ready">Ready</option>
              <option value="Failed">Failed</option>
            </select>

            <div className="inline-flex items-center gap-1">
              <ArrowUpDown className="w-3.5 h-3.5 text-slate-400" />
              <select
                aria-label="Sort breakdowns by metric"
                value={sortBy}
                onChange={e => setSortBy(e.target.value as SortMetric)}
                className="px-2.5 py-1.5 rounded-lg text-xs font-semibold border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200"
              >
                <option value="views">Sort: Views</option>
                <option value="followers">Sort: Followers</option>
                <option value="followerGain">Sort: Follower Gain</option>
                <option value="reach">Sort: Reach</option>
                <option value="engagements">Sort: Engagements</option>
                <option value="publishedCount">Sort: Published</option>
              </select>
            </div>

            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetFilters}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Reset</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {errorMsg && (
        <div className="p-4 rounded-2xl border border-rose-200 dark:border-rose-900/60 bg-rose-50/70 dark:bg-rose-950/30 flex items-center gap-3 text-xs text-rose-700 dark:text-rose-300">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {loading && !data && (
        <div className="p-8 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-col items-center justify-center gap-2 text-xs text-slate-500 dark:text-slate-400">
          <RefreshCw className="w-5 h-5 animate-spin text-indigo-600 dark:text-indigo-400" />
          <span>Loading analytics summary…</span>
        </div>
      )}

      
      {insights && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="p-3.5 rounded-2xl border border-indigo-100 dark:border-indigo-900/50 bg-gradient-to-br from-indigo-50/70 to-white dark:from-indigo-950/30 dark:to-slate-900 flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-indigo-600/10 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
              <Award className="w-4.5 h-4.5" />
            </div>
            <div className="min-w-0 text-xs">
              <div className="text-[10px] font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                Top Audience Platform
              </div>
              <div className="font-bold text-slate-900 dark:text-white truncate">
                {insights.topAudiencePlt
                  ? `${insights.topAudiencePlt.platform} · ${formatCompact(insights.topAudiencePlt.followers)} followers`
                  : 'No platform data'}
              </div>
              <div className="text-[11px] text-slate-500 truncate">
                {insights.topAudiencePlt
                  ? `${insights.topAudiencePlt.handleCount} handles · ${insights.topAudiencePlt.publishedCount} published`
                  : ''}
              </div>
            </div>
          </div>

          <div className="p-3.5 rounded-2xl border border-emerald-100 dark:border-emerald-900/50 bg-gradient-to-br from-emerald-50/70 to-white dark:from-emerald-950/30 dark:to-slate-900 flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-emerald-600/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
              <Sparkles className="w-4.5 h-4.5" />
            </div>
            <div className="min-w-0 text-xs">
              <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                Leading Content Category
              </div>
              <div className="font-bold text-slate-900 dark:text-white truncate">
                {insights.topCat
                  ? `${insights.topCat.category} (${insights.topCat.shareOfContentPct}% share)`
                  : 'No categories'}
              </div>
              <div className="text-[11px] text-slate-500 truncate">
                {insights.topCat
                  ? `${formatCompact(insights.topCat.views)} views · ${insights.topCat.publishedCount} published`
                  : ''}
              </div>
            </div>
          </div>

          <div className="p-3.5 rounded-2xl border border-blue-100 dark:border-blue-900/50 bg-gradient-to-br from-blue-50/70 to-white dark:from-blue-950/30 dark:to-slate-900 flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-blue-600/10 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
              <TrendingUp className="w-4.5 h-4.5" />
            </div>
            <div className="min-w-0 text-xs">
              <div className="text-[10px] font-bold uppercase tracking-wider text-blue-600 dark:text-blue-400">
                Studio Delivery & Reach
              </div>
              <div className="font-bold text-slate-900 dark:text-white truncate">
                {summary ? `${summary.successRate}% delivery · ${formatCompact(summary.totalViews)} views` : '—'}
              </div>
              <div className="text-[11px] text-slate-500 truncate">
                {insights.topViewsPlt
                  ? `Top views: ${insights.topViewsPlt.platform} (${insights.topViewsPlt.shareOfViewsPct}%)`
                  : ''}
              </div>
            </div>
          </div>
        </div>
      )}

      
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs">
          <div className="flex items-center justify-between text-[10px] text-slate-500 dark:text-slate-400 font-semibold uppercase tracking-wider">
            <span>Total Audience & Gain</span>
            <Users className="w-4 h-4 text-indigo-600" />
          </div>
          <div className="flex items-baseline gap-2 mt-2 mb-1">
            <span className="text-3xl font-extrabold text-slate-900 dark:text-white tabular-nums">
              {loading && !summary ? '—' : formatCompact(summary?.totalFollowers || 0)}
            </span>
            {summary && (
              <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${
                summary.followerGain > 0
                  ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                  : summary.followerGain < 0
                    ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300'
                    : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
              }`}>
                {formatGain(summary.followerGain)} gain
              </span>
            )}
          </div>
          <div className="text-xs text-slate-500">
            {summary ? `${summary.connectedAssets}/${summary.totalAssets} active handles connected` : 'Loading handles...'}
          </div>
        </div>

        <div className="p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs">
          <div className="flex items-center justify-between text-[10px] text-slate-500 dark:text-slate-400 font-semibold uppercase tracking-wider">
            <span>Total Views</span>
            <Eye className="w-4 h-4 text-blue-600" />
          </div>
          <div className="flex items-baseline gap-2 mt-2 mb-1">
            <span className="text-3xl font-extrabold text-slate-900 dark:text-white tabular-nums">
              {loading && !summary ? '—' : formatCompact(summary?.totalViews || 0)}
            </span>
            {summary && summary.viewsGain > 0 && (
              <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 dark:bg-blue-950/50 dark:text-blue-300">
                +{formatCompact(summary.viewsGain)}
              </span>
            )}
          </div>
          <div className="text-xs text-slate-500">
            Across selected channels & posts
          </div>
        </div>

        <div className="p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs">
          <div className="flex items-center justify-between text-[10px] text-slate-500 dark:text-slate-400 font-semibold uppercase tracking-wider">
            <span>Reach, Watch Time & Shares</span>
            <Activity className="w-4 h-4 text-purple-600" />
          </div>
          <div className="flex items-baseline gap-2 mt-2 mb-1">
            <span className="text-3xl font-extrabold text-slate-900 dark:text-white tabular-nums">
              {loading && !summary ? '—' : formatCompact(summary?.totalReach || 0)}
            </span>
            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">reach</span>
            {(summary?.totalWatchMinutes || 0) > 0 && (
              <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-purple-50 text-purple-700 dark:bg-purple-950/50 dark:text-purple-300">
                {formatCompact(summary?.totalWatchMinutes || 0)}m watch
              </span>
            )}
          </div>
          <div className="text-xs text-slate-500">
            {formatCompact(summary?.totalEngagements || 0)} eng · {formatCompact(summary?.totalShares || 0)} shares
            {(summary?.avgViewDurationSec || 0) > 0 && ` · ${Math.floor((summary?.avgViewDurationSec || 0) / 60)}m ${(summary?.avgViewDurationSec || 0) % 60}s avg`}
          </div>
        </div>

        <div className="p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs">
          <div className="flex items-center justify-between text-[10px] text-slate-500 dark:text-slate-400 font-semibold uppercase tracking-wider">
            <span>Publishing Throughput</span>
            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
          </div>
          <div className="flex items-baseline gap-2 mt-2 mb-1">
            <span className="text-3xl font-extrabold text-slate-900 dark:text-white tabular-nums">
              {loading && !summary ? '—' : (summary?.publishedJobs || 0)}
            </span>
            <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300">
              {summary?.successRate ?? 0}% delivery
            </span>
          </div>
          <div className="text-xs text-slate-500">
            {summary ? `${summary.scheduledJobs} scheduled · ${summary.failedJobs} failed · ${summary.totalContents} ${summary.totalContents === 1 ? 'content' : 'contents'}` : 'Loading queue...'}
          </div>
        </div>
      </div>

      
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        
        <div className="p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
            <div>
              <h2 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <TrendingUp className="w-4 h-4 text-indigo-600" />
                <span>Growth & Publishing Timeline</span>
              </h2>
            </div>
            <div className="flex items-center gap-2 print:hidden">
              <select
                aria-label="Timeline metric"
                value={trendMetric}
                onChange={e => setTrendMetric(e.target.value as TrendMetric)}
                className="px-2.5 py-1 rounded-lg text-xs font-semibold border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200"
              >
                <option value="publishing">Publishing Volume</option>
                <option value="views">Views</option>
                <option value="reach">Reach</option>
                <option value="followers">Followers</option>
              </select>
              <div className="inline-flex rounded-lg p-0.5 bg-slate-100 dark:bg-slate-800">
                <button
                  type="button"
                  onClick={() => setTrendMode('area')}
                  className={`p-1 rounded-md cursor-pointer ${trendMode === 'area' ? 'bg-white dark:bg-slate-700 text-indigo-600 shadow-2xs' : 'text-slate-400'}`}
                  title="Area / Line Chart"
                >
                  <LineChart className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setTrendMode('bar')}
                  className={`p-1 rounded-md cursor-pointer ${trendMode === 'bar' ? 'bg-white dark:bg-slate-700 text-indigo-600 shadow-2xs' : 'text-slate-400'}`}
                  title="Bar Chart"
                >
                  <BarChart3 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>

          <AreaTrendChart
            points={timelinePoints}
            mode={trendMode}
            colorHex={
              trendMetric === 'views' ? '#2563eb' :
              trendMetric === 'reach' ? '#9333ea' :
              trendMetric === 'followers' ? '#10b981' : '#4f46e5'
            }
            primaryLabel={
              trendMetric === 'publishing' ? 'Published' :
              trendMetric === 'views' ? 'Views' :
              trendMetric === 'reach' ? 'Reach' : 'Followers'
            }
            secondaryLabel={trendMetric === 'publishing' ? 'Scheduled' : undefined}
          />
        </div>

        
        <div className="p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
            <div>
              <h2 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <BarChart3 className="w-4 h-4 text-indigo-600" />
                <span>Platform Performance Comparison</span>
              </h2>
            </div>
            <select
              aria-label="Platform comparison metric"
              value={compareMetric}
              onChange={e => setCompareMetric(e.target.value as CompareMetric)}
              className="px-2.5 py-1 rounded-lg text-xs font-semibold border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 print:hidden"
            >
              <option value="followers">Followers</option>
              <option value="views">Views</option>
              <option value="reach">Reach</option>
              <option value="engagements">Engagements</option>
              <option value="publishedCount">Published Jobs</option>
            </select>
          </div>

          <PlatformComparisonChart
            items={platformCompareItems}
            unitLabel={
              compareMetric === 'followers' ? 'followers' :
              compareMetric === 'views' ? 'views' :
              compareMetric === 'reach' ? 'reach' :
              compareMetric === 'engagements' ? 'eng.' : 'published'
            }
          />
        </div>

        
        <div className="p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
            <div>
              <h2 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <PieChart className="w-4 h-4 text-indigo-600" />
                <span>Share Distribution</span>
              </h2>
            </div>
            <select
              aria-label="Share distribution metric"
              value={donutMetric}
              onChange={e => setDonutMetric(e.target.value as DonutMetric)}
              className="px-2.5 py-1 rounded-lg text-xs font-semibold border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 print:hidden"
            >
              <option value="published">Published Share %</option>
              <option value="views">Views Share %</option>
              <option value="followers">Followers Share %</option>
              <option value="category">Content Category Share %</option>
            </select>
          </div>

          <DonutShareChart
            slices={donutData.slices}
            centerLabel={donutData.centerLabel}
            centerValue={donutData.centerValue}
          />
        </div>

        
        <div className="p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs space-y-4">
          <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <Layers className="w-4 h-4 text-indigo-600" />
              <span>Category × Platform Distribution</span>
            </h2>
            <span className="text-[11px] font-semibold text-slate-400">
              {sortedCategories.length} categories
            </span>
          </div>

          <CategoryStackedChart items={sortedCategories} />
        </div>
      </div>

      
      <div className="p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
          <div>
            <h2 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <Share2 className="w-4 h-4 text-indigo-600" />
              <span>Platform-Wise & Multi-Handle Breakdown</span>
            </h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
              Aggregated metrics across all handles per platform. Expand any platform to inspect individual handles.
            </p>
          </div>
          <span className="text-[11px] font-semibold text-slate-400">
            {summary?.totalAssets || 0} matching handles
          </span>
        </div>

        <div className="space-y-3">
          {sortedPlatforms.map(plt => {
            const isExpanded = !!expandedPlatforms[plt.platform];
            const sortedHandles = [...plt.handles].sort((a, b) => (b[sortBy] || 0) - (a[sortBy] || 0));
            return (
              <div
                key={plt.platform}
                className="rounded-xl border border-slate-200/80 dark:border-slate-800 overflow-hidden bg-slate-50/40 dark:bg-slate-800/20"
              >
                <button
                  type="button"
                  onClick={() => togglePlatformExpand(plt.platform)}
                  className="w-full p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4 text-left hover:bg-slate-100/60 dark:hover:bg-slate-800/50 transition-colors cursor-pointer"
                >
                  <div className="flex items-center gap-3 min-w-[210px]">
                    {isExpanded ? (
                      <ChevronDown className="w-4 h-4 text-slate-400 shrink-0 print:hidden" />
                    ) : (
                      <ChevronRight className="w-4 h-4 text-slate-400 shrink-0 print:hidden" />
                    )}
                    <PlatformIcon platform={plt.platform} className="w-8 h-8 rounded-lg shrink-0" />
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-sm text-slate-900 dark:text-white">{plt.platform}</span>
                        <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${syncBadgeStyle(plt.syncStatus)}`}>
                          {metricsSyncLabel(plt.syncStatus)}
                        </span>
                      </div>
                      <span className="text-[11px] text-slate-500 dark:text-slate-400">
                        {plt.handleCount} {plt.handleCount === 1 ? 'handle' : 'handles'} ({plt.connectedCount} connected)
                      </span>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 flex-1 text-xs">
                    <div>
                      <span className="text-[10px] uppercase tracking-wider text-slate-400 block">Followers</span>
                      <span className="font-bold text-slate-900 dark:text-white tabular-nums">
                        {formatCompact(plt.followers)}
                      </span>
                      {plt.followerGain !== 0 && (
                        <span className={`ml-1.5 text-[10px] font-bold ${plt.followerGain > 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                          {formatGain(plt.followerGain)}
                        </span>
                      )}
                    </div>
                    <div>
                      <span className="text-[10px] uppercase tracking-wider text-slate-400 block">Views</span>
                      <span className="font-bold text-slate-900 dark:text-white tabular-nums">
                        {formatCompact(plt.views)}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] uppercase tracking-wider text-slate-400 block">Reach</span>
                      <span className="font-bold text-slate-900 dark:text-white tabular-nums">
                        {formatCompact(plt.reach)}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] uppercase tracking-wider text-slate-400 block">Published</span>
                      <span className="font-bold text-slate-900 dark:text-white tabular-nums">
                        {plt.publishedCount}
                        <span className="text-[10px] font-normal text-slate-400 ml-1">
                          / {plt.totalJobs} jobs
                        </span>
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] uppercase tracking-wider text-slate-400 block">Share</span>
                      <span className="font-mono font-bold text-indigo-600 dark:text-indigo-400">
                        {plt.shareOfPublishedPct}% pub · {plt.shareOfViewsPct}% views
                      </span>
                    </div>
                  </div>
                </button>

                {isExpanded && (
                  <div className="border-t border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3">
                    {sortedHandles.length === 0 ? (
                      <p className="text-xs text-slate-400 py-2">No handles match the current filter for {plt.platform}.</p>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-xs text-left">
                          <thead>
                            <tr className="text-[10px] uppercase tracking-wider text-slate-400 border-b border-slate-100 dark:border-slate-800">
                              <th className="py-2 pr-3 font-semibold">Handle / Account</th>
                              <th className="py-2 px-3 font-semibold">Status</th>
                              <th className="py-2 px-3 font-semibold text-right">Followers</th>
                              <th className="py-2 px-3 font-semibold text-right">Gain</th>
                              <th className="py-2 px-3 font-semibold text-right">Views</th>
                              <th className="py-2 px-3 font-semibold text-right">Reach</th>
                              <th className="py-2 px-3 font-semibold text-right">Published</th>
                              <th className="py-2 pl-3 font-semibold">API Sync Note</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                            {sortedHandles.map(h => (
                              <tr key={h.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                                <td className="py-2.5 pr-3">
                                  <div className="font-semibold text-slate-900 dark:text-white">{h.name}</div>
                                  <div className="text-[10px] text-slate-400">{h.handle || '—'}</div>
                                </td>
                                <td className="py-2.5 px-3">
                                  <span className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-semibold border ${syncBadgeStyle(h.status === 'Connected' ? h.syncStatus : 'disconnected')}`}>
                                    {h.status === 'Connected' ? metricsSyncLabel(h.syncStatus) : h.status}
                                  </span>
                                </td>
                                <td className="py-2.5 px-3 text-right font-mono font-semibold text-slate-800 dark:text-slate-200">
                                  {formatCompact(h.followers)}
                                </td>
                                <td className={`py-2.5 px-3 text-right font-mono font-semibold ${
                                  h.followerGain > 0 ? 'text-emerald-600' : h.followerGain < 0 ? 'text-rose-600' : 'text-slate-400'
                                }`}>
                                  {formatGain(h.followerGain)}
                                </td>
                                <td className="py-2.5 px-3 text-right font-mono text-slate-700 dark:text-slate-300">
                                  {formatCompact(h.views)}
                                </td>
                                <td className="py-2.5 px-3 text-right font-mono text-slate-700 dark:text-slate-300">
                                  {formatCompact(h.reach)}
                                </td>
                                <td className="py-2.5 px-3 text-right font-mono text-slate-700 dark:text-slate-300">
                                  {h.publishedCount}
                                  {h.scheduledCount > 0 && (
                                    <span className="text-[10px] text-amber-500 ml-1">+{h.scheduledCount} sched</span>
                                  )}
                                </td>
                                <td className="py-2.5 pl-3 text-[11px] text-slate-500 dark:text-slate-400 max-w-xs truncate" title={h.syncNote}>
                                  {h.syncNote}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      
      <div className="p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100 dark:border-slate-800">
          <div>
            <h2 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <Layers className="w-4 h-4 text-indigo-600" />
              <span>Content Decision Center</span>
            </h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
              Compare top performers, spot underperforming posts, and see which Category × Platform combination works best.
            </p>
          </div>
          <div className="inline-flex rounded-xl p-1 bg-slate-100 dark:bg-slate-800 print:hidden">
            <button
              type="button"
              onClick={() => setDecisionTab('best')}
              className={`px-3 py-1 rounded-lg text-xs font-semibold cursor-pointer ${
                decisionTab === 'best' ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-2xs' : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              Best Performing
            </button>
            <button
              type="button"
              onClick={() => setDecisionTab('worst')}
              className={`px-3 py-1 rounded-lg text-xs font-semibold cursor-pointer ${
                decisionTab === 'worst' ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-2xs' : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              Needs Attention
            </button>
            <button
              type="button"
              onClick={() => setDecisionTab('matrix')}
              className={`px-3 py-1 rounded-lg text-xs font-semibold cursor-pointer ${
                decisionTab === 'matrix' ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-2xs' : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              Where to Publish What
            </button>
          </div>
        </div>

        {decisionTab === 'matrix' ? (
          (data?.bestCategoryPlatforms || []).length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-400">
              Publish content across categories and sync metrics to unlock Category × Platform recommendations.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
              {(data?.bestCategoryPlatforms || []).map((pair, idx) => (
                <div
                  key={`${pair.category}-${pair.platform}`}
                  className="p-3.5 rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <PlatformIcon platform={pair.platform} className="w-5 h-5 rounded shrink-0" />
                      <span className="font-bold text-slate-900 dark:text-white truncate">{pair.category}</span>
                    </div>
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                      #{idx + 1} Fit
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-slate-500">
                    <span>{pair.platform} · {pair.publishedCount} posts</span>
                    <span className="font-mono font-bold text-slate-900 dark:text-white">
                      {formatCompact(pair.avgViewsPerPost)} avg views/post
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )
        ) : ((decisionTab === 'best' ? data?.topContent : data?.bottomContent) || []).length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-400">
            {decisionTab === 'worst'
              ? 'Publish multiple posts to compare underperforming content.'
              : <>No published posts match the current filter yet. Publish content and click <strong>Sync Live Metrics</strong> to see post performance.</>}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            {((decisionTab === 'best' ? data?.topContent : data?.bottomContent) || []).map((item, idx) => (
              <div
                key={`${decisionTab}-${item.jobId}`}
                className="p-3.5 rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30 space-y-2"
              >
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <span className={`w-5 h-5 rounded-full font-bold text-[10px] flex items-center justify-center shrink-0 ${
                      decisionTab === 'worst'
                        ? 'bg-amber-50 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400'
                        : 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400'
                    }`}>
                      {idx + 1}
                    </span>
                    <PlatformIcon platform={item.platform} className="w-6 h-6 rounded shrink-0" />
                    <div className="min-w-0">
                      <div className="font-semibold text-slate-900 dark:text-white truncate">
                        {item.title}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-400 mt-0.5">
                        <span className="px-1.5 py-0.2 rounded bg-slate-200/70 dark:bg-slate-700 text-slate-700 dark:text-slate-300 font-medium">
                          {item.category}
                        </span>
                        <span>·</span>
                        <span className="truncate">{item.assetName}</span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-3 shrink-0">
                    <div className="text-right">
                      <div className="font-mono font-bold text-slate-900 dark:text-white">
                        {formatCompact(item.views)} <span className="text-[10px] font-normal text-slate-400">views</span>
                      </div>
                      <div className="flex items-center justify-end gap-2 text-[10px] text-slate-400">
                        <span className="inline-flex items-center gap-0.5">
                          <Heart className="w-3 h-3 text-rose-400" /> {formatCompact(item.likes)}
                        </span>
                        <span className="inline-flex items-center gap-0.5">
                          <MessageSquare className="w-3 h-3 text-blue-400" /> {formatCompact(item.comments)}
                        </span>
                        {item.shares > 0 && (
                          <span className="inline-flex items-center gap-0.5">
                            <Share2 className="w-3 h-3 text-emerald-400" /> {formatCompact(item.shares)}
                          </span>
                        )}
                      </div>
                    </div>
                    {safeExternalUrl(item.remotePostUrl) && (
                      <a
                        href={safeExternalUrl(item.remotePostUrl)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-white dark:hover:bg-slate-800 text-slate-500 hover:text-indigo-600 transition-colors print:hidden"
                        title="Open published post"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    )}
                  </div>
                </div>

                {((item.watchMinutes || 0) > 0 || (item.avgViewDurationSec || 0) > 0 || (item.retentionCurve?.length || 0) > 0) && (
                  <div className="pt-2 border-t border-slate-200/60 dark:border-slate-700/60 flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-500">
                    <div className="flex items-center gap-3">
                      {(item.watchMinutes || 0) > 0 && (
                        <span>Watch Time: <strong className="text-slate-700 dark:text-slate-200">{formatCompact(item.watchMinutes || 0)}m</strong></span>
                      )}
                      {(item.avgViewDurationSec || 0) > 0 && (
                        <span>Avg Stay: <strong className="text-slate-700 dark:text-slate-200">{Math.floor((item.avgViewDurationSec || 0) / 60)}m {(item.avgViewDurationSec || 0) % 60}s</strong></span>
                      )}
                    </div>
                    {(item.retentionCurve?.length || 0) > 0 && (
                      <div className="flex items-center gap-1.5" title="Audience retention from start (0%) to end (100%)">
                        <span className="text-slate-400">Retention:</span>
                        <div className="flex items-end gap-0.5 h-4">
                          {item.retentionCurve!.map((pt, rIdx) => (
                            <div
                              key={rIdx}
                              className="w-1.5 rounded-t bg-indigo-500/80"
                              style={{ height: `${Math.max(15, Math.min(100, Math.round(pt.watchRatio * 100)))}%` }}
                              title={`${pt.pct}% of video: ${Math.round(pt.watchRatio * 100)}% viewers`}
                            />
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
    </>
  );
};
