import React, { useState } from 'react';
import { useApp } from '../../context/AppContext';
import { canDeleteQueueItem, canEditQueueItem, canRetryOrReschedule } from '../../lib/rbac';
import { ContentDraft, ContentItem, PlatformType, PublishingJob } from '../../types';
import { JobDetailsModal } from '../modals/JobDetailsModal';
import { ConfirmDialog } from '../modals/ConfirmDialog';
import { formatDateTimeLocal } from '../../lib/dateTime';
import { safeExternalUrl } from '../../lib/urlSafety';
import { PlatformIcon } from '../PlatformIcon';
import { Search, RotateCw, Plus, Clock, CheckCircle2, AlertTriangle, FileText, Trash2, ExternalLink } from 'lucide-react';

function formatTimestamp(value: string, timeZone: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone, dateStyle: 'medium', timeStyle: 'short' }).format(date);
  } catch {
    return new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' }).format(date);
  }
}

export const ContentQueuePage: React.FC = () => {
  const {
    contents, allJobs, assets, currentUser, retryJob, retryJobs, retryAllFailed, deleteContent,
    setActivePage, setEditingDraft, settings
  } = useApp();
  const canEdit = canEditQueueItem(currentUser?.role);
  const canRetry = canRetryOrReschedule(currentUser?.role);
  const canDelete = canDeleteQueueItem(currentUser?.role);
  const [search, setSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('All');
  const [selectedAsset, setSelectedAsset] = useState('All');
  const [selectedStatus, setSelectedStatus] = useState('All');
  const [inspectingJob, setInspectingJob] = useState<PublishingJob | null>(null);
  const [contentToDelete, setContentToDelete] = useState<ContentItem | null>(null);

  const filteredContents = contents.filter(item => {
    const searchableText = [
      item.title, item.category, item.sourceInfo,
      ...Object.values(item.assetCaptions || {}),
      ...Object.values(item.assetFirstComments || {}),
      ...Object.values(item.ytMetadata || {}).flatMap(metadata => [metadata?.title, metadata?.desc, metadata?.tags]),
    ].join(' ').toLowerCase();
    const matchesSearch = !search || searchableText.includes(search.toLowerCase());
    const matchesCategory = selectedCategory === 'All' || item.category === selectedCategory;
    const matchesAsset = selectedAsset === 'All'
      || (selectedAsset.startsWith('plat:') && item.platforms.includes(selectedAsset.slice(5) as PlatformType))
      || item.selectedAssetIds.includes(selectedAsset);
    const matchesStatus = selectedStatus === 'All' || item.status === selectedStatus;
    return matchesSearch && matchesCategory && matchesAsset && matchesStatus;
  });

  const failedCount = allJobs.filter(job => job.status === 'Failed').length;
  const readyCount = allJobs.filter(job => job.status === 'Ready').length;

  const handleEditDraft = (item: ContentItem) => {
    const mediaSelections: NonNullable<ContentDraft['mediaSelections']> = {};
    const restoreVariantSelection = (variantId: string | null | undefined, kind: 'video' | 'thumbnail') => {
      if (!variantId) return;
      const selected = item.mediaVariants?.find(variant => variant.id === variantId && variant.mediaKind === kind);
      if (!selected) return;
      const options = (item.mediaVariants || []).filter(variant =>
        variant.mediaKind === kind && variant.aspectRatio === selected.aspectRatio
      );
      const index = options.findIndex(variant => variant.id === selected.id);
      mediaSelections[kind] = { ...mediaSelections[kind], [selected.aspectRatio]: index >= 0 ? index : 0 };
    };
    const assetTiming: ContentDraft['assetTiming'] = Object.fromEntries(item.selectedAssetIds.map(id => [id, 'now']));
    const assetTimes: ContentDraft['assetTimes'] = Object.fromEntries(item.selectedAssetIds.map(id => [id, '']));
    item.jobs.forEach(job => {
      restoreVariantSelection(job.videoVariantId, 'video');
      restoreVariantSelection(job.thumbnailVariantId, 'thumbnail');
      const scheduled = new Date(job.scheduledTime);
      if (job.status === 'Scheduled' && !Number.isNaN(scheduled.getTime())) {
        assetTiming[job.assetId] = 'schedule';
        assetTimes[job.assetId] = formatDateTimeLocal(scheduled, settings.timezone);
      }
    });
    setEditingDraft({
      id: item.id, type: item.category,
      sourcePath: item.sourceType === 'local' ? item.sourceInfo : '',
      sourceUrl: item.sourceType === 'url' ? item.sourceInfo : '',
      verticalFileName: item.verticalVideoName, verticalThumbName: item.verticalThumbName,
      youtubeFileName: item.youtubeVideoName, youtubeThumbName: item.youtubeThumbName,
      existingMediaVariants: item.mediaVariants || [], mediaSelections,
      selectedAssetIds: item.selectedAssetIds,
      assetCaptions: item.assetCaptions || {},
      assetFirstComments: item.assetFirstComments || {},
      ytMetadata: item.ytMetadata || {},
      assetTiming, assetTimes,
    });
    setActivePage('create');
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 border-b border-slate-200/80 pb-2 dark:border-slate-800/80 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">Content Publishing Log</h1>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">Review content details, schedules, status, and activity logs.</p>
        </div>
        <div className="flex items-center gap-2">
          {canRetry && failedCount > 0 && <button onClick={retryAllFailed} className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-2 text-xs font-semibold text-white transition hover:bg-amber-700"><RotateCw className="h-3.5 w-3.5" />Retry Failed ({failedCount})</button>}
          <button onClick={() => { setEditingDraft(null); setActivePage('create'); }} className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-indigo-700"><Plus className="h-3.5 w-3.5" />Create Content</button>
        </div>
      </div>

      {canRetry && readyCount > 0 && <div className="flex items-center justify-between rounded-xl border border-indigo-200 bg-indigo-50/70 p-3.5 dark:border-indigo-900/60 dark:bg-indigo-950/30">
        <span className="text-xs font-semibold text-indigo-950 dark:text-indigo-200">{readyCount} job(s) are ready in publishing queue.</span>
        <button onClick={() => retryJobs(allJobs.filter(j => j.status === 'Ready').map(j => j.id))} className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-indigo-700 cursor-pointer">Publish Queue Now</button>
      </div>}

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-[220px] flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input type="search" aria-label="Search content" placeholder="Search title, caption, category or source path..." value={search} onChange={event => setSearch(event.target.value)} className="w-full rounded-lg border border-slate-200 bg-white py-2 pl-9 pr-3 text-xs text-slate-900 outline-none focus:border-indigo-600 dark:border-slate-800 dark:bg-slate-900 dark:text-white" />
        </div>
        <select aria-label="Filter category" value={selectedCategory} onChange={event => setSelectedCategory(event.target.value)} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
          <option value="All">All Categories</option>
          {(settings.contentCategories?.length ? settings.contentCategories : ['News Media']).map(category => (
            <option key={category} value={category}>{category}</option>
          ))}
        </select>
        <select aria-label="Filter destination" value={selectedAsset} onChange={event => setSelectedAsset(event.target.value)} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
          <option value="All">All Destinations</option><optgroup label="By Platform"><option value="plat:Facebook">Facebook (All)</option><option value="plat:YouTube">YouTube (All)</option><option value="plat:TikTok">TikTok (All)</option><option value="plat:Instagram">Instagram (All)</option></optgroup><optgroup label="By Social Asset">{assets.map(asset => <option key={asset.id} value={asset.id}>{asset.name} ({asset.platform})</option>)}</optgroup>
        </select>
        <select aria-label="Filter status" value={selectedStatus} onChange={event => setSelectedStatus(event.target.value)} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
          <option value="All">All Statuses</option><option value="Publishing">Publishing (Active)</option><option value="Ready">In Queue</option><option value="Scheduled">Scheduled</option><option value="Published">Published</option><option value="Failed">Failed</option><option value="Draft">Draft</option>
        </select>
      </div>

      <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1120px] border-collapse text-left text-xs">
            <thead><tr className="border-b border-slate-200 bg-slate-50/70 font-semibold text-slate-500 dark:border-slate-800 dark:bg-slate-800/40 dark:text-slate-400">
              <th className="px-4 py-3">Content Title &amp; Format</th><th className="px-3 py-3">Category</th><th className="px-3 py-3">Target Destinations</th><th className="px-3 py-3">Date &amp; Time</th><th className="px-3 py-3">Pipeline Status</th><th className="px-3 py-3 text-center">Attempts</th><th className="px-3 py-3">Uploaded By</th><th className="px-3 py-3">Uploaded At</th><th className="px-3 py-3 text-right">Actions</th>
            </tr></thead>
            <tbody className="divide-y divide-slate-100 text-slate-700 dark:divide-slate-800/60 dark:text-slate-300">
              {filteredContents.length ? filteredContents.map(item => {
                const targetAssets = assets.filter(asset => item.selectedAssetIds.includes(asset.id));
                const isPublishing = item.status === 'Publishing' || item.jobs.some(job => job.status === 'Publishing');
                const hasFailed = item.status === 'Failed' || item.jobs.some(job => job.status === 'Failed');
                const isScheduled = item.status === 'Scheduled';
                const isPublished = item.status === 'Published';
                const isDraft = item.status === 'Draft';
                const isReady = item.status === 'Ready';
                const isUnderReview = (item.status as string) === 'Review' || (item.status as string) === 'Under Review';
                const selectedYoutubeTitle = item.selectedAssetIds.map(id => item.ytMetadata?.[id]?.title?.trim()).find((title): title is string => Boolean(title));
                const captionEntry = item.selectedAssetIds.map(id => ({ id, text: item.assetCaptions?.[id]?.trim() })).find(entry => entry.text);
                const titleText = selectedYoutubeTitle || captionEntry?.text || item.title;
                const titleKind = selectedYoutubeTitle ? 'YouTube title' : captionEntry ? `Caption · ${assets.find(asset => asset.id === captionEntry.id)?.name || 'destination'}` : 'Content title';
                const scheduleGroups = new Map<string, { date: Date; assetNames: string[] }>();
                item.jobs.forEach(job => {
                  if (job.status !== 'Scheduled') return;
                  const date = new Date(job.scheduledTime);
                  if (Number.isNaN(date.getTime())) return;
                  const key = date.toISOString();
                  const group = scheduleGroups.get(key) || { date, assetNames: [] };
                  group.assetNames.push(job.assetName);
                  scheduleGroups.set(key, group);
                });
                const scheduleEntries = [...scheduleGroups.values()].sort((a, b) => a.date.getTime() - b.date.getTime());
                const maxAttempt = item.jobs.reduce((max, job) => Math.max(max, job.attempt || 0), 0);
                const firstPublishedJob = item.jobs.find(j => j.status === 'Published' && safeExternalUrl(j.publishedUrl));
                const firstScheduledUrlJob = !firstPublishedJob ? item.jobs.find(j => j.status === 'Scheduled' && safeExternalUrl(j.publishedUrl)) : undefined;

                return <tr key={item.id} className="transition-colors hover:bg-slate-50/80 dark:hover:bg-slate-800/40">
                  <td className="max-w-[270px] px-4 py-3.5">
                    <div className="truncate font-semibold text-slate-900 dark:text-slate-100" title={titleText}>{titleText}</div>
                    <div className="mt-0.5 text-[9px] text-indigo-500 dark:text-indigo-400">{titleKind}</div>
                    <div className="mt-1 flex items-center gap-1.5 truncate text-[10px] text-slate-400" title={item.sourceInfo}>
                      {item.mediaVariants?.filter(variant => variant.mediaKind === 'video').map(variant => variant.aspectRatio).filter((aspect, index, all) => all.indexOf(aspect) === index).map(aspect => <span key={aspect} className="whitespace-nowrap">{aspect === 'portrait' ? '9:16 Vertical' : aspect === 'square' ? '1:1 Square' : '16:9 Landscape'} ·</span>)}
                      {item.verticalVideoName && <span>9:16 Vertical ·</span>}{item.youtubeVideoName && <span>16:9 Landscape ·</span>}
                      <span className="truncate">{item.sourceInfo}</span>
                    </div>
                  </td>
                  <td className="whitespace-nowrap px-3 py-3.5 text-[11px] text-slate-600 dark:text-slate-400">{item.category.replace(' Content', '')}</td>
                  <td className="px-3 py-3.5"><div className="flex max-w-[210px] flex-wrap gap-1">
                    {targetAssets.length ? targetAssets.map(asset => {
                        const jobForAsset = item.jobs.find(j => j.assetId === asset.id);
                        const postUrl = safeExternalUrl(jobForAsset?.publishedUrl);
                        const jobFailed = jobForAsset?.status === 'Failed';
                        const jobPublished = jobForAsset?.status === 'Published';
                        const jobCloudScheduled = jobForAsset?.status === 'Scheduled' && Boolean(postUrl);
                        return <span key={asset.id} title={`${asset.name} (${asset.platform}) · ${jobCloudScheduled ? 'Cloud Scheduled (not public yet)' : (jobForAsset?.status || '')}`} className={`inline-flex max-w-full items-center gap-1 rounded border px-1.5 py-1 text-[10px] font-semibold ${jobFailed ? 'border-rose-200 bg-rose-50 dark:border-rose-900/60 dark:bg-rose-950/30' : jobPublished && postUrl ? 'border-emerald-200 bg-emerald-50 dark:border-emerald-900/60 dark:bg-emerald-950/30' : jobCloudScheduled ? 'border-amber-200 bg-amber-50 dark:border-amber-900/60 dark:bg-amber-950/30' : 'border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-800'}`}>
                          <PlatformIcon platform={asset.platform} className="h-3 w-3 shrink-0 text-indigo-500" />
                          <span className="truncate">{asset.name}</span>
                          {postUrl && <a href={postUrl} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()} title={jobCloudScheduled ? 'Preview cloud-scheduled post (visible to admin until release)' : 'View live post'}><ExternalLink className={`h-2.5 w-2.5 ${jobCloudScheduled ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400'}`} /></a>}
                          {jobFailed && <AlertTriangle className="h-2.5 w-2.5 text-rose-500" />}
                        </span>;
                      }) : <span className="text-slate-400">—</span>}
                  </div></td>
                  <td className="min-w-[170px] px-3 py-3.5 text-slate-600 dark:text-slate-400">
                    {scheduleEntries.length ? <div className="space-y-1">{scheduleEntries.slice(0, 3).map(entry => <div key={entry.date.toISOString()} title={entry.assetNames.join(', ')}><time className="block whitespace-nowrap font-medium tabular-nums">{formatTimestamp(entry.date.toISOString(), settings.timezone)}</time><span className="block max-w-[165px] truncate text-[10px] text-slate-400">{entry.assetNames.slice(0, 2).join(', ')}{entry.assetNames.length > 2 ? ` +${entry.assetNames.length - 2}` : ''}</span></div>)}{scheduleEntries.length > 3 && <span className="text-[10px]">+{scheduleEntries.length - 3} more times</span>}</div> : item.dateDisplay}
                  </td>
                  <td className="whitespace-nowrap px-3 py-3.5">
                    {isPublishing && <span className="flex items-center gap-1.5 font-semibold text-indigo-600 dark:text-indigo-400"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-indigo-500" />Publishing</span>}
                    {hasFailed && <span className="flex items-center gap-1 font-semibold text-rose-600 dark:text-rose-400"><AlertTriangle className="h-3.5 w-3.5" />Failed</span>}
                    {isScheduled && !isPublishing && !hasFailed && <span className="flex items-center gap-1 font-medium text-amber-700 dark:text-amber-400"><Clock className="h-3.5 w-3.5" />Scheduled</span>}
                    {isPublished && !isPublishing && <span className="flex items-center gap-1 font-medium text-emerald-700 dark:text-emerald-400"><CheckCircle2 className="h-3.5 w-3.5" />Published</span>}
                    {isDraft && <span className="flex items-center gap-1 text-slate-500"><FileText className="h-3.5 w-3.5" />Draft</span>}
                    {isReady && <span className="text-indigo-600 dark:text-indigo-400 font-medium">In Queue</span>}
                    {isUnderReview && <span className="text-amber-700 dark:text-amber-400">Under Review</span>}
                    {!isPublishing && !hasFailed && !isScheduled && !isPublished && !isDraft && !isReady && !isUnderReview && <span>{item.status || 'Unknown'}</span>}
                  </td>
                  <td className="px-3 py-3.5 text-center font-mono tabular-nums text-slate-500">{maxAttempt}</td>
                  <td className="max-w-[120px] truncate px-3 py-3.5 text-slate-700 dark:text-slate-300" title={item.createdBy || 'Unknown'}>{item.createdBy || 'Unknown'}</td>
                  <td className="whitespace-nowrap px-3 py-3.5 text-[10px] tabular-nums text-slate-500">{formatTimestamp(item.createdAt, settings.timezone) || '—'}</td>
                  <td className="whitespace-nowrap px-3 py-3.5 text-right">
                    <div className="flex items-center justify-end gap-1">
                      {item.jobs.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {item.jobs.map(job => (
                            <button key={job.id} onClick={() => setInspectingJob(job)} title={`${job.platform} · ${job.status}`} className={`rounded border px-2 py-1 text-[10px] font-semibold cursor-pointer ${job.status === 'Failed' ? 'border-rose-300 bg-rose-50 text-rose-700 hover:bg-rose-100 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300' : job.status === 'Published' ? 'border-emerald-300 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300' : 'border-slate-200 hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800'}`}>
                              {job.platform.slice(0, 2)}
                            </button>
                          ))}
                        </div>
                      )}
                      {safeExternalUrl(firstPublishedJob?.publishedUrl) && (
                        <a href={safeExternalUrl(firstPublishedJob?.publishedUrl)} target="_blank" rel="noopener noreferrer" className="rounded border border-emerald-300 bg-emerald-50 px-2 py-1 text-[10px] font-semibold text-emerald-700 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300">
                          View Post
                        </a>
                      )}
                      {safeExternalUrl(firstScheduledUrlJob?.publishedUrl) && (
                        <a href={safeExternalUrl(firstScheduledUrlJob?.publishedUrl)} target="_blank" rel="noopener noreferrer" title="Cloud-scheduled on platform (not public yet; visible only to channel/page admin)" className="rounded border border-amber-300 bg-amber-50 px-2 py-1 text-[10px] font-semibold text-amber-700 hover:bg-amber-100 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
                          Preview Scheduled
                        </a>
                      )}
                      {canRetry && (hasFailed || isReady) && item.jobs.some(job => job.status === 'Failed' || job.status === 'Ready') && (
                        <button onClick={() => retryJobs(item.jobs.filter(job => job.status === 'Failed' || job.status === 'Ready').map(job => job.id))} className="rounded border border-indigo-300 bg-indigo-50 px-2 py-1 text-[10px] font-semibold text-indigo-700 hover:bg-indigo-100 dark:border-indigo-800 dark:bg-indigo-950/40 dark:text-indigo-300 cursor-pointer">
                          Publish Now
                        </button>
                      )}
                      {canEdit && (isDraft || isScheduled || isReady) && <button onClick={() => handleEditDraft(item)} className="rounded border border-slate-200 px-2 py-1 text-[10px] font-semibold text-indigo-600 hover:bg-slate-100 dark:border-slate-700 dark:text-indigo-400 dark:hover:bg-slate-800">Edit</button>}
                      {canDelete && <button type="button" onClick={() => setContentToDelete(item)} className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40" title="Delete content" aria-label={`Delete ${item.title}`}><Trash2 className="h-3.5 w-3.5" /></button>}
                    </div>
                  </td>
                </tr>;
              }) : <tr><td colSpan={9} className="py-12 text-center text-slate-400">No content items match the selected filters.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      {inspectingJob && <JobDetailsModal job={inspectingJob} onClose={() => setInspectingJob(null)} onRetry={canRetry ? (jobId) => { void retryJob(jobId).catch(() => {}); } : undefined} />}

      {contentToDelete && (
        <ConfirmDialog
          title="Delete Content Item"
          description={`Delete “${contentToDelete.title}” and its uploaded files? This action cannot be undone.`}
          confirmLabel="Delete Content"
          variant="danger"
          onCancel={() => setContentToDelete(null)}
          onConfirm={() => {
            deleteContent(contentToDelete.id);
            setContentToDelete(null);
          }}
        />
      )}
    </div>
  );
};
