import React, { useMemo, useState } from 'react';
import { useApp } from '../../context/AppContext';
import { Plus, ArrowLeft, ExternalLink, Filter, RotateCcw } from 'lucide-react';
import { JobStatus, MediaAspect, PlatformType } from '../../types';
import { getZonedDateTimeParts, pad2 } from '../../lib/dateTime';
import { safeExternalUrl } from '../../lib/urlSafety';

type CalendarStatusFilter = 'All' | 'Published' | 'Scheduled' | 'Publishing' | 'Failed';
type CalendarPlatformFilter = 'All' | PlatformType;

interface CalendarEvent {
  id: string;
  title: string;
  platform: PlatformType;
  assetId: string;
  assetLabel: string;
  ratioLabel: string | null;
  status: JobStatus;
  hour: number;
  timeLabel: string;
  publishedUrl?: string;
  lastError?: string;
}

interface DaySummaryPill {
  key: string;
  platform: PlatformType;
  assetLabel: string;
  ratioLabel: string | null;
  status: JobStatus;
  count: number;
}

const ASPECT_RATIO_LABELS: Record<MediaAspect, string> = {
  landscape: '16:9',
  portrait: '9:16',
  square: '1:1',
};

const parseValidDate = (value?: string | null): Date | null => {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
};

const VISIBLE_JOB_STATUSES: ReadonlySet<JobStatus> = new Set([
  'Published',
  'Scheduled',
  'Publishing',
  'Ready',
  'Failed',
]);

const getStatusBadgeClasses = (status: JobStatus): string => {
  switch (status) {
    case 'Published':
      return 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800/60';
    case 'Scheduled':
      return 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/50 dark:text-indigo-300 dark:border-indigo-800/60';
    case 'Publishing':
    case 'Ready':
      return 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800/60';
    case 'Failed':
      return 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800/60';
    default:
      return 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700';
  }
};

const getStatusDotColor = (status: JobStatus): string => {
  switch (status) {
    case 'Published':
      return 'bg-emerald-500';
    case 'Scheduled':
      return 'bg-indigo-500';
    case 'Publishing':
    case 'Ready':
      return 'bg-amber-500';
    case 'Failed':
      return 'bg-rose-500';
    default:
      return 'bg-slate-400';
  }
};

export const PublishingCalendarPage: React.FC = () => {
  const { allJobs, contents, assets, settings, setActivePage, setEditingDraft, setPendingCalendarSchedule } = useApp();
  const todayParts = getZonedDateTimeParts(new Date(), settings.timezone);
  const todayYear = todayParts.year;
  const todayMonth = todayParts.month - 1;
  const todayDay = todayParts.day;

  const [calYear, setCalYear] = useState<number>(todayYear);
  const [calMonth, setCalMonth] = useState<number>(todayMonth);
  const [selectedDay, setSelectedDay] = useState<number>(todayDay);
  const [viewMode, setViewMode] = useState<'month' | 'hourly'>('month');
  const [platformFilter, setPlatformFilter] = useState<CalendarPlatformFilter>('All');
  const [statusFilter, setStatusFilter] = useState<CalendarStatusFilter>('All');

  const monthNames = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ];

  const timeFormatter = useMemo(() => {
    try {
      return new Intl.DateTimeFormat('en-US', {
        timeZone: settings.timezone || 'Asia/Dhaka',
        hour: 'numeric',
        minute: '2-digit',
      });
    } catch {
      return new Intl.DateTimeFormat('en-US', {
        hour: 'numeric',
        minute: '2-digit',
      });
    }
  }, [settings.timezone]);


  const { assetHandleMap, variantRatioMap, contentSingleVideoRatioMap } = useMemo(() => {
    const handleMap = new Map<string, string>();
    assets.forEach(asset => {
      handleMap.set(asset.id, asset.name || asset.handle || '');
    });

    const vMap = new Map<string, string>();
    const cMap = new Map<string, string>();
    contents.forEach(content => {
      const videoVariants = (content.mediaVariants || []).filter(v => v.mediaKind === 'video');
      videoVariants.forEach(variant => {
        if (variant.aspectRatio && ASPECT_RATIO_LABELS[variant.aspectRatio]) {
          vMap.set(variant.id, ASPECT_RATIO_LABELS[variant.aspectRatio]);
        }
      });
      if (videoVariants.length === 1 && videoVariants[0].aspectRatio) {
        cMap.set(content.id, ASPECT_RATIO_LABELS[videoVariants[0].aspectRatio]);
      }
    });

    return {
      assetHandleMap: handleMap,
      variantRatioMap: vMap,
      contentSingleVideoRatioMap: cMap,
    };
  }, [assets, contents]);


  const eventsByDateKey = useMemo(() => {
    const map = new Map<string, CalendarEvent[]>();

    allJobs.forEach(job => {
      if (!VISIBLE_JOB_STATUSES.has(job.status)) return;
      if (platformFilter !== 'All' && job.platform !== platformFilter) return;
      if (statusFilter !== 'All') {
        if (statusFilter === 'Publishing') {
          if (job.status !== 'Publishing' && job.status !== 'Ready') return;
        } else if (job.status !== statusFilter) {
          return;
        }
      }


      const eventDate = parseValidDate(job.scheduledTime) ?? parseValidDate(job.createdAt);
      if (!eventDate) return;

      const parts = getZonedDateTimeParts(eventDate, settings.timezone);
      const dateKey = `${parts.year}-${parts.month - 1}-${parts.day}`;
      const ratioLabel =
        (job.videoAspectRatio ? ASPECT_RATIO_LABELS[job.videoAspectRatio] : undefined) ??
        (job.videoVariantId ? variantRatioMap.get(job.videoVariantId) : undefined) ??
        contentSingleVideoRatioMap.get(job.contentId) ??
        null;
      const assetLabel = job.assetName || assetHandleMap.get(job.assetId) || job.platform;

      const list = map.get(dateKey) ?? [];
      list.push({
        id: job.id,
        title: job.contentTitle,
        platform: job.platform,
        assetId: job.assetId,
        assetLabel,
        ratioLabel,
        status: job.status,
        hour: parts.hour,
        timeLabel: timeFormatter.format(eventDate),
        publishedUrl: job.publishedUrl,
        lastError: job.lastError,
      });
      map.set(dateKey, list);
    });

    return map;
  }, [allJobs, platformFilter, statusFilter, settings.timezone, timeFormatter, assetHandleMap, variantRatioMap, contentSingleVideoRatioMap]);

  const getEventsForDay = (y: number, m: number, d: number): CalendarEvent[] => {
    return eventsByDateKey.get(`${y}-${m}-${d}`) ?? [];
  };

  const getDaySummaryPills = (events: CalendarEvent[]): DaySummaryPill[] => {
    const grouped = new Map<string, DaySummaryPill>();
    events.forEach(evt => {
      const statusGroup: JobStatus = evt.status === 'Ready' ? 'Publishing' : evt.status;
      const key = `${evt.assetId || evt.assetLabel}::${evt.ratioLabel || ''}::${statusGroup}`;
      const existing = grouped.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        grouped.set(key, {
          key,
          platform: evt.platform,
          assetLabel: evt.assetLabel,
          ratioLabel: evt.ratioLabel,
          status: statusGroup,
          count: 1,
        });
      }
    });
    return Array.from(grouped.values());
  };

  const getPlatformIcon = (plt: PlatformType) => {
    switch (plt) {
      case 'Facebook':
        return <span className="text-blue-600 font-bold text-[10px]">f</span>;
      case 'YouTube':
        return <span className="text-rose-600 font-bold text-[10px]">▶</span>;
      case 'TikTok':
        return <span className="text-slate-800 dark:text-slate-200 font-bold text-[9px]">tt</span>;
      case 'Instagram':
        return <span className="text-pink-600 font-bold text-[9px]">ig</span>;
      default:
        return null;
    }
  };


  const firstDayOfWeek = new Date(calYear, calMonth, 1).getDay();
  const daysInMonth = new Date(calYear, calMonth + 1, 0).getDate();
  const daysInPrevMonth = new Date(calYear, calMonth, 0).getDate();
  const firstYearOption = Math.min(todayYear - 10, calYear - 2);
  const lastYearOption = Math.max(todayYear + 10, calYear + 2);
  const yearOptions = Array.from(
    { length: lastYearOption - firstYearOption + 1 },
    (_, index) => firstYearOption + index
  );

  const handlePrevMonth = () => {
    if (calMonth === 0) {
      setCalMonth(11);
      setCalYear(prev => prev - 1);
    } else {
      setCalMonth(prev => prev - 1);
    }
  };

  const handleNextMonth = () => {
    if (calMonth === 11) {
      setCalMonth(0);
      setCalYear(prev => prev + 1);
    } else {
      setCalMonth(prev => prev + 1);
    }
  };

  const handleJumpToToday = () => {
    setCalYear(todayYear);
    setCalMonth(todayMonth);
    setSelectedDay(todayDay);
    setViewMode('month');
  };

  const openHourlyView = (day: number) => {
    setSelectedDay(day);
    setViewMode('hourly');
  };

  const hours = Array.from({ length: 24 }, (_, hour) => hour);
  const todayLabel = (() => {
    try {
      return new Intl.DateTimeFormat('en-US', {
        timeZone: settings.timezone || 'Asia/Dhaka', month: 'short', day: 'numeric', year: 'numeric'
      }).format(new Date());
    } catch {
      return new Intl.DateTimeFormat('en-US', {
        month: 'short', day: 'numeric', year: 'numeric'
      }).format(new Date());
    }
  })();

  return (
    <div className="space-y-6">
      
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-2 border-b border-slate-200/80 dark:border-slate-800/80">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-2xl font-bold font-display text-slate-900 dark:text-white tracking-tight">
              Publishing Calendar
            </h1>
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200/80 dark:border-indigo-900/60 font-mono text-[11px] font-semibold" title="Configured Workspace Timezone">
              <span className="w-1.5 h-1.5 rounded-full bg-indigo-500" />
              {settings.timezone || 'Asia/Dhaka'}
            </span>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Track published, scheduled, and active posts across monthly and hourly slots in {settings.timezone || 'Asia/Dhaka'} local time.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={handleJumpToToday}
            className="px-3 py-2 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700 hover:text-slate-900 dark:hover:text-white transition-colors shadow-2xs"
          >
            Today ({todayLabel})
          </button>
          <button
            onClick={() => {
              setEditingDraft(null);
            setPendingCalendarSchedule(null);
              setActivePage('create');
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Schedule Post</span>
          </button>
        </div>
      </div>

      
      <div className="p-4 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <button
            onClick={() => setCalYear(prev => prev - 1)}
            className="px-2.5 py-1 text-xs font-medium rounded border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50"
            title="Previous Year"
          >
            « Year
          </button>
          <button
            onClick={handlePrevMonth}
            className="px-2.5 py-1 text-xs font-medium rounded border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50"
            title="Previous Month"
          >
            ‹ Month
          </button>
        </div>

        <div className="flex items-center gap-2">
          <select
            value={calMonth}
            onChange={e => setCalMonth(parseInt(e.target.value))}
            className="text-xs font-bold px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white focus:outline-none"
          >
            {monthNames.map((name, i) => (
              <option key={name} value={i}>
                {name}
              </option>
            ))}
          </select>

          <select
            value={calYear}
            onChange={e => setCalYear(parseInt(e.target.value))}
            className="text-xs font-bold px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white focus:outline-none"
          >
            {yearOptions.map(yr => (
              <option key={yr} value={yr}>
                {yr}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={handleNextMonth}
            className="px-2.5 py-1 text-xs font-medium rounded border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50"
            title="Next Month"
          >
            Month ›
          </button>
          <button
            onClick={() => setCalYear(prev => prev + 1)}
            className="px-2.5 py-1 text-xs font-medium rounded border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50"
            title="Next Year"
          >
            Year »
          </button>
        </div>
      </div>

      
      <div className="px-4 py-3 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 dark:text-slate-400">
            <Filter className="w-3.5 h-3.5" />
            Filters:
          </span>

          <select
            aria-label="Filter by platform"
            value={platformFilter}
            onChange={e => setPlatformFilter(e.target.value as CalendarPlatformFilter)}
            className="text-xs font-semibold px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-200 focus:outline-none"
          >
            <option value="All">All Platforms</option>
            <option value="YouTube">YouTube</option>
            <option value="Facebook">Facebook</option>
            <option value="TikTok">TikTok</option>
            <option value="Instagram">Instagram</option>
          </select>

          <select
            aria-label="Filter by status"
            value={statusFilter}
            onChange={e => setStatusFilter(e.target.value as CalendarStatusFilter)}
            className="text-xs font-semibold px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-200 focus:outline-none"
          >
            <option value="All">All Statuses</option>
            <option value="Published">Published</option>
            <option value="Scheduled">Scheduled</option>
            <option value="Publishing">Publishing / Ready</option>
            <option value="Failed">Failed</option>
          </select>

          {(platformFilter !== 'All' || statusFilter !== 'All') && (
            <button
              onClick={() => {
                setPlatformFilter('All');
                setStatusFilter('All');
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <RotateCcw className="w-3 h-3" />
              Reset
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3 text-[11px] font-medium text-slate-500 dark:text-slate-400">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-emerald-500" />
            Published
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-indigo-500" />
            Scheduled
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-amber-500" />
            Publishing
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-rose-500" />
            Failed
          </span>
        </div>
      </div>

      
      {viewMode === 'month' && (
        <div className="p-4 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs">
          
          <div className="grid grid-cols-7 gap-2 mb-2 text-center text-[11px] font-bold uppercase tracking-wider text-slate-400">
            <div>Sun</div>
            <div>Mon</div>
            <div>Tue</div>
            <div>Wed</div>
            <div>Thu</div>
            <div>Fri</div>
            <div>Sat</div>
          </div>

          
          <div className="grid grid-cols-7 gap-2">
            
            {Array.from({ length: firstDayOfWeek }).map((_, i) => {
              const dayNum = daysInPrevMonth - firstDayOfWeek + i + 1;
              return (
                <div
                  key={`prev-${i}`}
                  className="min-h-[105px] p-2 rounded-lg border border-slate-100 dark:border-slate-800/50 bg-slate-50/40 dark:bg-slate-800/20 opacity-30 select-none"
                >
                  <span className="text-xs font-medium text-slate-400">{dayNum}</span>
                </div>
              );
            })}

            
            {Array.from({ length: daysInMonth }).map((_, i) => {
              const day = i + 1;
              const isToday = calYear === todayYear && calMonth === todayMonth && day === todayDay;
              const dayEvents = getEventsForDay(calYear, calMonth, day);
              const dayPills = getDaySummaryPills(dayEvents);

              return (
                <div
                  key={`day-${day}`}
                  onClick={() => openHourlyView(day)}
                  className={`min-h-[115px] p-2 rounded-lg border flex flex-col justify-between cursor-pointer transition-all duration-150 hover:-translate-y-0.5 hover:shadow-sm ${
                    isToday
                      ? 'border-indigo-600 bg-indigo-50/40 dark:bg-indigo-950/30'
                      : 'border-slate-200/80 dark:border-slate-800 bg-slate-50/30 dark:bg-slate-800/30 hover:border-indigo-300 dark:hover:border-indigo-800'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span
                      className={`text-xs font-bold ${
                        isToday
                          ? 'text-indigo-600 dark:text-indigo-400 font-extrabold'
                          : 'text-slate-800 dark:text-slate-200'
                      }`}
                    >
                      {day}
                    </span>
                    {isToday && (
                      <span className="text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-indigo-600 text-white">
                        Today
                      </span>
                    )}
                  </div>

                  
                  <div className="flex flex-wrap gap-1 my-1.5">
                    {dayPills.slice(0, 4).map(pill => (
                      <span
                        key={pill.key}
                        title={`${pill.status} • ${pill.platform} (${pill.assetLabel})${pill.ratioLabel ? ` • ${pill.ratioLabel}` : ''} • ${pill.count} video(s)`}
                        className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border text-[10px] leading-tight max-w-full ${getStatusBadgeClasses(pill.status)}`}
                      >
                        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${getStatusDotColor(pill.status)}`} />
                        {getPlatformIcon(pill.platform)}
                        <span className="truncate max-w-[64px] font-medium">{pill.assetLabel}</span>
                        {pill.ratioLabel && (
                          <span className="font-mono text-[9px] opacity-80 shrink-0">{pill.ratioLabel}</span>
                        )}
                        <span className="font-bold shrink-0">×{pill.count}</span>
                      </span>
                    ))}
                    {dayPills.length > 4 && (
                      <span className="text-[10px] text-slate-400 font-medium px-1">
                        +{dayPills.length - 4} more
                      </span>
                    )}
                  </div>

                  <span className="text-[10px] text-slate-400 block mt-auto text-right font-medium">
                    {dayEvents.length > 0 ? `${dayEvents.length} video(s)` : 'Hourly ⏱'}
                  </span>
                </div>
              );
            })}

            
            {Array.from({
              length: (7 - ((firstDayOfWeek + daysInMonth) % 7)) % 7
            }).map((_, j) => (
              <div
                key={`next-${j}`}
                className="min-h-[105px] p-2 rounded-lg border border-slate-100 dark:border-slate-800/50 bg-slate-50/40 dark:bg-slate-800/20 opacity-30 select-none"
              >
                <span className="text-xs font-medium text-slate-400">{j + 1}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      
      {viewMode === 'hourly' && (
        <div className="p-5 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
            <div className="flex items-center gap-3">
              <button
                onClick={() => setViewMode('month')}
                className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">
                  {monthNames[calMonth]} {selectedDay}, {calYear}
                </h2>
                <p className="text-xs text-slate-400 flex items-center gap-1.5 mt-0.5">
                  <span>Hourly publishing &amp; scheduled time slots</span>
                  <span className="text-indigo-600 dark:text-indigo-400 font-mono font-medium">({settings.timezone || 'Asia/Dhaka'})</span>
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                onClick={() => {
                  if (selectedDay > 1) setSelectedDay(prev => prev - 1);
                }}
                className="px-2.5 py-1 text-xs font-semibold rounded border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50"
              >
                ‹ Previous Day
              </button>
              <button
                onClick={() => {
                  if (selectedDay < daysInMonth) setSelectedDay(prev => prev + 1);
                }}
                className="px-2.5 py-1 text-xs font-semibold rounded border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50"
              >
                Next Day ›
              </button>
            </div>
          </div>

          
          <div className="space-y-2 max-h-[600px] overflow-y-auto pr-1">
            {hours.map(hour => {
              const matchedEvents = getEventsForDay(calYear, calMonth, selectedDay).filter(event => event.hour === hour);
              const hourStartLabel = new Date(Date.UTC(2020, 0, 1, hour)).toLocaleTimeString('en-US', {
                timeZone: 'UTC', hour: 'numeric', minute: '2-digit'
              });
              const hourEndLabel = new Date(Date.UTC(2020, 0, 1, (hour + 1) % 24)).toLocaleTimeString('en-US', {
                timeZone: 'UTC', hour: 'numeric', minute: '2-digit'
              });

              return (
                <div
                  key={hour}
                  className={`p-3 rounded-lg border flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs ${
                    matchedEvents.length > 0
                      ? 'border-indigo-200 dark:border-indigo-900/60 bg-indigo-50/40 dark:bg-indigo-950/20'
                      : 'border-slate-100 dark:border-slate-800 bg-slate-50/40 dark:bg-slate-800/20'
                  }`}
                >
                  <div className="w-36 shrink-0 font-mono text-slate-500 font-semibold tabular-nums">
                    <span>{hourStartLabel}</span>
                    <span className="text-slate-400 font-normal"> – {hourEndLabel}</span>
                  </div>

                  <div className="flex-1">
                    {matchedEvents.length > 0 ? (
                      <div className="flex flex-wrap gap-2">
                        {matchedEvents.map(m => (
                          <div
                            key={m.id}
                            title={`${m.status} • ${m.title} • ${m.platform} (${m.assetLabel})${m.ratioLabel ? ` • ${m.ratioLabel}` : ''} • ${m.timeLabel}${m.lastError ? ` • Error: ${m.lastError}` : ''}`}
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full border text-[11px] max-w-full shadow-2xs ${getStatusBadgeClasses(m.status)}`}
                          >
                            <span className={`w-2 h-2 rounded-full shrink-0 ${getStatusDotColor(m.status)}`} />
                            {getPlatformIcon(m.platform)}
                            <span className="font-semibold truncate max-w-[110px]">{m.assetLabel}</span>
                            {m.ratioLabel && (
                              <span className="px-1.5 py-0.2 rounded bg-white/70 dark:bg-slate-900/50 font-mono text-[10px] shrink-0">
                                {m.ratioLabel}
                              </span>
                            )}
                            <span className="opacity-80 truncate max-w-[160px]">{m.title}</span>
                            <span className="font-mono text-[10px] opacity-75 shrink-0">{m.timeLabel}</span>
                            {safeExternalUrl(m.publishedUrl) && (
                              <a
                                href={safeExternalUrl(m.publishedUrl)}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={e => e.stopPropagation()}
                                className="inline-flex items-center hover:opacity-80 shrink-0"
                                title="Open published post"
                              >
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            )}
                          </div>
                        ))}
                      </div>
                    ) : (
                      <span className="text-slate-400 italic">No posts in this slot.</span>
                    )}
                  </div>

                  <div className="shrink-0">
                    <button
                      onClick={() => {
                        setEditingDraft(null);
                        setPendingCalendarSchedule(
                          `${calYear}-${pad2(calMonth + 1)}-${pad2(selectedDay)}T${pad2(hour)}:00`
                        );
                        setActivePage('create');
                      }}
                      className="px-2.5 py-1 text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
                    >
                      ＋ Schedule
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
