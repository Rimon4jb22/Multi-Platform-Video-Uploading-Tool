import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  FileVideo,
  Film,
  FolderOpen,
  FolderUp,
  Image as ImageIcon,
  Loader2,
  Maximize2,
  Save,
  Send,
  Sparkles,
  Trash2,
  X
} from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { useAccessibleDialog } from '../../hooks/useAccessibleDialog';
import { BulkFolderItem, parseMasterFolder } from '../../lib/bulkUploadParser';
import { MIN_SCHEDULE_GAP_MINUTES, getMinScheduleLocalString } from '../../lib/dateTime';
import { getMissingVideoDestinations } from '../../lib/mediaRouting';
import { ContentDraft, SocialAsset } from '../../types';
import { PlatformIcon } from '../PlatformIcon';

type RowSaveState = 'idle' | 'saving' | 'queued' | 'draft' | 'error';

interface PreviewModalState {
  url: string;
  label: string;
}

const ThumbnailLightboxModal: React.FC<{
  previewModal: PreviewModalState;
  onClose: () => void;
}> = ({ previewModal, onClose }) => {
  const dialogRef = useAccessibleDialog(onClose);

  return (
    <div
      ref={dialogRef}
      className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Thumbnail preview"
      tabIndex={-1}
      onClick={onClose}
    >
      <div
        className="relative max-w-2xl w-full rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 dark:border-slate-800">
          <span className="text-xs font-semibold text-slate-700 dark:text-slate-200 truncate">
            {previewModal.label}
          </span>
          <button
            type="button"
            data-modal-initial-focus
            onClick={onClose}
            className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
            aria-label="Close preview"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-4 bg-slate-100 dark:bg-slate-950 flex items-center justify-center max-h-[75vh]">
          <img
            src={previewModal.url}
            alt={previewModal.label}
            className="max-h-[68vh] w-auto rounded-lg object-contain"
          />
        </div>
      </div>
    </div>
  );
};

function revokeItemObjectUrls(items: BulkFolderItem[]) {
  items.forEach(item => {
    if (item.verticalThumbUrl) URL.revokeObjectURL(item.verticalThumbUrl);
    if (item.youtubeThumbUrl) URL.revokeObjectURL(item.youtubeThumbUrl);
  });
}

function buildContentDraft(
  item: BulkFolderItem,
  accessibleAssets: SocialAsset[],
  defaultCategory: ContentDraft['type'],
  timezone = 'Asia/Dhaka'
): ContentDraft {
  const assetCaptions: Record<string, string> = {};
  const assetFirstComments: Record<string, string> = {};
  const ytMetadata: ContentDraft['ytMetadata'] = {};
  const assetTiming: Record<string, 'now' | 'schedule'> = {};
  const assetTimes: Record<string, string> = {};

  const mode = item.publishMode || 'now';
  const defaultSchedule = item.scheduleTime || getMinScheduleLocalString(timezone);

  accessibleAssets.forEach(asset => {
    if (asset.platform === 'YouTube') {
      ytMetadata[asset.id] = {
        title: item.ytTitle.trim() || item.itemName || item.folderName,
        desc: item.ytDesc,
        tags: item.ytTags,
        firstComment: item.ytFirstComment
      };
    } else {
      assetCaptions[asset.id] = item.caption;
      assetFirstComments[asset.id] = item.firstComment;
    }
    assetTiming[asset.id] = mode;
    assetTimes[asset.id] = item.times?.[asset.id] || defaultSchedule;
  });

  const sourcePath =
    item.sourceType === 'subfolder'
      ? (item.parentFolder ? `${item.parentFolder}/${item.subfolderName || item.folderName}` : (item.subfolderName || item.folderName))
      : (item.parentFolder ? `${item.parentFolder}/${item.itemName || item.folderName}` : (item.itemName || item.folderName));

  return {
    type: defaultCategory,
    sourcePath,
    sourceUrl: '',
    verticalFile: item.verticalVideo,
    verticalFileName: item.verticalVideo?.name || '',
    verticalThumb: item.verticalThumb,
    verticalThumbName: item.verticalThumb?.name || '',
    youtubeFile: item.youtubeVideo,
    youtubeFileName: item.youtubeVideo?.name || '',
    youtubeThumb: item.youtubeThumb,
    youtubeThumbName: item.youtubeThumb?.name || '',
    selectedAssetIds: item.selectedAssetIds,
    assetCaptions,
    assetFirstComments,
    ytMetadata,
    assetTiming,
    assetTimes
  };
}

function getItemReadiness(
  item: BulkFolderItem,
  accessibleAssets: SocialAsset[],
  rowState: RowSaveState,
  timezone = 'Asia/Dhaka'
): {
  status: 'Queued' | 'Draft Saved' | 'Saving' | 'Error' | 'No Destinations' | 'Missing Media' | 'Missing Schedule' | 'Ready';
  missingAssets: SocialAsset[];
} {
  if (rowState === 'saving') return { status: 'Saving', missingAssets: [] };
  if (rowState === 'queued') return { status: 'Queued', missingAssets: [] };
  if (rowState === 'draft') return { status: 'Draft Saved', missingAssets: [] };
  if (rowState === 'error') return { status: 'Error', missingAssets: [] };

  if (!item.selectedAssetIds.length) {
    return { status: 'No Destinations', missingAssets: [] };
  }

  const draftPreview: ContentDraft = {
    type: 'General Content',
    sourcePath: item.itemName || item.folderName,
    sourceUrl: '',
    verticalFile: item.verticalVideo,
    verticalFileName: item.verticalVideo?.name || '',
    youtubeFile: item.youtubeVideo,
    youtubeFileName: item.youtubeVideo?.name || '',
    selectedAssetIds: item.selectedAssetIds,
    assetCaptions: {},
    ytMetadata: {},
    assetTiming: item.timing,
    assetTimes: item.times
  };

  const missingAssets = getMissingVideoDestinations(draftPreview, accessibleAssets);
  if (missingAssets.length > 0) {
    return { status: 'Missing Media', missingAssets };
  }

  if (
    item.publishMode === 'schedule' &&
    (!item.scheduleTime || item.scheduleTime < getMinScheduleLocalString(timezone))
  ) {
    return { status: 'Missing Schedule', missingAssets: [] };
  }

  return { status: 'Ready', missingAssets: [] };
}

const ThumbnailCell: React.FC<{
  url?: string;
  fileName?: string;
  alt: string;
  onPreview: (url: string, label: string) => void;
}> = ({ url, fileName, alt, onPreview }) => {
  if (!url) {
    return (
      <div
        className="w-14 h-14 shrink-0 rounded-lg border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 flex flex-col items-center justify-center text-slate-400 dark:text-slate-500"
        title="No thumbnail detected"
      >
        <ImageIcon className="w-4 h-4" />
        <span className="text-[9px] mt-0.5 font-medium">No thumb</span>
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => onPreview(url, fileName || alt)}
      className="group relative w-14 h-14 shrink-0 rounded-lg overflow-hidden border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
      title={`Preview ${fileName || alt}`}
      aria-label={`Preview thumbnail ${fileName || alt}`}
    >
      <img
        src={url}
        alt={alt}
        className="w-full h-full object-cover transition-transform duration-200 group-hover:scale-110"
      />
      <span className="absolute inset-0 bg-slate-950/0 group-hover:bg-slate-950/35 transition-colors flex items-center justify-center">
        <Maximize2 className="w-3.5 h-3.5 text-white opacity-0 group-hover:opacity-100 transition-opacity" />
      </span>
    </button>
  );
};

export const BulkUploadPage: React.FC = () => {
  const {
    accessibleAssets,
    createContent,
    saveDraftContent,
    refreshWorkspace,
    setActivePage,
    showToast,
    showError,
    settings
  } = useApp();

  const [items, setItems] = useState<BulkFolderItem[]>([]);
  const [masterFolderName, setMasterFolderName] = useState<string>('');
  const [isScanning, setIsScanning] = useState(false);
  const [isSavingBatch, setIsSavingBatch] = useState(false);
  const [rowStates, setRowStates] = useState<Record<string, RowSaveState>>({});
  const [globalAssetIds, setGlobalAssetIds] = useState<string[]>(() =>
    accessibleAssets.map(asset => asset.id)
  );
  const [previewModal, setPreviewModal] = useState<PreviewModalState | null>(null);

  const folderInputRef = useRef<HTMLInputElement>(null);
  const itemsRef = useRef<BulkFolderItem[]>([]);
  const navTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isMountedRef = useRef(true);
  const hasInitializedAssetsRef = useRef(accessibleAssets.length > 0);
  itemsRef.current = items;

  useEffect(() => {
    const validIds = accessibleAssets.map(a => a.id);
    if (!hasInitializedAssetsRef.current) {
      if (validIds.length > 0) {
        hasInitializedAssetsRef.current = true;
        setGlobalAssetIds(validIds);
      }
      return;
    }
    setGlobalAssetIds(prev => prev.filter(id => validIds.includes(id)));
  }, [accessibleAssets]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      revokeItemObjectUrls(itemsRef.current);
      if (navTimerRef.current !== null) clearTimeout(navTimerRef.current);
    };
  }, []);

  const activeModeRef = useRef<'subfolders' | 'flat'>('subfolders');

  const handleBrowseSubfolders = () => {
    activeModeRef.current = 'subfolders';
    folderInputRef.current?.click();
  };

  const handleBrowseFlat = () => {
    activeModeRef.current = 'flat';
    folderInputRef.current?.click();
  };

  const handleFolderSelected = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = event.target.files;
    if (!fileList || fileList.length === 0) return;

    setIsScanning(true);
    try {
      const firstPath = (fileList[0].webkitRelativePath || '').replace(/\\/g, '/');
      const rootName = firstPath.split('/').filter(Boolean)[0] || 'Master Folder';

      const parsed = await parseMasterFolder(
        fileList,
        accessibleAssets,
        globalAssetIds.length ? globalAssetIds : accessibleAssets.map(a => a.id),
        settings.timezone,
        activeModeRef.current
      );

      if (!isMountedRef.current) {
        revokeItemObjectUrls(parsed);
        return;
      }

      revokeItemObjectUrls(itemsRef.current);
      setItems(parsed);
      setMasterFolderName(rootName);
      setRowStates({});

      if (parsed.length === 0) {
        showToast('No video or thumbnail media folders were detected in the selected directory.', 'info');
      } else {
        showToast(`Scanned ${parsed.length} folder${parsed.length === 1 ? '' : 's'} from "${rootName}".`, 'success');
      }
    } catch (error) {
      showError(error, 'Could not scan the selected master folder. Verify permissions and media files.');
    } finally {
      setIsScanning(false);
      event.target.value = '';
    }
  };

  const handleToggleGlobalAsset = (assetId: string) => {
    if (items.length === 0) {
      setGlobalAssetIds(prev =>
        prev.includes(assetId) ? prev.filter(id => id !== assetId) : [...prev, assetId]
      );
      return;
    }

    const allHaveAsset = items.every(item => item.selectedAssetIds.includes(assetId));
    setItems(prev =>
      prev.map(item => ({
        ...item,
        selectedAssetIds: allHaveAsset
          ? item.selectedAssetIds.filter(id => id !== assetId)
          : item.selectedAssetIds.includes(assetId)
            ? item.selectedAssetIds
            : [...item.selectedAssetIds, assetId]
      }))
    );
    setGlobalAssetIds(prev =>
      allHaveAsset
        ? prev.filter(id => id !== assetId)
        : prev.includes(assetId)
          ? prev
          : [...prev, assetId]
    );
  };

  const handleToggleItemAsset = (itemId: string, assetId: string) => {
    setItems(prev =>
      prev.map(item => {
        if (item.id !== itemId) return item;
        const exists = item.selectedAssetIds.includes(assetId);
        return {
          ...item,
          selectedAssetIds: exists
            ? item.selectedAssetIds.filter(id => id !== assetId)
            : [...item.selectedAssetIds, assetId]
        };
      })
    );
  };

  const updateItemField = <K extends keyof BulkFolderItem>(
    itemId: string,
    field: K,
    value: BulkFolderItem[K]
  ) => {
    setItems(prev =>
      prev.map(item => (item.id === itemId ? { ...item, [field]: value } : item))
    );
  };

  const tz = settings.timezone || 'Asia/Dhaka';


  const minDateTime = getMinScheduleLocalString(tz);
  const defaultScheduleTime = minDateTime;

  const handlePublishModeChange = (itemId: string, mode: 'now' | 'schedule') => {
    const freshMin = getMinScheduleLocalString(tz);
    setItems(prev =>
      prev.map(item => {
        if (item.id !== itemId) return item;
        const nextTiming: Record<string, 'now' | 'schedule'> = {};
        const nextTime = mode === 'schedule' && (!item.scheduleTime || item.scheduleTime < freshMin)
          ? freshMin
          : item.scheduleTime;
        const nextTimes: Record<string, string> = { ...(item.times || {}) };
        for (const asset of accessibleAssets) {
          nextTiming[asset.id] = mode;
          if (mode === 'schedule' && (!nextTimes[asset.id] || nextTimes[asset.id] < freshMin)) {
            nextTimes[asset.id] = nextTime || freshMin;
          }
        }
        return {
          ...item,
          publishMode: mode,
          scheduleTime: nextTime,
          timing: nextTiming,
          times: nextTimes
        };
      })
    );
  };

  const handleScheduleTimeChange = (itemId: string, time: string) => {
    setItems(prev =>
      prev.map(item => {
        if (item.id !== itemId) return item;
        const nextTimes: Record<string, string> = {};
        for (const asset of accessibleAssets) {
          nextTimes[asset.id] = time;
        }
        return {
          ...item,
          scheduleTime: time,
          times: nextTimes
        };
      })
    );
  };

  const handleSetAllPublishMode = (mode: 'now' | 'schedule') => {
    const freshMin = getMinScheduleLocalString(tz);
    setItems(prev =>
      prev.map(item => {
        const nextTiming: Record<string, 'now' | 'schedule'> = {};
        const nextTime = mode === 'schedule' && (!item.scheduleTime || item.scheduleTime < freshMin)
          ? freshMin
          : item.scheduleTime;
        const nextTimes: Record<string, string> = { ...(item.times || {}) };
        for (const asset of accessibleAssets) {
          nextTiming[asset.id] = mode;
          if (mode === 'schedule' && (!nextTimes[asset.id] || nextTimes[asset.id] < freshMin)) {
            nextTimes[asset.id] = nextTime || freshMin;
          }
        }
        return {
          ...item,
          publishMode: mode,
          scheduleTime: nextTime,
          timing: nextTiming,
          times: nextTimes
        };
      })
    );
  };

  const handleRemoveItem = (itemId: string) => {
    setItems(prev => {
      const target = prev.find(i => i.id === itemId);
      if (target) revokeItemObjectUrls([target]);
      return prev.filter(i => i.id !== itemId);
    });
  };

  const summary = useMemo(() => {
    let readyCount = 0;
    let missingCount = 0;
    let queuedCount = 0;

    items.forEach(item => {
      const { status } = getItemReadiness(item, accessibleAssets, rowStates[item.id] || 'idle', tz);
      if (status === 'Ready') readyCount += 1;
      else if (status === 'Missing Media' || status === 'Missing Schedule' || status === 'No Destinations') missingCount += 1;
      else if (status === 'Queued') queuedCount += 1;
    });

    return { readyCount, missingCount, queuedCount };
  }, [items, accessibleAssets, rowStates, tz]);

  const handleBatchSave = async (mode: 'queue' | 'draft') => {
    if (!items.length || isSavingBatch) return;

    const candidates = items.filter(item => {
      const currentState = rowStates[item.id] || 'idle';
      if (currentState === 'queued') return false;
      if (mode === 'queue') {
        return getItemReadiness(item, accessibleAssets, currentState, tz).status === 'Ready';
      }
      return currentState !== 'draft';
    });

    if (candidates.length === 0) {
      showToast(
        mode === 'queue'
          ? 'No ready items to queue. Ensure at least one destination is selected and required videos are present.'
          : 'No items available to save as drafts.',
        'error'
      );
      return;
    }

    setIsSavingBatch(true);
    let successCount = 0;
    let failCount = 0;
    let refreshFailed = false;

    try {
      for (const item of candidates) {
        setRowStates(prev => ({ ...prev, [item.id]: 'saving' }));
        try {
          const draft = buildContentDraft(item, accessibleAssets, settings.defaultCategory, tz);
          if (mode === 'queue') {

            await createContent(draft, false, false, true);
            setRowStates(prev => ({ ...prev, [item.id]: 'queued' }));
          } else {
            await saveDraftContent(draft, false, true);
            setRowStates(prev => ({ ...prev, [item.id]: 'draft' }));
          }
          successCount += 1;
        } catch {
          setRowStates(prev => ({ ...prev, [item.id]: 'error' }));
          failCount += 1;
        }
      }

      if (successCount > 0) {
        try { await refreshWorkspace(); }
        catch {
          refreshFailed = true;
        }
      }
    } finally {
      setIsSavingBatch(false);
    }
    if (successCount > 0) {
      if (mode === 'queue') {
        showToast(
          `${successCount} item${successCount === 1 ? '' : 's'} queued successfully${failCount ? ` (${failCount} failed)` : ''}${refreshFailed ? '; reload if the list does not update' : ''}. Redirecting to Publishing Log…`,
          failCount > 0 || refreshFailed ? 'info' : 'success'
        );

        navTimerRef.current = setTimeout(() => setActivePage('library'), 1800);
      } else {
        showToast(
          `Saved ${successCount} draft${successCount === 1 ? '' : 's'}${failCount ? ` (${failCount} failed)` : ''}${refreshFailed ? '; reload to sync the list' : '.'}`,
          failCount > 0 || refreshFailed ? 'info' : 'success'
        );
      }
    } else if (failCount > 0) {
      showToast(`Failed to save ${failCount} item${failCount === 1 ? '' : 's'}.`, 'error');
    }
  };

  return (
    <div className="space-y-5 pb-12">
      
      <input
        ref={folderInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={handleFolderSelected}
        aria-label="Browse Master Folder"
        {...({ webkitdirectory: '', directory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
      />

      
      <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-2xs space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <button
              type="button"
              onClick={() => setActivePage('create')}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back to Create &amp; Queue Video</span>
            </button>
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
                Bulk Video Upload Studio
              </h1>
              {masterFolderName && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200/80 dark:border-indigo-800/80 whitespace-nowrap shrink-0">
                  <FolderOpen className="w-3 h-3 shrink-0" />
                  <span className="truncate max-w-[160px]">{masterFolderName}</span>
                  <span className="text-indigo-400 dark:text-indigo-500">•</span>
                  <span>
                    {items.length}{' '}
                    {items.every(i => i.sourceType === 'flat_item')
                      ? 'Media Items'
                      : items.every(i => i.sourceType === 'subfolder')
                        ? 'Subfolders'
                        : 'Items'}
                  </span>
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Choose a project-folder structure or a single mixed-media folder, review matched media, edit publishing details, and save the batch as drafts or queue it.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleBrowseSubfolders}
              disabled={isScanning || isSavingBatch}
              title="Select a master folder containing subfolders for each content item (1 Subfolder = 1 Content)"
              className="inline-flex items-center gap-2 px-3 py-2 text-xs font-semibold rounded-lg border border-indigo-200 dark:border-indigo-800 bg-indigo-50/70 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 disabled:opacity-50 transition-colors shadow-2xs"
            >
              {isScanning && activeModeRef.current === 'subfolders' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-600" />
              ) : (
                <FolderUp className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
              )}
              <span>{isScanning && activeModeRef.current === 'subfolders' ? 'Scanning…' : 'Browse Subfolders'}</span>
            </button>

            <button
              type="button"
              onClick={handleBrowseFlat}
              disabled={isScanning || isSavingBatch}
              title="Select a single folder with loose video files (grouped by filename stem Z, X, Y)"
              className="inline-flex items-center gap-2 px-3 py-2 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-700/80 disabled:opacity-50 transition-colors shadow-2xs"
            >
              {isScanning && activeModeRef.current === 'flat' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-purple-600" />
              ) : (
                <Film className="w-3.5 h-3.5 text-purple-600 dark:text-purple-400" />
              )}
              <span>{isScanning && activeModeRef.current === 'flat' ? 'Scanning…' : 'Browse Single Folder'}</span>
            </button>

            <button
              type="button"
              onClick={() => handleBatchSave('draft')}
              disabled={items.length === 0 || isScanning || isSavingBatch}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
            >
              <Save className="w-3.5 h-3.5" />
              <span>Save All as Drafts</span>
            </button>

            <button
              type="button"
              onClick={() => handleBatchSave('queue')}
              disabled={items.length === 0 || summary.readyCount === 0 || isScanning || isSavingBatch}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white disabled:opacity-45 disabled:cursor-not-allowed transition-colors shadow-xs"
            >
              {isSavingBatch ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
              <span>
                {isSavingBatch
                  ? 'Saving Batch…'
                  : `Save All to Queue${summary.readyCount > 0 ? ` (${summary.readyCount})` : ''}`}
              </span>
            </button>
          </div>
        </div>

        
        <div className="pt-3 border-t border-slate-100 dark:border-slate-800/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mr-1">
              Global Destinations:
            </span>
            {accessibleAssets.length === 0 ? (
              <span className="text-xs text-amber-600 dark:text-amber-400">
                No accessible social assets configured.
              </span>
            ) : (
              accessibleAssets.map(asset => {
                const selectedCount = items.length === 0
                  ? (globalAssetIds.includes(asset.id) ? 1 : 0)
                  : items.filter(item => item.selectedAssetIds.includes(asset.id)).length;
                const isAllSelected = items.length === 0
                  ? globalAssetIds.includes(asset.id)
                  : selectedCount === items.length;
                const isPartial = items.length > 0 && selectedCount > 0 && selectedCount < items.length;

                return (
                  <button
                    key={asset.id}
                    type="button"
                    onClick={() => handleToggleGlobalAsset(asset.id)}
                    aria-pressed={isAllSelected}
                    title={`Toggle ${asset.name} (${asset.platform}) for all items`}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold border transition-all ${
                      isAllSelected
                        ? 'bg-indigo-600 text-white border-indigo-600 shadow-2xs'
                        : isPartial
                          ? 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border-indigo-300 dark:border-indigo-700'
                          : 'bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600'
                    }`}
                  >
                    <PlatformIcon platform={asset.platform} className="w-3.5 h-3.5" />
                    <span className="max-w-36 truncate">{asset.name}</span>
                    {isAllSelected && <Check className="w-3 h-3 opacity-90" />}
                    {isPartial && (
                      <span className="text-[10px] font-mono px-1 rounded bg-indigo-200/70 dark:bg-indigo-900 text-indigo-800 dark:text-indigo-200">
                        {selectedCount}/{items.length}
                      </span>
                    )}
                  </button>
                );
              })
            )}

            {items.length > 0 && (
              <div className="flex items-center gap-1.5 pl-2 sm:border-l border-slate-200 dark:border-slate-700 text-xs">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Publishing:
                </span>
                <button
                  type="button"
                  onClick={() => handleSetAllPublishMode('now')}
                  className="px-2 py-1 rounded-md text-[11px] font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 transition-colors"
                  title="Set all items to Publish Now"
                >
                  All Publish Now
                </button>
                <button
                  type="button"
                  onClick={() => handleSetAllPublishMode('schedule')}
                  className="px-2 py-1 rounded-md text-[11px] font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 transition-colors"
                  title="Set all items to Schedule"
                >
                  All Schedule
                </button>
              </div>
            )}
          </div>

          {items.length > 0 && (
            <div className="flex items-center gap-3 text-[11px] font-medium text-slate-500 dark:text-slate-400 shrink-0">
              <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                <CheckCircle2 className="w-3.5 h-3.5" />
                {summary.readyCount} Ready
              </span>
              {summary.missingCount > 0 && (
                <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  {summary.missingCount} Incomplete
                </span>
              )}
              {summary.queuedCount > 0 && (
                <span className="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-400">
                  <Sparkles className="w-3.5 h-3.5" />
                  {summary.queuedCount} Queued
                </span>
              )}
            </div>
          )}
        </div>
      </div>

      
      {items.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-5 py-9 sm:px-8 sm:py-11 shadow-2xs">
          <div className="mx-auto max-w-4xl space-y-6">
            <div className="mx-auto w-12 h-12 rounded-xl bg-indigo-50 dark:bg-indigo-950/70 border border-indigo-100 dark:border-indigo-900 flex items-center justify-center text-indigo-600 dark:text-indigo-400">
              <FolderUp className="w-6 h-6" aria-hidden="true" />
            </div>
            <div className="space-y-2">
              <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-indigo-600 dark:text-indigo-400">Batch publishing workspace</p>
              <h2 className="text-xl font-bold tracking-tight text-slate-900 dark:text-white">
                Select a Master Folder to Begin Bulk Upload
              </h2>
              <p className="mx-auto max-w-2xl text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                Choose a root directory containing subfolders of videos and thumbnails. Each subfolder becomes one row in the studio grid, automatically separating <span className="font-semibold text-slate-800 dark:text-slate-100">9:16 / 1:1</span> (Facebook &amp; TikTok) from <span className="font-semibold text-slate-800 dark:text-slate-100">16:9</span> (YouTube).
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-left">
              <div className="rounded-xl bg-slate-50/80 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 p-4 sm:p-5">
                <div className="flex items-center gap-2.5 mb-4">
                  <span className="inline-flex w-7 h-7 items-center justify-center rounded-lg bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 text-xs font-bold">01</span>
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Subfolder projects</h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400">One subfolder becomes one post</p>
                  </div>
                </div>
                <div className="space-y-2.5 text-xs text-slate-600 dark:text-slate-300">
                  <div className="flex items-center gap-2 font-mono font-medium text-slate-800 dark:text-slate-200">
                    <FolderOpen className="w-4 h-4 text-indigo-500" aria-hidden="true" />
                    <span>Master_Campaign/</span>
                  </div>
                  <div className="ml-2 space-y-2 border-l border-slate-300 dark:border-slate-600 pl-4">
                    <div className="flex items-center gap-2">
                      <FolderOpen className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                      <span className="font-mono">Story_01/</span>
                      <span className="text-slate-400">16:9 + 9:16</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <FolderOpen className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                      <span className="font-mono">Story_02/</span>
                      <span className="text-slate-400">16:9 + 9:16</span>
                    </div>
                  </div>
                </div>
                <p className="mt-4 border-t border-slate-200 dark:border-slate-700 pt-3 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                  প্রতিটি সাবফোল্ডার থেকে আলাদা পোস্ট তৈরি হবে।
                </p>
              </div>

              <div className="rounded-xl bg-slate-50/80 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 p-4 sm:p-5">
                <div className="flex items-center gap-2.5 mb-4">
                  <span className="inline-flex w-7 h-7 items-center justify-center rounded-lg bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold">02</span>
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Single media folder</h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400">Files are grouped by matching names</p>
                  </div>
                </div>
                <div className="space-y-2.5 text-xs text-slate-600 dark:text-slate-300">
                  <div className="flex items-center gap-2 font-mono font-medium text-slate-800 dark:text-slate-200">
                    <FolderOpen className="w-4 h-4 text-slate-500" aria-hidden="true" />
                    <span>All_Media/</span>
                  </div>
                  <div className="ml-2 space-y-2 border-l border-slate-300 dark:border-slate-600 pl-4">
                    <div className="flex items-center gap-2"><FileVideo className="w-3.5 h-3.5 text-indigo-500" aria-hidden="true" /><span className="font-mono">Z_16x9.mp4</span><span className="text-slate-400">Z.jpg</span></div>
                    <div className="flex items-center gap-2"><FileVideo className="w-3.5 h-3.5 text-indigo-500" aria-hidden="true" /><span className="font-mono">X.mp4</span><span className="text-slate-400">X.jpg</span></div>
                    <div className="flex items-center gap-2"><FileVideo className="w-3.5 h-3.5 text-indigo-500" aria-hidden="true" /><span className="font-mono">Y_9x16.mp4</span><span className="text-slate-400">Shorts</span></div>
                  </div>
                </div>
                <p className="mt-4 border-t border-slate-200 dark:border-slate-700 pt-3 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                  ভিডিও ও matching thumbnail-এর নাম একই রাখুন।
                </p>
              </div>
            </div>

            <div className="flex flex-wrap justify-center gap-3 pt-2">
              <button
                type="button"
                onClick={handleBrowseSubfolders}
                disabled={isScanning}
                className="inline-flex items-center gap-2 px-4 sm:px-5 py-2.5 text-xs sm:text-sm font-semibold rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm transition-colors disabled:opacity-50"
              >
                {isScanning && activeModeRef.current === 'subfolders' ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <FolderOpen className="w-4 h-4" />
                )}
                <span>Browse Subfolder Master</span>
              </button>

              <button
                type="button"
                onClick={handleBrowseFlat}
                disabled={isScanning}
                className="inline-flex items-center gap-2 px-4 sm:px-5 py-2.5 text-xs sm:text-sm font-semibold rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 shadow-sm transition-colors disabled:opacity-50"
              >
                {isScanning && activeModeRef.current === 'flat' ? (
                  <Loader2 className="w-4 h-4 animate-spin text-purple-500" />
                ) : (
                  <Film className="w-4 h-4 text-purple-500" />
                )}
                <span>Browse Single Media Folder</span>
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div
          tabIndex={0}
          role="region"
          aria-label="Bulk Video Upload Items Directory"
          className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs overflow-auto max-h-[calc(100vh-230px)] focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
        >
          <table className="w-full min-w-[960px] xl:min-w-full border-collapse text-left align-top">
            <caption className="sr-only">Bulk upload items — source content, platform destinations, and publishing schedule</caption>
            <thead className="sticky top-0 z-20 bg-slate-50/95 dark:bg-slate-800/95 backdrop-blur-xs border-b border-slate-200 dark:border-slate-800 shadow-2xs">
              <tr className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                <th scope="col" className="py-3 px-3.5 sm:px-4 w-[12%] min-w-[120px]"># &amp; Source Content</th>
                <th scope="col" className="py-3 px-3.5 sm:px-4 w-[28%] min-w-[240px]">Facebook &amp; TikTok Destination</th>
                <th scope="col" className="py-3 px-3.5 sm:px-4 w-[31%] min-w-[260px]">YouTube Destination</th>
                <th scope="col" className="py-3 px-3.5 sm:px-4 w-[14%] min-w-[155px]">Publishing</th>
                <th scope="col" className="py-3 px-3.5 sm:px-4 w-[15%] min-w-[155px]">Target Destinations &amp; Status</th>
              </tr>
            </thead>
              <tbody className="divide-y divide-slate-200/80 dark:divide-slate-800">
                {items.map((item, index) => {
                  const rowState = rowStates[item.id] || 'idle';
                  const readiness = getItemReadiness(item, accessibleAssets, rowState, tz);
                  const isLocked = rowState === 'saving' || rowState === 'queued';

                  return (
                    <tr
                      key={item.id}
                      className={`transition-colors ${
                        rowState === 'queued'
                          ? 'bg-emerald-50/30 dark:bg-emerald-950/10'
                          : 'hover:bg-slate-50/60 dark:hover:bg-slate-800/30'
                      }`}
                    >
                      
                      <th scope="row" className="p-3 sm:p-4 align-top font-normal">
                        <div className="flex items-start justify-between gap-2">
                          <div className="space-y-1.5 min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="inline-flex items-center justify-center w-5 h-5 rounded-md bg-slate-100 dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-300 font-mono">
                                {index + 1}
                              </span>
                              {item.sourceType === 'flat_item' ? (
                                <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wider bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200/70 dark:border-indigo-800/70">
                                  Media Item
                                </span>
                              ) : (
                                <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wider bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border border-amber-200/70 dark:border-amber-800/70">
                                  Subfolder
                                </span>
                              )}
                            </div>
                            <div>
                              <span
                                className={`inline-flex items-center gap-1.5 max-w-full px-2 py-1 rounded-md text-xs font-mono font-medium border break-all ${
                                  item.sourceType === 'flat_item'
                                    ? 'bg-indigo-50/50 dark:bg-indigo-950/40 text-slate-800 dark:text-slate-200 border-indigo-200/60 dark:border-indigo-800/60'
                                    : 'bg-amber-50/50 dark:bg-amber-950/40 text-slate-800 dark:text-slate-200 border-amber-200/60 dark:border-amber-800/60'
                                }`}
                                title={
                                  item.sourceType === 'flat_item'
                                    ? `Media Item: ${item.itemName || item.folderName} (Source Folder: ${item.parentFolder || masterFolderName})`
                                    : `Source Subfolder: ${item.subfolderName || item.folderName}`
                                }
                              >
                                {item.sourceType === 'flat_item' ? (
                                  <Film className="w-3.5 h-3.5 shrink-0 text-indigo-500 dark:text-indigo-400" />
                                ) : (
                                  <FolderOpen className="w-3.5 h-3.5 shrink-0 text-amber-500 dark:text-amber-400" />
                                )}
                                <span className="truncate max-w-[100px] xl:max-w-[150px] font-semibold">
                                  {item.itemName || item.folderName}
                                </span>
                              </span>
                              {item.parentFolder && (
                                <p className="text-[10px] text-slate-400 dark:text-slate-500 truncate mt-0.5" title={`In folder: ${item.parentFolder}`}>
                                  in <span className="font-medium text-slate-500 dark:text-slate-400">{item.parentFolder}</span>
                                </p>
                              )}
                            </div>
                          </div>
                          {!isLocked && (
                            <button
                              type="button"
                              onClick={() => handleRemoveItem(item.id)}
                              title={`Remove ${item.itemName || item.folderName} from batch`}
                              aria-label={`Remove ${item.itemName || item.folderName} from batch`}
                              className="p-1 rounded-md text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </th>

                      
                      <td className="p-3 sm:p-4 align-top space-y-3">
                        <div className="flex items-start gap-3">
                          <ThumbnailCell
                            url={item.verticalThumbUrl}
                            fileName={item.verticalThumb?.name}
                            alt={`${item.folderName} vertical thumbnail`}
                            onPreview={(url, label) => setPreviewModal({ url, label })}
                          />
                          <div className="min-w-0 flex-1 space-y-1.5">
                            {item.verticalVideo ? (
                              <div className="flex flex-col gap-1.5">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span
                                    className={`inline-flex items-center gap-1 max-w-full px-2 py-0.5 rounded-md text-[11px] font-medium border ${
                                      item.verticalWarning
                                        ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-200 border-amber-300 dark:border-amber-700'
                                        : 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200/80 dark:border-emerald-800/80'
                                    }`}
                                    title={item.verticalVideo.name}
                                  >
                                    <FileVideo className="w-3 h-3 shrink-0" />
                                    <span className="truncate max-w-[140px] sm:max-w-[180px] xl:max-w-[240px]">{item.verticalVideo.name}</span>
                                  </span>
                                  <span
                                    className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold border ${
                                      item.verticalWarning
                                        ? 'bg-amber-100 dark:bg-amber-900/60 text-amber-800 dark:text-amber-200 border-amber-300 dark:border-amber-700'
                                        : 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200/70 dark:border-indigo-800/70'
                                    }`}
                                  >
                                    {item.verticalAspect || '16:9'}
                                  </span>
                                </div>
                                {item.verticalWarning && (
                                  <div className="flex items-center gap-1 text-[10px] text-amber-600 dark:text-amber-400 font-medium">
                                    <AlertTriangle className="w-3 h-3 shrink-0 text-amber-500" />
                                    <span>{item.verticalWarning}</span>
                                  </div>
                                )}
                              </div>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800/70">
                                <AlertTriangle className="w-3 h-3 shrink-0" />
                                <span>Missing 9:16 / 1:1 video</span>
                              </span>
                            )}
                            {item.verticalThumb && (
                              <div className="space-y-0.5">
                                <p className="text-[10px] text-slate-400 dark:text-slate-500 truncate" title={item.verticalThumb.name}>
                                  Thumb: {item.verticalThumb.name}
                                </p>
                                {item.verticalThumbWarning && (
                                  <p className="flex items-center gap-1 text-[10px] text-amber-600 dark:text-amber-400 font-medium">
                                    <AlertTriangle className="w-2.5 h-2.5 shrink-0 text-amber-500" />
                                    <span>{item.verticalThumbWarning}</span>
                                  </p>
                                )}
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="space-y-2">
                          <div>
                            <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                              FB / TikTok Caption
                            </label>
                            <textarea
                              rows={2}
                              disabled={isLocked}
                              value={item.caption}
                              onChange={e => updateItemField(item.id, 'caption', e.target.value)}
                              placeholder="Write caption for Facebook & TikTok..."
                              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500 disabled:opacity-60"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                              First Comment (FB / TikTok)
                            </label>
                            <textarea
                              rows={2}
                              disabled={isLocked}
                              value={item.firstComment}
                              onChange={e => updateItemField(item.id, 'firstComment', e.target.value)}
                              placeholder="Optional first comment..."
                              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500 disabled:opacity-60"
                            />
                          </div>
                        </div>
                      </td>

                      
                      <td className="p-3 sm:p-4 align-top space-y-3">
                        <div className="flex items-start gap-3">
                          <ThumbnailCell
                            url={item.youtubeThumbUrl}
                            fileName={item.youtubeThumb?.name}
                            alt={`${item.folderName} YouTube thumbnail`}
                            onPreview={(url, label) => setPreviewModal({ url, label })}
                          />
                          <div className="min-w-0 flex-1 space-y-1.5">
                            {item.youtubeVideo ? (
                              <div className="flex flex-col gap-1.5">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span
                                    className={`inline-flex items-center gap-1 max-w-full px-2 py-0.5 rounded-md text-[11px] font-medium border ${
                                      item.youtubeWarning
                                        ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-200 border-amber-300 dark:border-amber-700'
                                        : item.isYoutubeShorts
                                          ? 'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border-rose-200/80 dark:border-rose-800/80'
                                          : 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200/80 dark:border-emerald-800/80'
                                    }`}
                                    title={item.youtubeVideo.name}
                                  >
                                    <FileVideo className="w-3 h-3 shrink-0" />
                                    <span className="truncate max-w-[140px] sm:max-w-[180px] xl:max-w-[240px]">{item.youtubeVideo.name}</span>
                                  </span>
                                  <span
                                    className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold border ${
                                      item.youtubeWarning
                                        ? 'bg-amber-100 dark:bg-amber-900/60 text-amber-800 dark:text-amber-200 border-amber-300 dark:border-amber-700'
                                        : item.isYoutubeShorts
                                          ? 'bg-rose-100 dark:bg-rose-900/60 text-rose-800 dark:text-rose-200 border-rose-300 dark:border-rose-700'
                                          : 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border border-rose-200/70 dark:border-rose-800/70'
                                    }`}
                                  >
                                    {item.youtubeAspect || '16:9'}
                                  </span>
                                </div>
                                {item.youtubeWarning && (
                                  <div className="flex items-center gap-1 text-[10px] text-amber-600 dark:text-amber-400 font-medium">
                                    <AlertTriangle className="w-3 h-3 shrink-0 text-amber-500" />
                                    <span>{item.youtubeWarning}</span>
                                  </div>
                                )}
                              </div>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800/70">
                                <AlertTriangle className="w-3 h-3 shrink-0" />
                                <span>Missing video</span>
                              </span>
                            )}
                            {item.youtubeThumb && (
                              <div className="space-y-0.5">
                                <p className="text-[10px] text-slate-400 dark:text-slate-500 truncate" title={item.youtubeThumb.name}>
                                  Thumb: {item.youtubeThumb.name}
                                </p>
                                {item.youtubeThumbWarning && (
                                  <p className="flex items-center gap-1 text-[10px] text-amber-600 dark:text-amber-400 font-medium">
                                    <AlertTriangle className="w-2.5 h-2.5 shrink-0 text-amber-500" />
                                    <span>{item.youtubeThumbWarning}</span>
                                  </p>
                                )}
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="space-y-2">
                          <div>
                            <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                              YouTube Title
                            </label>
                            <input
                              type="text"
                              disabled={isLocked}
                              value={item.ytTitle}
                              onChange={e => updateItemField(item.id, 'ytTitle', e.target.value)}
                              placeholder="YouTube video title..."
                              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500 disabled:opacity-60"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                              YouTube Description
                            </label>
                            <textarea
                              rows={2}
                              disabled={isLocked}
                              value={item.ytDesc}
                              onChange={e => updateItemField(item.id, 'ytDesc', e.target.value)}
                              placeholder="YouTube video description..."
                              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500 disabled:opacity-60"
                            />
                          </div>
                          <div className="grid grid-cols-1 gap-2">
                            <div>
                              <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                                YouTube Tags
                              </label>
                              <input
                                type="text"
                                disabled={isLocked}
                                value={item.ytTags}
                                onChange={e => updateItemField(item.id, 'ytTags', e.target.value)}
                                placeholder="tag1, tag2, tag3..."
                                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500 disabled:opacity-60"
                              />
                            </div>
                            <div>
                              <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                                YouTube First Comment
                              </label>
                              <textarea
                                rows={2}
                                disabled={isLocked}
                                value={item.ytFirstComment}
                                onChange={e => updateItemField(item.id, 'ytFirstComment', e.target.value)}
                                placeholder="Optional pinned/first comment..."
                                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500 disabled:opacity-60"
                              />
                            </div>
                          </div>
                        </div>
                      </td>

                      
                      <td className="p-3 sm:p-4 align-top space-y-3">
                        <div>
                          <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                            Publishing Option
                          </label>
                          <select
                            disabled={isLocked}
                            value={item.publishMode || 'now'}
                            onChange={e =>
                              handlePublishModeChange(item.id, e.target.value as 'now' | 'schedule')
                            }
                            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 px-2.5 py-1.5 text-xs font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500 disabled:opacity-60"
                          >
                            <option value="now">Publish Now</option>
                            <option value="schedule">Schedule</option>
                          </select>
                        </div>

                        {item.publishMode === 'schedule' ? (
                          <div className="space-y-1">
                            <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1">
                              <Calendar className="w-3 h-3 text-indigo-500" />
                              <span>Schedule Date &amp; Time</span>
                            </label>
                            <input
                              type="datetime-local"
                              disabled={isLocked}
                              min={minDateTime}
                              value={item.scheduleTime || defaultScheduleTime}
                              onChange={e => handleScheduleTimeChange(item.id, e.target.value)}
                              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 px-2 py-1.5 text-xs font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500 disabled:opacity-60"
                            />
                            <p className={`text-[10px] font-medium ${
                              (item.scheduleTime || defaultScheduleTime) < minDateTime
                                ? 'text-rose-600 dark:text-rose-400'
                                : 'text-indigo-600 dark:text-indigo-400'
                            }`}>
                              {(item.scheduleTime || defaultScheduleTime) < minDateTime
                                ? `Minimum ${MIN_SCHEDULE_GAP_MINUTES} min gap (${minDateTime.replace('T', ' ')}+)`
                                : `Min ${MIN_SCHEDULE_GAP_MINUTES}m gap · YT/FB cloud-push, IG/TT local queue`}
                            </p>
                          </div>
                        ) : (
                          <div className="pt-1">
                            <span className="inline-flex items-center gap-1 text-[11px] text-emerald-600 dark:text-emerald-400 font-medium">
                              <Clock className="w-3.5 h-3.5 shrink-0" />
                              <span>Publish immediately on queue</span>
                            </span>
                          </div>
                        )}
                      </td>

                      
                      <td className="p-3 sm:p-4 align-top space-y-3">
                        
                        <div>
                          {readiness.status === 'Ready' && (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              Ready
                            </span>
                          )}
                          {readiness.status === 'Queued' && (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
                              <Check className="w-3.5 h-3.5" />
                              Queued
                            </span>
                          )}
                          {readiness.status === 'Draft Saved' && (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
                              <Save className="w-3.5 h-3.5" />
                              Draft Saved
                            </span>
                          )}
                          {readiness.status === 'Saving' && (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800">
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              Saving…
                            </span>
                          )}
                          {readiness.status === 'Error' && (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800">
                              <AlertTriangle className="w-3.5 h-3.5" />
                              Save Failed
                            </span>
                          )}
                          {readiness.status === 'Missing Media' && (
                            <span
                              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800"
                              title={`Missing video for: ${readiness.missingAssets.map(a => a.name).join(', ')}`}
                            >
                              <AlertTriangle className="w-3.5 h-3.5" />
                              Missing Media
                            </span>
                          )}
                          {readiness.status === 'Missing Schedule' && (
                            <span
                              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800"
                              title="Choose a future schedule time before adding this item to the queue."
                            >
                              <Calendar className="w-3.5 h-3.5" />
                              Missing Schedule
                            </span>
                          )}
                          {readiness.status === 'No Destinations' && (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border border-slate-200 dark:border-slate-700">
                              No Destinations
                            </span>
                          )}
                        </div>

                        
                        <div className="space-y-1.5">
                          <span className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                            Destinations ({item.selectedAssetIds.length})
                          </span>
                          <div className="flex flex-wrap gap-1.5">
                            {accessibleAssets.map(asset => {
                              const active = item.selectedAssetIds.includes(asset.id);
                              return (
                                <button
                                  key={asset.id}
                                  type="button"
                                  disabled={isLocked}
                                  onClick={() => handleToggleItemAsset(item.id, asset.id)}
                                  aria-pressed={active}
                                  title={`${active ? 'Remove' : 'Add'} ${asset.name} (${asset.platform})`}
                                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium border transition-colors disabled:opacity-60 ${
                                    active
                                      ? 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800'
                                      : 'bg-white dark:bg-slate-800/50 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600'
                                  }`}
                                >
                                  <PlatformIcon platform={asset.platform} className="w-3 h-3" />
                                  <span className="max-w-[110px] truncate">{asset.name}</span>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
        </div>
      )}

      
      {previewModal && (
        <ThumbnailLightboxModal
          previewModal={previewModal}
          onClose={() => setPreviewModal(null)}
        />
      )}
    </div>
  );
};

export default BulkUploadPage;
