import React, { useMemo, useState } from 'react';
import { PlatformType } from '../../types';

export const PLATFORM_COLORS: Record<PlatformType, { hex: string; bg: string; text: string }> = {
  YouTube: { hex: '#ef4444', bg: 'bg-red-500', text: 'text-red-600 dark:text-red-400' },
  Facebook: { hex: '#3b82f6', bg: 'bg-blue-500', text: 'text-blue-600 dark:text-blue-400' },
  Instagram: { hex: '#ec4899', bg: 'bg-pink-500', text: 'text-pink-600 dark:text-pink-400' },
  TikTok: { hex: '#06b6d4', bg: 'bg-cyan-500', text: 'text-cyan-600 dark:text-cyan-400' }
};

export function formatCompact(n: number): string {
  if (!Number.isFinite(n)) return '0';
  const abs = Math.abs(n);
  if (abs >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1).replace(/\.0$/, '')}B`;
  if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (abs >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return n.toLocaleString();
}


interface TrendPointItem {
  date: string;
  label: string;
  value: number;
  secondaryValue?: number;
  tooltipLines: string[];
}

interface AreaTrendChartProps {
  points: TrendPointItem[];
  colorHex?: string;
  mode: 'area' | 'bar';
  primaryLabel: string;
  secondaryLabel?: string;
}

export const AreaTrendChart: React.FC<AreaTrendChartProps> = ({
  points,
  colorHex = '#4f46e5',
  mode,
  primaryLabel,
  secondaryLabel
}) => {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const maxVal = useMemo(() => {
    const vals = points.map(p => Math.max(p.value, p.secondaryValue || 0));
    return Math.max(1, ...vals);
  }, [points]);

  const width = 760;
  const height = 190;
  const padLeft = 42;
  const padRight = 14;
  const padTop = 14;
  const padBottom = 24;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const coords = useMemo(() => {
    if (points.length === 0) return [];
    const step = points.length > 1 ? plotW / (points.length - 1) : plotW / 2;
    return points.map((pt, i) => {
      const x = padLeft + (points.length > 1 ? i * step : plotW / 2);
      const y = padTop + plotH - (pt.value / maxVal) * plotH;
      return { x, y, pt };
    });
  }, [points, maxVal, plotW, plotH]);

  const linePath = useMemo(() => {
    if (coords.length === 0) return '';
    return coords.map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' ');
  }, [coords]);

  const areaPath = useMemo(() => {
    if (coords.length === 0) return '';
    const baseY = (padTop + plotH).toFixed(1);
    return `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${baseY} L ${coords[0].x.toFixed(1)} ${baseY} Z`;
  }, [coords, linePath, plotH]);

  const yTicks = [0, 0.25, 0.5, 0.75, 1];

  if (points.length === 0) {
    return (
      <div className="h-48 flex items-center justify-center text-xs text-slate-400">
        No timeline data in the selected range.
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div className="min-h-[28px] flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-3 text-[11px] text-slate-500 dark:text-slate-400">
          <span className="inline-flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200">
            <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: colorHex }} />
            {primaryLabel}
          </span>
          {secondaryLabel && mode === 'bar' && (
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-amber-400" />
              {secondaryLabel}
            </span>
          )}
        </div>
        {hoveredIdx !== null && points[hoveredIdx] && (
          <div className="inline-flex flex-wrap items-center gap-3 px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-[11px] font-medium text-slate-700 dark:text-slate-200">
            <span className="font-bold">{points[hoveredIdx].label}</span>
            {points[hoveredIdx].tooltipLines.map((line, i) => (
              <span key={i}>{line}</span>
            ))}
          </div>
        )}
      </div>

      <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-48 overflow-visible select-none">
        <defs>
          <linearGradient id="smpmtAreaGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={colorHex} stopOpacity="0.28" />
            <stop offset="100%" stopColor={colorHex} stopOpacity="0.02" />
          </linearGradient>
        </defs>

        
        {yTicks.map(t => {
          const y = padTop + plotH - t * plotH;
          const val = Math.round(t * maxVal);
          return (
            <g key={t}>
              <line
                x1={padLeft}
                y1={y}
                x2={width - padRight}
                y2={y}
                stroke="currentColor"
                className="text-slate-200/80 dark:text-slate-800"
                strokeDasharray={t === 0 ? undefined : '3 3'}
              />
              <text
                x={padLeft - 6}
                y={y + 3}
                textAnchor="end"
                className="fill-slate-400 text-[10px] font-mono"
              >
                {formatCompact(val)}
              </text>
            </g>
          );
        })}

        {mode === 'area' ? (
          <>
            <path d={areaPath} fill="url(#smpmtAreaGrad)" />
            <path
              d={linePath}
              fill="none"
              stroke={colorHex}
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            {coords.map((c, idx) => (
              <g key={c.pt.date}>
                {hoveredIdx === idx && (
                  <line
                    x1={c.x}
                    y1={padTop}
                    x2={c.x}
                    y2={padTop + plotH}
                    stroke={colorHex}
                    strokeOpacity="0.35"
                    strokeDasharray="3 3"
                  />
                )}
                <circle
                  cx={c.x}
                  cy={c.y}
                  r={hoveredIdx === idx ? 5 : c.pt.value > 0 ? 3 : 1.5}
                  fill={hoveredIdx === idx ? '#ffffff' : colorHex}
                  stroke={colorHex}
                  strokeWidth={hoveredIdx === idx ? 2.5 : 0}
                  className="cursor-pointer transition-all"
                  onMouseEnter={() => setHoveredIdx(idx)}
                  onMouseLeave={() => setHoveredIdx(null)}
                />
              </g>
            ))}
          </>
        ) : (
          coords.map((c, idx) => {
            const barW = Math.max(4, Math.min(18, plotW / Math.max(points.length, 1) - 3));
            const h1 = (c.pt.value / maxVal) * plotH;
            const h2 = ((c.pt.secondaryValue || 0) / maxVal) * plotH;
            const x = c.x - barW / 2;
            return (
              <g
                key={c.pt.date}
                className="cursor-pointer"
                onMouseEnter={() => setHoveredIdx(idx)}
                onMouseLeave={() => setHoveredIdx(null)}
              >
                {h2 > 0 && (
                  <rect
                    x={x}
                    y={padTop + plotH - h1 - h2}
                    width={barW}
                    height={Math.max(2, h2)}
                    rx="2"
                    fill="#fbbf24"
                    opacity={hoveredIdx === idx ? 1 : 0.85}
                  />
                )}
                <rect
                  x={x}
                  y={padTop + plotH - h1}
                  width={barW}
                  height={c.pt.value > 0 ? Math.max(3, h1) : 2}
                  rx="2"
                  fill={colorHex}
                  opacity={c.pt.value > 0 ? (hoveredIdx === idx ? 1 : 0.88) : 0.16}
                />
              </g>
            );
          })
        )}

        
        {[0, Math.floor(points.length / 2), points.length - 1]
          .filter((v, i, arr) => v >= 0 && v < points.length && arr.indexOf(v) === i)
          .map(idx => (
            <text
              key={idx}
              x={coords[idx]?.x || padLeft}
              y={height - 4}
              textAnchor={idx === 0 ? 'start' : idx === points.length - 1 ? 'end' : 'middle'}
              className="fill-slate-400 text-[10px] font-mono"
            >
              {points[idx].label}
            </text>
          ))}
      </svg>
    </div>
  );
};


interface DonutSlice {
  label: string;
  value: number;
  color: string;
  pct: number;
}

interface DonutShareChartProps {
  slices: DonutSlice[];
  centerLabel: string;
  centerValue: string;
}

export const DonutShareChart: React.FC<DonutShareChartProps> = ({
  slices,
  centerLabel,
  centerValue
}) => {
  const [activeIdx, setActiveIdx] = useState<number | null>(null);
  const total = useMemo(() => slices.reduce((s, item) => s + Math.max(0, item.value), 0), [slices]);

  const radius = 56;
  const strokeWidth = 18;
  const circumference = 2 * Math.PI * radius;

  let cumulativePct = 0;

  return (
    <div className="flex flex-col sm:flex-row items-center gap-6">
      <div className="relative w-40 h-40 shrink-0 flex items-center justify-center">
        <svg viewBox="0 0 150 150" className="w-full h-full -rotate-90">
          <circle
            cx="75"
            cy="75"
            r={radius}
            fill="none"
            stroke="currentColor"
            strokeWidth={strokeWidth}
            className="text-slate-100 dark:text-slate-800"
          />
          {total > 0 &&
            slices.map((slice, idx) => {
              const frac = slice.value / total;
              const dash = frac * circumference;
              const offset = -cumulativePct * circumference;
              cumulativePct += frac;
              if (slice.value <= 0) return null;
              return (
                <circle
                  key={slice.label}
                  cx="75"
                  cy="75"
                  r={radius}
                  fill="none"
                  stroke={slice.color}
                  strokeWidth={activeIdx === idx ? strokeWidth + 4 : strokeWidth}
                  strokeDasharray={`${dash} ${circumference}`}
                  strokeDashoffset={offset}
                  className="transition-all duration-300 cursor-pointer"
                  onMouseEnter={() => setActiveIdx(idx)}
                  onMouseLeave={() => setActiveIdx(null)}
                />
              );
            })}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none px-4">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            {activeIdx !== null && slices[activeIdx] ? slices[activeIdx].label : centerLabel}
          </span>
          <span className="text-lg font-extrabold text-slate-900 dark:text-white tabular-nums">
            {activeIdx !== null && slices[activeIdx]
              ? `${slices[activeIdx].pct}%`
              : centerValue}
          </span>
        </div>
      </div>

      <div className="flex-1 w-full space-y-2 text-xs">
        {slices.map((slice, idx) => (
          <div
            key={slice.label}
            onMouseEnter={() => setActiveIdx(idx)}
            onMouseLeave={() => setActiveIdx(null)}
            className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg transition-colors cursor-pointer ${
              activeIdx === idx ? 'bg-slate-100 dark:bg-slate-800' : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: slice.color }} />
              <span className="font-semibold text-slate-700 dark:text-slate-200 truncate">{slice.label}</span>
            </div>
            <div className="flex items-center gap-2 font-mono shrink-0">
              <span className="font-bold text-slate-900 dark:text-white">{formatCompact(slice.value)}</span>
              <span className="text-[11px] text-slate-400 w-9 text-right">{slice.pct}%</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};


interface PlatformBarItem {
  platform: PlatformType;
  value: number;
  subLabel: string;
}

interface PlatformComparisonChartProps {
  items: PlatformBarItem[];
  unitLabel: string;
}

export const PlatformComparisonChart: React.FC<PlatformComparisonChartProps> = ({
  items,
  unitLabel
}) => {
  const maxVal = useMemo(() => Math.max(1, ...items.map(i => i.value)), [items]);

  return (
    <div className="space-y-3.5">
      {items.map(item => {
        const pct = Math.round((item.value / maxVal) * 100);
        const color = PLATFORM_COLORS[item.platform]?.hex || '#4f46e5';
        return (
          <div key={item.platform} className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <div className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: color }} />
                <span className="font-bold text-slate-800 dark:text-slate-100">{item.platform}</span>
                <span className="text-[11px] text-slate-400">{item.subLabel}</span>
              </div>
              <span className="font-mono font-bold text-slate-900 dark:text-white">
                {formatCompact(item.value)} <span className="text-[10px] font-normal text-slate-400">{unitLabel}</span>
              </span>
            </div>
            <div className="w-full h-3 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
              <div
                className="h-full rounded-full transition-all duration-500"
                style={{
                  width: `${item.value > 0 ? Math.max(4, pct) : 0}%`,
                  backgroundColor: color
                }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
};


interface CategoryStackedItem {
  category: string;
  contentCount: number;
  views: number;
  reach: number;
  publishedCount: number;
  totalJobs: number;
  platformDistribution: Record<PlatformType, number>;
}

export const CategoryStackedChart: React.FC<{ items: CategoryStackedItem[] }> = ({ items }) => {
  const maxJobs = useMemo(() => Math.max(1, ...items.map(i => i.totalJobs)), [items]);
  const platforms: PlatformType[] = ['YouTube', 'Facebook', 'Instagram', 'TikTok'];

  return (
    <div className="space-y-3.5">
      <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500 dark:text-slate-400">
        {platforms.map(p => (
          <span key={p} className="inline-flex items-center gap-1.5 font-medium">
            <span className="w-2.5 h-2.5 rounded-xs" style={{ backgroundColor: PLATFORM_COLORS[p].hex }} />
            {p}
          </span>
        ))}
      </div>

      {items.map(cat => {
        const barWidthPct = cat.totalJobs > 0 ? Math.max(8, Math.round((cat.totalJobs / maxJobs) * 100)) : 0;
        return (
          <div key={cat.category} className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div>
                <span className="font-bold text-slate-800 dark:text-slate-100">{cat.category}</span>
                <span className="ml-2 text-[11px] text-slate-400">
                  {cat.contentCount} contents · {cat.publishedCount}/{cat.totalJobs} pub
                </span>
              </div>
              <div className="flex items-center gap-2.5 font-mono text-[11px]">
                <span className="text-blue-600 dark:text-blue-400 font-semibold">{formatCompact(cat.views)} views</span>
                <span className="text-purple-600 dark:text-purple-400 font-semibold">{formatCompact(cat.reach)} reach</span>
              </div>
            </div>

            <div className="w-full h-3.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden flex">
              {cat.totalJobs > 0 && (
                <div className="h-full flex overflow-hidden rounded-full" style={{ width: `${barWidthPct}%` }}>
                  {platforms.map(p => {
                    const count = cat.platformDistribution[p] || 0;
                    if (count <= 0) return null;
                    const segPct = (count / cat.totalJobs) * 100;
                    return (
                      <div
                        key={p}
                        title={`${cat.category} · ${p}: ${count} jobs`}
                        style={{
                          width: `${segPct}%`,
                          backgroundColor: PLATFORM_COLORS[p].hex
                        }}
                        className="h-full border-r border-white/40 dark:border-slate-900/40 last:border-r-0 transition-all duration-500"
                      />
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
};
