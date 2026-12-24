import React from 'react';
import {
  AnalyticsSummaryResponse,
  CategoryAnalytics,
  PlatformAnalytics,
} from '../../types';
import { formatCompact, PLATFORM_COLORS } from './AnalyticsCharts';
import { metricsSyncLabel } from '../../lib/analyticsStatus';

interface AnalyticsPrintReportProps {
  data: AnalyticsSummaryResponse;
  workspaceName: string;
  timezone: string;
  preparedBy: string;
  preparedRole: string;
  sortedPlatforms: PlatformAnalytics[];
  sortedCategories: CategoryAnalytics[];
  windowLabel: string;
  filterSummary: string;
}

function formatGain(n: number): string {
  if (!n) return '0';
  return `${n > 0 ? '+' : ''}${formatCompact(n)}`;
}

export const AnalyticsPrintReport: React.FC<AnalyticsPrintReportProps> = ({
  data,
  workspaceName,
  timezone,
  preparedBy,
  preparedRole,
  sortedPlatforms,
  sortedCategories,
  windowLabel,
  filterSummary,
}) => {
  const { summary, trend, topContent, bottomContent, bestCategoryPlatforms } = data;
  const generatedAt = new Date().toLocaleString('en-US', {
    timeZone: timezone || 'Asia/Dhaka',
    dateStyle: 'medium',
    timeStyle: 'short',
  });


  const trendW = 680;
  const trendH = 170;
  const padL = 40;
  const padR = 16;
  const padT = 16;
  const padB = 26;
  const plotW = trendW - padL - padR;
  const plotH = trendH - padT - padB;
  const hasViewsTrend = trend.some(pt => pt.views > 0 || pt.reach > 0);
  const maxTrendVal = Math.max(
    1,
    ...trend.map(pt => (hasViewsTrend ? Math.max(pt.views, pt.reach) : pt.publishedCount + pt.scheduledCount))
  );
  const stepX = trend.length > 1 ? plotW / (trend.length - 1) : plotW / 2;
  const barW = Math.max(3, Math.min(18, plotW / Math.max(1, trend.length) * 0.55));
  const trendPoints = trend.map((pt, idx) => {
    const val = hasViewsTrend ? pt.views : pt.publishedCount;
    const x = padL + (trend.length > 1 ? idx * stepX : plotW / 2);
    const y = padT + plotH - (val / maxTrendVal) * plotH;
    return { x, y, val, pt };
  });
  const lineD = trendPoints
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(' ');


  const donutMode: 'views' | 'published' | 'followers' =
    summary.totalViews > 0 ? 'views' : summary.publishedJobs > 0 ? 'published' : 'followers';
  const donutTotal = sortedPlatforms.reduce((acc, p) => {
    if (donutMode === 'views') return acc + p.views;
    if (donutMode === 'published') return acc + p.publishedCount;
    return acc + p.followers;
  }, 0);
  const donutRadius = 46;
  const donutCircumference = 2 * Math.PI * donutRadius;
  let donutOffset = 0;
  const donutSlices = sortedPlatforms.map(p => {
    const val = donutMode === 'views' ? p.views : donutMode === 'published' ? p.publishedCount : p.followers;
    const frac = donutTotal > 0 ? val / donutTotal : 0;
    const dash = frac * donutCircumference;
    const slice = {
      platform: p.platform,
      value: val,
      pct: donutTotal > 0 ? Math.round(frac * 100) : 0,
      color: PLATFORM_COLORS[p.platform]?.hex || '#64748b',
      dash,
      offset: donutOffset,
    };
    donutOffset += dash;
    return slice;
  });


  const compareMode: 'views' | 'followers' | 'publishedCount' =
    summary.totalViews > 0 ? 'views' : summary.totalFollowers > 0 ? 'followers' : 'publishedCount';
  const maxPlatformBar = Math.max(
    1,
    ...sortedPlatforms.map(p =>
      compareMode === 'views' ? p.views : compareMode === 'followers' ? p.followers : p.publishedCount
    )
  );


  const topPlatform = [...sortedPlatforms].sort(
    (a, b) => (b.views + b.engagements + b.publishedCount * 100) - (a.views + a.engagements + a.publishedCount * 100)
  )[0];
  const topCategory = [...sortedCategories].sort(
    (a, b) => (b.views + b.engagements + b.publishedCount * 100) - (a.views + a.engagements + a.publishedCount * 100)
  )[0];
  const needsSyncCount = sortedPlatforms.reduce(
    (acc, p) => acc + p.handles.filter(h => h.syncStatus === 'never').length,
    0
  );

  return (
    <div className="hidden print:block bg-white text-slate-900 text-[11px] leading-snug space-y-4">
      
      <div className="rounded-xl border border-slate-200 bg-slate-50 px-5 py-4 flex items-start justify-between gap-4 print-avoid-break">
        <div>
          <div className="flex items-center gap-2">
            <span className="inline-block px-2 py-0.5 rounded bg-indigo-600 text-white text-[10px] font-bold tracking-wide uppercase">
              {(workspaceName || 'MPVUT').trim()} Executive Report
            </span>
          </div>
          <h1 className="text-lg font-bold text-slate-900 mt-1">
            Performance &amp; Decision Analytics Infographic
          </h1>
          <p className="text-[10px] text-slate-600 mt-0.5">
            Window: <strong>{windowLabel}</strong> · Filters: <strong>{filterSummary}</strong>
          </p>
        </div>
        <div className="text-right text-[10px] text-slate-600 shrink-0">
          <div>
            Generated: <strong>{generatedAt}</strong> ({timezone})
          </div>
          <div>
            Prepared by: <strong>{preparedBy || 'Workspace Member'}</strong> ({preparedRole || 'Member'})
          </div>
          <div>
            Last Live Sync:{' '}
            <strong>
              {summary.lastSyncedAt ? new Date(summary.lastSyncedAt).toLocaleString() : 'Not synced yet'}
            </strong>
          </div>
        </div>
      </div>

      
      <div className="grid grid-cols-6 gap-2.5 print-avoid-break">
        <div className="rounded-lg border border-slate-200 bg-white p-3">
          <div className="text-[9px] font-bold uppercase tracking-wider text-slate-500">Audience</div>
          <div className="text-base font-extrabold text-slate-900 mt-1">{formatCompact(summary.totalFollowers)}</div>
          <div className="text-[9px] font-semibold text-indigo-600 mt-0.5">
            Gain: {formatGain(summary.followerGain)}
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-3">
          <div className="text-[9px] font-bold uppercase tracking-wider text-slate-500">Total Views</div>
          <div className="text-base font-extrabold text-slate-900 mt-1">{formatCompact(summary.totalViews)}</div>
          <div className="text-[9px] font-semibold text-emerald-600 mt-0.5">
            Gain: {formatGain(summary.viewsGain)}
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-3">
          <div className="text-[9px] font-bold uppercase tracking-wider text-slate-500">Total Reach</div>
          <div className="text-base font-extrabold text-slate-900 mt-1">{formatCompact(summary.totalReach)}</div>
          <div className="text-[9px] text-slate-500 mt-0.5">Unique impressions</div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-3">
          <div className="text-[9px] font-bold uppercase tracking-wider text-slate-500">Engagements</div>
          <div className="text-base font-extrabold text-slate-900 mt-1">{formatCompact(summary.totalEngagements)}</div>
          <div className="text-[9px] text-slate-500 mt-0.5">
            Shares: {formatCompact(summary.totalShares || 0)}
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-3">
          <div className="text-[9px] font-bold uppercase tracking-wider text-slate-500">Delivery Rate</div>
          <div className="text-base font-extrabold text-slate-900 mt-1">{summary.successRate}%</div>
          <div className="text-[9px] text-slate-500 mt-0.5">
            {summary.publishedJobs} pub / {summary.failedJobs} fail
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-3">
          <div className="text-[9px] font-bold uppercase tracking-wider text-slate-500">Channels</div>
          <div className="text-base font-extrabold text-slate-900 mt-1">
            {summary.connectedAssets}/{summary.totalAssets}
          </div>
          <div className="text-[9px] text-slate-500 mt-0.5">{summary.totalContents} content items</div>
        </div>
      </div>

      
      <div className="grid grid-cols-12 gap-3 print-avoid-break">
        
        <div className="col-span-7 rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="flex items-center justify-between mb-2">
            <div>
              <h2 className="text-xs font-bold text-slate-900">
                {hasViewsTrend ? 'Daily Views & Publishing Trend' : 'Daily Publishing Activity Trend'}
              </h2>
              <p className="text-[9px] text-slate-500">
                {trend.length} day(s) in selected window · {windowLabel}
              </p>
            </div>
            <span className="text-[9px] font-semibold px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200">
              Peak: {formatCompact(maxTrendVal)}
            </span>
          </div>
          {trend.length === 0 ? (
            <div className="h-36 flex items-center justify-center text-[10px] text-slate-400">
              No daily trend points in selected window.
            </div>
          ) : (
            <svg viewBox={`0 0 ${trendW} ${trendH}`} className="w-full h-36">
              {[0, 0.5, 1].map((frac, i) => {
                const y = padT + plotH - frac * plotH;
                return (
                  <g key={i}>
                    <line x1={padL} x2={trendW - padR} y1={y} y2={y} stroke="#e2e8f0" strokeWidth={1} />
                    <text x={padL - 5} y={y + 3} textAnchor="end" fontSize={9} fill="#64748b">
                      {formatCompact(Math.round(maxTrendVal * frac))}
                    </text>
                  </g>
                );
              })}
              {trendPoints.map(({ x, pt }, idx) => {
                const pubH = (pt.publishedCount / Math.max(1, maxTrendVal)) * plotH;
                const yPub = padT + plotH - (hasViewsTrend ? Math.min(plotH, pubH) : pubH);
                return (
                  <rect
                    key={pt.date || idx}
                    x={x - barW / 2}
                    y={yPub}
                    width={barW}
                    height={Math.max(1, padT + plotH - yPub)}
                    rx={2}
                    fill="#c7d2fe"
                  />
                );
              })}
              {lineD && (
                <path d={lineD} fill="none" stroke="#4f46e5" strokeWidth={2.2} strokeLinejoin="round" />
              )}
              {trendPoints.map(({ x, y, pt }, idx) => (
                <circle key={pt.date || idx} cx={x} cy={y} r={2.5} fill="#4f46e5" stroke="#ffffff" strokeWidth={1} />
              ))}
              {trendPoints
                .filter((_, idx) => idx === 0 || idx === trendPoints.length - 1 || idx === Math.floor(trendPoints.length / 2))
                .map(({ x, pt }) => (
                  <text key={pt.date} x={x} y={trendH - 6} textAnchor="middle" fontSize={9} fill="#475569">
                    {pt.label}
                  </text>
                ))}
            </svg>
          )}
        </div>

        
        <div className="col-span-5 rounded-xl border border-slate-200 bg-white p-3.5 space-y-2.5">
          <div>
            <h2 className="text-xs font-bold text-slate-900">Platform Share &amp; Comparison</h2>
            <p className="text-[9px] text-slate-500">
              Share by {donutMode === 'views' ? 'Views' : donutMode === 'published' ? 'Published Posts' : 'Followers'}
            </p>
          </div>
          <div className="flex items-center gap-3">
            <svg width="110" height="110" viewBox="0 0 120 120" className="shrink-0">
              <circle cx="60" cy="60" r={donutRadius} fill="none" stroke="#f1f5f9" strokeWidth="14" />
              {donutSlices.map(s =>
                s.dash > 0 ? (
                  <circle
                    key={s.platform}
                    cx="60"
                    cy="60"
                    r={donutRadius}
                    fill="none"
                    stroke={s.color}
                    strokeWidth="14"
                    strokeDasharray={`${s.dash} ${donutCircumference - s.dash}`}
                    strokeDashoffset={-s.offset}
                    transform="rotate(-90 60 60)"
                  />
                ) : null
              )}
              <text x="60" y="57" textAnchor="middle" fontSize="13" fontWeight="800" fill="#0f172a">
                {formatCompact(donutTotal)}
              </text>
              <text x="60" y="70" textAnchor="middle" fontSize="8" fontWeight="600" fill="#64748b">
                {donutMode.toUpperCase()}
              </text>
            </svg>
            <div className="flex-1 space-y-1.5">
              {sortedPlatforms.map(p => {
                const barVal =
                  compareMode === 'views' ? p.views : compareMode === 'followers' ? p.followers : p.publishedCount;
                const widthPct = Math.max(4, Math.round((barVal / maxPlatformBar) * 100));
                const color = PLATFORM_COLORS[p.platform]?.hex || '#64748b';
                const slice = donutSlices.find(s => s.platform === p.platform);
                return (
                  <div key={p.platform} className="space-y-0.5">
                    <div className="flex items-center justify-between text-[9px] font-semibold">
                      <span className="flex items-center gap-1 text-slate-800">
                        <span className="w-2 h-2 rounded-full inline-block" style={{ backgroundColor: color }} />
                        {p.platform}
                      </span>
                      <span className="text-slate-600">
                        {formatCompact(barVal)} ({slice?.pct ?? 0}%)
                      </span>
                    </div>
                    <div className="w-full h-1.5 rounded-full bg-slate-100 overflow-hidden">
                      <div className="h-full rounded-full" style={{ width: `${widthPct}%`, backgroundColor: color }} />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      
      <div className="grid grid-cols-3 gap-2.5 print-avoid-break">
        <div className="rounded-lg border border-indigo-200 bg-indigo-50/60 p-2.5">
          <div className="text-[9px] font-bold uppercase text-indigo-700">Leading Platform</div>
          <div className="text-xs font-bold text-slate-900 mt-0.5">
            {topPlatform ? `${topPlatform.platform} (${topPlatform.publishedCount} pub · ${formatCompact(topPlatform.views)} views)` : 'No platform data'}
          </div>
        </div>
        <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-2.5">
          <div className="text-[9px] font-bold uppercase text-emerald-700">Top Content Category</div>
          <div className="text-xs font-bold text-slate-900 mt-0.5">
            {topCategory ? `${topCategory.category} (${topCategory.publishedCount} pub · ${formatCompact(topCategory.engagements)} eng)` : 'No category data'}
          </div>
        </div>
        <div className="rounded-lg border border-amber-200 bg-amber-50/60 p-2.5">
          <div className="text-[9px] font-bold uppercase text-amber-700">Operational Health</div>
          <div className="text-xs font-bold text-slate-900 mt-0.5">
            {summary.failedJobs > 0
              ? `${summary.failedJobs} failed job(s) need retry`
              : needsSyncCount > 0
                ? `${needsSyncCount} handle(s) awaiting live metric sync`
                : 'All channels healthy & synced'}
          </div>
        </div>
      </div>

      
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden print-avoid-break">
        <div className="px-3.5 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
          <h2 className="text-xs font-bold text-slate-900">Platform &amp; Channel Performance Breakdown</h2>
          <span className="text-[9px] text-slate-500">{sortedPlatforms.length} platforms</span>
        </div>
        <table className="w-full text-left border-collapse text-[10px]">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50/60 text-slate-600 uppercase text-[9px]">
              <th className="py-1.5 px-3">Platform / Handle</th>
              <th className="py-1.5 px-2">Sync</th>
              <th className="py-1.5 px-2 text-right">Followers</th>
              <th className="py-1.5 px-2 text-right">Gain</th>
              <th className="py-1.5 px-2 text-right">Views</th>
              <th className="py-1.5 px-2 text-right">Reach</th>
              <th className="py-1.5 px-2 text-right">Engagements</th>
              <th className="py-1.5 px-2 text-right">Pub / Sched / Fail</th>
            </tr>
          </thead>
          <tbody>
            {sortedPlatforms.map(p => (
              <React.Fragment key={p.platform}>
                <tr className="border-b border-slate-200 bg-slate-50/40 font-bold text-slate-900">
                  <td className="py-1.5 px-3">{p.platform} ({p.handleCount} handles)</td>
                  <td className="py-1.5 px-2 font-medium text-slate-600">{metricsSyncLabel(p.syncStatus)}</td>
                  <td className="py-1.5 px-2 text-right">{formatCompact(p.followers)}</td>
                  <td className="py-1.5 px-2 text-right">{formatGain(p.followerGain)}</td>
                  <td className="py-1.5 px-2 text-right">{formatCompact(p.views)}</td>
                  <td className="py-1.5 px-2 text-right">{formatCompact(p.reach)}</td>
                  <td className="py-1.5 px-2 text-right">{formatCompact(p.engagements)}</td>
                  <td className="py-1.5 px-2 text-right">
                    {p.publishedCount} / {p.scheduledCount} / {p.failedCount}
                  </td>
                </tr>
                {p.handles.map(h => (
                  <tr key={h.id} className="border-b border-slate-100 text-slate-700">
                    <td className="py-1 px-3 pl-6">
                      {h.name} {h.handle ? `(${h.handle})` : ''}
                    </td>
                    <td className="py-1 px-2 text-slate-500">{h.status} · {metricsSyncLabel(h.syncStatus)}</td>
                    <td className="py-1 px-2 text-right">{formatCompact(h.followers)}</td>
                    <td className="py-1 px-2 text-right">{formatGain(h.followerGain)}</td>
                    <td className="py-1 px-2 text-right">{formatCompact(h.views)}</td>
                    <td className="py-1 px-2 text-right">{formatCompact(h.reach)}</td>
                    <td className="py-1 px-2 text-right">{formatCompact(h.engagements)}</td>
                    <td className="py-1 px-2 text-right">
                      {h.publishedCount} / {h.scheduledCount} / {h.failedCount}
                    </td>
                  </tr>
                ))}
              </React.Fragment>
            ))}
          </tbody>
        </table>
      </div>

      
      <div className="grid grid-cols-12 gap-3 print-avoid-break">
        <div className="col-span-5 rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="px-3 py-2 bg-slate-50 border-b border-slate-200">
            <h2 className="text-xs font-bold text-slate-900">Category × Platform Summary</h2>
          </div>
          <table className="w-full text-left border-collapse text-[10px]">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500 uppercase text-[9px]">
                <th className="py-1.5 px-2.5">Category</th>
                <th className="py-1.5 px-2 text-right">Items</th>
                <th className="py-1.5 px-2 text-right">Pub</th>
                <th className="py-1.5 px-2 text-right">Views</th>
              </tr>
            </thead>
            <tbody>
              {sortedCategories.map(c => (
                <tr key={c.category} className="border-b border-slate-100">
                  <td className="py-1.5 px-2.5 font-semibold text-slate-800">{c.category}</td>
                  <td className="py-1.5 px-2 text-right">{c.contentCount}</td>
                  <td className="py-1.5 px-2 text-right">{c.publishedCount}</td>
                  <td className="py-1.5 px-2 text-right">{formatCompact(c.views)}</td>
                </tr>
              ))}
              {bestCategoryPlatforms && bestCategoryPlatforms.length > 0 && (
                <tr className="bg-slate-50/70">
                  <td colSpan={4} className="py-1.5 px-2.5 text-[9px] text-slate-600">
                    Top pairs:{' '}
                    {bestCategoryPlatforms
                      .slice(0, 3)
                      .map(pair => `${pair.category} → ${pair.platform} (${pair.publishedCount} pub)`)
                      .join(' · ')}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="col-span-7 rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="px-3 py-2 bg-slate-50 border-b border-slate-200">
            <h2 className="text-xs font-bold text-slate-900">
              Top Content ({topContent.length}) {bottomContent && bottomContent.length > 0 ? `· Attention (${bottomContent.length})` : ''}
            </h2>
          </div>
          {topContent.length === 0 ? (
            <div className="p-3 text-[10px] text-slate-500">No published content records in this window.</div>
          ) : (
            <table className="w-full text-left border-collapse text-[10px]">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500 uppercase text-[9px]">
                  <th className="py-1.5 px-2.5">Title</th>
                  <th className="py-1.5 px-2">Platform / Handle</th>
                  <th className="py-1.5 px-2 text-right">Views</th>
                  <th className="py-1.5 px-2 text-right">Eng</th>
                </tr>
              </thead>
              <tbody>
                {topContent.slice(0, 8).map(item => (
                  <tr key={item.jobId} className="border-b border-slate-100">
                    <td className="py-1.5 px-2.5 font-semibold text-slate-800 max-w-[190px] truncate">{item.title}</td>
                    <td className="py-1.5 px-2 text-slate-600">{item.platform} · {item.assetName}</td>
                    <td className="py-1.5 px-2 text-right">{formatCompact(item.views)}</td>
                    <td className="py-1.5 px-2 text-right">{formatCompact(item.likes + item.comments + item.shares)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
};
