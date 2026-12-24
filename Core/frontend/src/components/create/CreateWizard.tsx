import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useApp } from '../../context/AppContext';
import { canAccessPage, canSaveDraft, hasMinRole } from '../../lib/rbac';
import {
  MIN_SCHEDULE_GAP_MINUTES,
  getMaxFacebookScheduleLocalString,
  getMinScheduleLocalString
} from '../../lib/dateTime';
import { classifyMediaAspect, describeMissingVideoDestinations, getMissingVideoDestinations, hasPortraitThumbnailForLandscapeVideo, hasVideoForPlatform } from '../../lib/mediaRouting';
import { PlatformIcon } from '../PlatformIcon';
import {
  ContentCategory,
  PlatformType,
  ContentDraft,
  DraftMediaVariant,
  StoredMediaVariant,
  MediaAspect,
  MediaKind
} from '../../types';
import {
  Upload,
  Link2,
  FileVideo,
  Image as ImageIcon,
  Check,
  ChevronRight,
  ChevronLeft,
  Send,
  Save,
  Tag,
  MessageSquare,
  Layers,
  Sparkles,
  Copy,
  Clock,
  Cloud
} from 'lucide-react';

const MediaAspectPreview: React.FC<{
  file?: File;
  kind: 'video' | 'image';
  aspectRatio: '9:16' | '16:9' | '1:1';
  label: string;
}> = ({ file, kind, aspectRatio, label }) => {
  const [objectUrl, setObjectUrl] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!file) {
      setObjectUrl(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setObjectUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  if (!file || !objectUrl) return null;

  return (
    <div className="mt-2.5 p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/40 space-y-2">
      <div className="flex items-center justify-between text-[11px]">
        <span className="font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
          <Sparkles className="w-3.5 h-3.5 text-indigo-500" />
          <span>{label} Preview</span>
        </span>
        <span className="px-2 py-0.5 rounded font-mono font-bold text-[10px] bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
          Aspect Ratio: {aspectRatio}
        </span>
      </div>
      <div className={`mx-auto rounded overflow-hidden bg-black flex items-center justify-center border border-slate-200 dark:border-slate-800 ${
        aspectRatio === '9:16' ? 'aspect-[9/16] max-h-56' : aspectRatio === '16:9' ? 'aspect-[16/9] max-h-44 w-full' : 'aspect-square max-h-48'
      }`}>
        {kind === 'video' ? (
          <video src={objectUrl} controls className="w-full h-full object-contain" />
        ) : (
          <img src={objectUrl} alt={file.name} className="w-full h-full object-contain" />
        )}
      </div>
    </div>
  );
};

const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.mkv', '.avi', '.webm']);
const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp']);

const detectMediaKind = (file: File): MediaKind | null => {
  if (file.type.startsWith('video/')) return 'video';
  if (file.type.startsWith('image/')) return 'thumbnail';
  const dotIdx = file.name.lastIndexOf('.');
  if (dotIdx >= 0) {
    const ext = file.name.slice(dotIdx).toLowerCase();
    if (VIDEO_EXTENSIONS.has(ext)) return 'video';
    if (IMAGE_EXTENSIONS.has(ext)) return 'thumbnail';
  }
  return null;
};

export const CreateWizard: React.FC = () => {
  const {
    accessibleAssets,
    createContent,
    saveDraftContent,
    editingDraft,
    pendingCalendarSchedule,
    setPendingCalendarSchedule,
    setActivePage,
    showToast,
    showError,
    settings,
    currentUser
  } = useApp();

  const [currentStep, setCurrentStep] = useState<number>(0);
  const [calendarScheduleTime, setCalendarScheduleTime] = useState<string | null>(
    editingDraft ? null : pendingCalendarSchedule
  );
  const [folderScanning, setFolderScanning] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [scheduleClockMs, setScheduleClockMs] = useState(() => Date.now());
  const folderInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (pendingCalendarSchedule) setPendingCalendarSchedule(null);
  }, [pendingCalendarSchedule, setPendingCalendarSchedule]);

  useEffect(() => {
    if (currentStep !== 2) return;
    setScheduleClockMs(Date.now());
    const id = window.setInterval(() => setScheduleClockMs(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, [currentStep]);

  const classifyAspect = (width: number, height: number): MediaAspect | null => {
    return classifyMediaAspect(width, height);
  };

  const describeVideoAspect = (dimensions: { width: number; height: number }): string => {
    const aspect = classifyAspect(dimensions.width, dimensions.height);
    if (aspect === 'portrait') return '9:16';
    if (aspect === 'square') return '1:1';
    if (aspect === 'landscape') return '16:9';
    return `${(dimensions.width / dimensions.height).toFixed(2)}:1`;
  };

  const scanFolder = async (files: FileList | null) => {
    if (!files?.length) return;
    setFolderScanning(true);
    try {
      const fileList = Array.from(files);
      const scanned: Array<DraftMediaVariant | null> = new Array(fileList.length).fill(null);
      let nextIndex = 0;

      const probe = async (file: File): Promise<DraftMediaVariant | null> => {
        const kind = detectMediaKind(file);
        if (!kind) return null;
        const objectUrl = URL.createObjectURL(file);
        try {
          const dimensions = await new Promise<{ width: number; height: number }>((resolve, reject) => {
            let timeoutId = 0;
            let settled = false;
            const mediaElement: { current: HTMLImageElement | HTMLVideoElement | null } = { current: null };
            const cleanup = () => {
              window.clearTimeout(timeoutId);
              if (mediaElement.current instanceof HTMLVideoElement) {
                mediaElement.current.onloadedmetadata = null;
                mediaElement.current.onerror = null;
                mediaElement.current.pause();
                mediaElement.current.removeAttribute('src');
                mediaElement.current.load();
              } else if (mediaElement.current instanceof HTMLImageElement) {
                mediaElement.current.onload = null;
                mediaElement.current.onerror = null;
                mediaElement.current.removeAttribute('src');
              }
            };
            const fail = (error: Error) => {
              if (settled) return;
              settled = true;
              cleanup();
              reject(error);
            };
            timeoutId = window.setTimeout(() => fail(new Error('Media metadata read timed out.')), 8000);
            if (kind === 'thumbnail') {
              const image = new Image();
              mediaElement.current = image;
              image.onload = () => {
                if (settled) return;
                settled = true;
                const size = { width: image.naturalWidth, height: image.naturalHeight };
                cleanup();
                resolve(size);
              };
              image.onerror = () => fail(new Error('Image metadata could not be read.'));
              image.src = objectUrl!;
            } else {
              const video = document.createElement('video');
              mediaElement.current = video;
              video.preload = 'metadata';
              video.muted = true;
              video.onloadedmetadata = () => {
                if (settled) return;
                settled = true;
                const size = { width: video.videoWidth, height: video.videoHeight };
                cleanup();
                resolve(size);
              };
              video.onerror = () => fail(new Error('Video metadata could not be read.'));
              video.src = objectUrl!;
            }
          });
          if (dimensions.width <= 0 || dimensions.height <= 0) return null;
          const aspectRatio = classifyAspect(dimensions.width, dimensions.height);
          return aspectRatio ? { file, mediaKind: kind, aspectRatio, ...dimensions } : null;
        } catch (err) {
          console.error('Failed to probe media file:', file.name, err);
          return null;
        }
        finally { URL.revokeObjectURL(objectUrl); }
      };

      const worker = async () => {
        while (true) {
          const index = nextIndex++;
          if (index >= fileList.length) return;
          scanned[index] = await probe(fileList[index]);
        }
      };
      await Promise.all(Array.from({ length: Math.min(4, fileList.length) }, () => worker()));
      const found = scanned.filter((variant): variant is DraftMediaVariant => variant !== null);
      if (!found.some(item => item.mediaKind === 'video')) throw new Error('এই ফোল্ডারে মাপ শনাক্ত করা যায় এমন কোনো ভিডিও নেই।');
      setDraft(prev => ({ ...prev, sourcePath: files[0]?.webkitRelativePath.split('/')[0] || prev.sourcePath,
        mediaVariants: found, existingMediaVariants: [], mediaSelections: {} }));
      showToast(`${found.length}টি ভিডিও/থাম্বনেইল aspect ratio অনুযায়ী শনাক্ত হয়েছে।`, 'success');
    } catch (error) {
      showError(error, 'Could not scan this folder. Check that it contains readable video files and retry.');
    } finally { setFolderScanning(false); }
  };


  const [draft, setDraft] = useState<ContentDraft>(() => {
    if (editingDraft) return editingDraft;

    const defaultSelectedAssetIds = accessibleAssets.map(a => a.id);
    const initialCaptions: Record<string, string> = {};
    const initialFirstComments: Record<string, string> = {};
    const initialYtMeta: Record<string, { title: string; desc: string; tags: string; firstComment?: string }> = {};

    accessibleAssets.forEach(a => {
      if (a.platform === 'Facebook' || a.platform === 'TikTok' || a.platform === 'Instagram') {
        initialCaptions[a.id] = '';
        initialFirstComments[a.id] = '';
      }
      if (a.platform === 'YouTube') {
        initialYtMeta[a.id] = {
          title: '',
          desc: '',
          tags: '',
          firstComment: ''
        };
      }
    });

    return {
      type: settings.defaultCategory,
      sourcePath: '',
      sourceUrl: '',
      verticalFileName: '',
      verticalThumbName: '',
      youtubeFileName: '',
      youtubeThumbName: '',
      selectedAssetIds: defaultSelectedAssetIds,
      assetCaptions: initialCaptions,
      assetFirstComments: initialFirstComments,
      ytMetadata: initialYtMeta,
      assetTiming: Object.fromEntries(accessibleAssets.map(asset => [
        asset.id, (calendarScheduleTime || asset.platform === 'YouTube') ? 'schedule' : 'now'
      ])),
      assetTimes: (() => {
        if (calendarScheduleTime) {
          return Object.fromEntries(accessibleAssets.map(asset => [asset.id, calendarScheduleTime]));
        }
        const initialMinTime = getMinScheduleLocalString(settings.timezone || 'Asia/Dhaka');
        return Object.fromEntries(accessibleAssets.map(asset => [asset.id, initialMinTime]));
      })()
    };
  });

  const isSocialPlatform = (platform: PlatformType) =>
    platform === 'Facebook' || platform === 'TikTok' || platform === 'Instagram';


  const socialAssets = useMemo(
    () => accessibleAssets.filter(a => isSocialPlatform(a.platform) && draft.selectedAssetIds.includes(a.id)),
    [accessibleAssets, draft.selectedAssetIds]
  );
  const [activeSocialAssetId, setActiveSocialAssetId] = useState<string>(
    socialAssets[0]?.id || ''
  );
  const [syncAllSocial, setSyncAllSocial] = useState<boolean>(() => {
    if (!editingDraft) return true;
    const editedSocialIds = accessibleAssets
      .filter(a => isSocialPlatform(a.platform) && (editingDraft.selectedAssetIds || []).includes(a.id))
      .map(a => a.id);
    if (editedSocialIds.length <= 1) return true;
    const captions = new Set(editedSocialIds.map(id => editingDraft.assetCaptions?.[id] || ''));
    const comments = new Set(editedSocialIds.map(id => editingDraft.assetFirstComments?.[id] || ''));
    return captions.size <= 1 && comments.size <= 1;
  });

  useEffect(() => {
    if (!editingDraft) {
      setSyncAllSocial(true);
    }
  }, [editingDraft]);

  const appendHashtagToken = (current: string, tag: string): string => {
    const trimmed = current.trim();
    const tokens = trimmed ? trimmed.split(/\s+/) : [];
    if (tokens.includes(tag)) return current;
    return trimmed ? `${current.trimEnd()} ${tag}` : tag;
  };

  const updateSocialCaption = (val: string) => {
    setDraft(prev => {
      if (!activeSocialAssetId) return prev;
      if (syncAllSocial) {
        const nextCaptions = { ...(prev.assetCaptions || {}) };
        accessibleAssets
          .filter(a => isSocialPlatform(a.platform) && prev.selectedAssetIds.includes(a.id))
          .forEach(sa => {
            nextCaptions[sa.id] = val;
          });
        return { ...prev, assetCaptions: nextCaptions };
      }
      return {
        ...prev,
        assetCaptions: {
          ...(prev.assetCaptions || {}),
          [activeSocialAssetId]: val
        }
      };
    });
  };

  const appendSocialHashtag = (tag: string) => {
    setDraft(prev => {
      if (!activeSocialAssetId) return prev;
      const activeCurrent = prev.assetCaptions?.[activeSocialAssetId] || '';
      const activeNext = appendHashtagToken(activeCurrent, tag);
      if (syncAllSocial) {
        const nextCaptions = { ...(prev.assetCaptions || {}) };
        accessibleAssets
          .filter(a => isSocialPlatform(a.platform) && prev.selectedAssetIds.includes(a.id))
          .forEach(sa => {
            nextCaptions[sa.id] = activeNext;
          });
        return { ...prev, assetCaptions: nextCaptions };
      }
      return {
        ...prev,
        assetCaptions: {
          ...(prev.assetCaptions || {}),
          [activeSocialAssetId]: activeNext
        }
      };
    });
  };

  const updateSocialFirstComment = (val: string) => {
    setDraft(prev => {
      if (!activeSocialAssetId) return prev;
      if (syncAllSocial) {
        const nextComments = { ...(prev.assetFirstComments || {}) };
        accessibleAssets
          .filter(a => isSocialPlatform(a.platform) && prev.selectedAssetIds.includes(a.id))
          .forEach(sa => {
            nextComments[sa.id] = val;
          });
        return { ...prev, assetFirstComments: nextComments };
      }
      return {
        ...prev,
        assetFirstComments: {
          ...(prev.assetFirstComments || {}),
          [activeSocialAssetId]: val
        }
      };
    });
  };

  const copyActiveToAllSocial = () => {
    setDraft(prev => {
      if (!activeSocialAssetId) return prev;
      const currentCaption = prev.assetCaptions?.[activeSocialAssetId] || '';
      const currentComment = prev.assetFirstComments?.[activeSocialAssetId] || '';
      const nextCaptions = { ...(prev.assetCaptions || {}) };
      const nextComments = { ...(prev.assetFirstComments || {}) };
      accessibleAssets
        .filter(a => isSocialPlatform(a.platform) && prev.selectedAssetIds.includes(a.id))
        .forEach(sa => {
          nextCaptions[sa.id] = currentCaption;
          nextComments[sa.id] = currentComment;
        });
      return {
        ...prev,
        assetCaptions: nextCaptions,
        assetFirstComments: nextComments
      };
    });
  };


  const ytAssets = useMemo(
    () => accessibleAssets.filter(a => a.platform === 'YouTube' && draft.selectedAssetIds.includes(a.id)),
    [accessibleAssets, draft.selectedAssetIds]
  );
  const [activeYtAssetId, setActiveYtAssetId] = useState<string>(
    ytAssets[0]?.id || ''
  );
  const [syncAllYt, setSyncAllYt] = useState<boolean>(() => {
    if (!editingDraft) return true;
    const editedYoutubeIds = accessibleAssets
      .filter(asset => asset.platform === 'YouTube' && (editingDraft.selectedAssetIds || []).includes(asset.id))
      .map(asset => asset.id);
    if (editedYoutubeIds.length <= 1) return true;
    const metadata = new Set(editedYoutubeIds.map(id => {
      const value = editingDraft.ytMetadata?.[id] || { title: '', desc: '', tags: '', firstComment: '' };
      return JSON.stringify({
        title: value.title || '',
        desc: value.desc || '',
        tags: value.tags || '',
        firstComment: value.firstComment || ''
      });
    }));
    return metadata.size <= 1;
  });

  useEffect(() => {
    if (!editingDraft) setSyncAllYt(true);
  }, [editingDraft]);

  useEffect(() => {
    if (socialAssets.length === 0) {
      if (activeSocialAssetId) setActiveSocialAssetId('');
    } else if (!activeSocialAssetId || !socialAssets.some(a => a.id === activeSocialAssetId)) {
      setActiveSocialAssetId(socialAssets[0].id);
    }
  }, [socialAssets, activeSocialAssetId]);

  useEffect(() => {
    if (ytAssets.length === 0) {
      if (activeYtAssetId) setActiveYtAssetId('');
    } else if (!activeYtAssetId || !ytAssets.some(a => a.id === activeYtAssetId)) {
      setActiveYtAssetId(ytAssets[0].id);
    }
  }, [ytAssets, activeYtAssetId]);


  const steps = [
    { label: 'Content Source & Media', desc: 'Category, paths & platform videos' },
    { label: 'Captions, Title & SEO', desc: 'Asset-specific text, tags & hashtags' },
    { label: 'Destinations & Schedule', desc: 'Set timing for the local queue' }
  ].filter((_, index) => !(calendarScheduleTime && index === 2));


  const keywordSuggestions = [
    'বাংলাদেশ',
    'সর্বশেষ খবর',
    'ব্রেকিং নিউজ',
    'রাজনীতি',
    'অর্থনীতি',
    'খেলাধুলা',
    'আন্তর্জাতিক',
    'বিনোদন',
    'ঢাকা',
    'চট্টগ্রাম',
    'news',
    'bangladesh',
    'trending',
    'viral',
    'live',
    'update',
    String(new Date().getFullYear())
  ];

  const currentYtMeta = draft.ytMetadata?.[activeYtAssetId] || {
    title: '',
    desc: '',
    tags: '',
    firstComment: ''
  };

  const currentTagsList = currentYtMeta.tags
    ? currentYtMeta.tags.split(',').map(t => t.trim()).filter(Boolean)
    : [];

  const updateActiveYtMeta = (
    updater: (cur: { title: string; desc: string; tags: string; firstComment?: string }) => {
      title: string;
      desc: string;
      tags: string;
      firstComment?: string;
    }
  ) => {
    setDraft(prev => {
      if (!activeYtAssetId) return prev;
      const cur = prev.ytMetadata?.[activeYtAssetId] || {
        title: '',
        desc: '',
        tags: '',
        firstComment: ''
      };
      const updated = updater(cur);
      const nextMetadata = { ...(prev.ytMetadata || {}) };
      const targets = syncAllYt
        ? accessibleAssets.filter(asset => asset.platform === 'YouTube' && prev.selectedAssetIds.includes(asset.id))
        : accessibleAssets.filter(asset => asset.id === activeYtAssetId);
      targets.forEach(asset => {
        nextMetadata[asset.id] = { ...updated };
      });
      return {
        ...prev,
        ytMetadata: nextMetadata
      };
    });
  };

  const copyActiveYtToAll = () => {
    setDraft(prev => {
      if (!activeYtAssetId) return prev;
      const current = prev.ytMetadata?.[activeYtAssetId] || {
        title: '',
        desc: '',
        tags: '',
        firstComment: ''
      };
      const nextMetadata = { ...(prev.ytMetadata || {}) };
      accessibleAssets
        .filter(asset => asset.platform === 'YouTube' && prev.selectedAssetIds.includes(asset.id))
        .forEach(asset => {
          nextMetadata[asset.id] = { ...current };
        });
      return { ...prev, ytMetadata: nextMetadata };
    });
  };

  const handleToggleTag = (kw: string) => {
    updateActiveYtMeta(cur => {
      const existingTags = cur.tags
        ? cur.tags.split(',').map(t => t.trim()).filter(Boolean)
        : [];
      const nextTags = existingTags.includes(kw)
        ? existingTags.filter(t => t !== kw)
        : [...existingTags, kw];
      return {
        ...cur,
        tags: nextTags.join(', ')
      };
    });
  };

  const handleToggleAsset = (assetId: string) => {
    setDraft(prev => {
      const exists = prev.selectedAssetIds.includes(assetId);
      const nextIds = exists
        ? prev.selectedAssetIds.filter(id => id !== assetId)
        : [...prev.selectedAssetIds, assetId];
      return {
        ...prev,
        selectedAssetIds: nextIds
      };
    });
  };

  const handleSelectAllAssets = () => {
    setDraft(prev => ({
      ...prev,
      selectedAssetIds: accessibleAssets.map(a => a.id)
    }));
  };

  const handleClearAssets = () => {
    setDraft(prev => ({
      ...prev,
      selectedAssetIds: []
    }));
  };

  const handleFileUpload = async (
    field: 'verticalFileName' | 'verticalThumbName' | 'youtubeFileName' | 'youtubeThumbName',
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    if (file) {
      const fileField = field.replace('Name', '') as 'verticalFile' | 'verticalThumb' | 'youtubeFile' | 'youtubeThumb';
      if (field === 'verticalFileName' || field === 'youtubeFileName') {
        if (detectMediaKind(file) !== 'video') {
          showToast('Please select a supported video file (.mp4, .mov, .mkv, .avi, .webm).', 'error');
          e.target.value = '';
          return;
        }
        const objectUrl = URL.createObjectURL(file);
        try {
          const dimensions = await new Promise<{ width: number; height: number }>((resolve, reject) => {
            let timeoutId = 0;
            let settled = false;
            const video = document.createElement('video');
            video.preload = 'metadata';
            video.muted = true;
            const cleanup = () => {
              window.clearTimeout(timeoutId);
              video.onloadedmetadata = null;
              video.onerror = null;
              video.pause();
              video.removeAttribute('src');
              video.load();
            };
            const fail = (error: Error) => {
              if (settled) return;
              settled = true;
              cleanup();
              reject(error);
            };
            timeoutId = window.setTimeout(() => fail(new Error('Video metadata read timed out.')), 8000);
            video.onloadedmetadata = () => {
              if (settled) return;
              settled = true;
              const size = { width: video.videoWidth, height: video.videoHeight };
              cleanup();
              resolve(size);
            };
            video.onerror = () => fail(new Error('Video metadata could not be read.'));
            video.src = objectUrl;
          });
          setDraft(prev => ({
            ...prev,
            [field]: file.name,
            [fileField]: file,
            ...(field === 'verticalFileName'
              ? { verticalVideoDimensions: dimensions }
              : { youtubeVideoDimensions: dimensions })
          }));
        } catch (error) {
          console.error('Failed to read selected video dimensions:', error);
          setDraft(prev => ({
            ...prev,
            [field]: file.name,
            [fileField]: file,
            ...(field === 'verticalFileName'
              ? { verticalVideoDimensions: null }
              : { youtubeVideoDimensions: null })
          }));
          if (field === 'verticalFileName') {
            showError(error, 'The video is selected, but its dimensions could not be read. Check that it is a valid video file.');
          }
        } finally {
          URL.revokeObjectURL(objectUrl);
        }
      } else {
        setDraft(prev => ({ ...prev, [field]: file.name, [fileField]: file }));
      }
      showToast(`Selected file: ${file.name}`, 'info');
    }
  };

  const handleThumbnailUpload = async (
    field: 'verticalThumbName' | 'youtubeThumbName',
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const videoRoute = field === 'verticalThumbName' ? facebookVideo : youtubeVideo;
    const directVideoDimensions = field === 'verticalThumbName'
      ? draft.verticalVideoDimensions
      : draft.youtubeVideoDimensions;
    const videoAspect = videoRoute?.aspect ?? (directVideoDimensions
      ? classifyAspect(directVideoDimensions.width, directVideoDimensions.height)
      : null);
    const objectUrl = URL.createObjectURL(file);
    try {
      const dimensions = await new Promise<{ width: number; height: number }>((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
        image.onerror = reject;
        image.src = objectUrl;
      });
      const aspectRatio = classifyAspect(dimensions.width, dimensions.height);
      if (!aspectRatio) {
        showToast('Choose a thumbnail with a 9:16, 1:1, or 16:9 aspect ratio.', 'error');
        e.target.value = '';
        return;
      }
      if (hasPortraitThumbnailForLandscapeVideo(videoAspect, aspectRatio)) {
        showToast('A 9:16 thumbnail cannot be used with a 16:9 video. Choose another thumbnail.', 'error');
        e.target.value = '';
        return;
      }
      const fileField = field.replace('Name', '') as 'verticalThumb' | 'youtubeThumb';
      const selectionAspect = videoAspect || aspectRatio;
      setDraft(prev => ({
        ...prev,
        [field]: file.name,
        [fileField]: file,
        mediaSelections: {
          ...prev.mediaSelections,
          thumbnail: { ...prev.mediaSelections?.thumbnail, [selectionAspect]: -1 }
        }
      }));
      showToast(`Thumbnail selected: ${file.name}`, 'success');
    } catch (error) {
      showError(error, 'Could not read the selected thumbnail dimensions. Choose another image and retry.');
      e.target.value = '';
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  };

  const handleNext = async () => {
    const finalStep = calendarScheduleTime ? 1 : 2;
    if (currentStep === 0) {
      if (draft.selectedAssetIds.length === 0) {
        showToast('Please select at least one social asset destination', 'error');
        return;
      }
    }
    if (currentStep >= 1) {
      const missingVideos = getMissingVideoDestinations(draft, accessibleAssets);
      if (missingVideos.length) {
        showToast(`Video missing for ${describeMissingVideoDestinations(missingVideos)}. Choose a video in the matching media section.`, 'error');
        return;
      }
    }
    const tz = settings.timezone || 'Asia/Dhaka';
    const currentMinSchedule = getMinScheduleLocalString(tz);
    const currentMaxFbSchedule = getMaxFacebookScheduleLocalString(tz);

    if (currentStep === 1 && calendarScheduleTime) {
      if (calendarScheduleTime < currentMinSchedule) {
        showToast(
          `Scheduled calendar slot (${calendarScheduleTime.replace('T', ' ')}) must be at least ${MIN_SCHEDULE_GAP_MINUTES} minutes in the future (earliest: ${currentMinSchedule.replace('T', ' ')}).`,
          'error'
        );
        return;
      }
      const hasFacebook = accessibleAssets.some(
        asset => draft.selectedAssetIds.includes(asset.id) && asset.platform === 'Facebook'
      );
      if (hasFacebook && calendarScheduleTime > currentMaxFbSchedule) {
        showToast('Facebook posts cannot be scheduled more than 75 days in the future.', 'error');
        return;
      }
    }

    if (currentStep === 2) {
      const missingSchedule = accessibleAssets.find(asset =>
        draft.selectedAssetIds.includes(asset.id)
        && draft.assetTiming?.[asset.id] === 'schedule'
        && !draft.assetTimes?.[asset.id]
      );
      if (missingSchedule) {
        showToast(`Choose a schedule time for ${missingSchedule.name}.`, 'error');
        return;
      }
      const tooEarlySchedule = accessibleAssets.find(asset =>
        draft.selectedAssetIds.includes(asset.id)
        && draft.assetTiming?.[asset.id] === 'schedule'
        && (draft.assetTimes?.[asset.id] || '') < currentMinSchedule
      );
      if (tooEarlySchedule) {
        showToast(
          `Schedule time for ${tooEarlySchedule.name} must be at least ${MIN_SCHEDULE_GAP_MINUTES} minutes from now (${currentMinSchedule.replace('T', ' ')} or later).`,
          'error'
        );
        return;
      }
      const tooLateFacebook = accessibleAssets.find(asset =>
        draft.selectedAssetIds.includes(asset.id)
        && asset.platform === 'Facebook'
        && draft.assetTiming?.[asset.id] === 'schedule'
        && (draft.assetTimes?.[asset.id] || '') > currentMaxFbSchedule
      );
      if (tooLateFacebook) {
        showToast(`Facebook schedule for ${tooLateFacebook.name} cannot exceed 75 days in the future.`, 'error');
        return;
      }
    }
    if (currentStep < finalStep) {
      setCurrentStep(prev => prev + 1);
      return;
    }
    if (isSubmitting) return;
    setIsSubmitting(true);
    try {
      await createContent(draft, false);
    } catch (error) {
      console.error('Failed to submit content:', error);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleAutoPublish = async () => {
    if (!settings.autoPublish) {
      showToast('Immediate queueing is disabled in Workspace Settings.', 'error');
      return;
    }
    if (draft.selectedAssetIds.length === 0) {
      showToast('Please select at least one social asset destination', 'error');
      return;
    }
    const missingVideos = getMissingVideoDestinations(draft, accessibleAssets);
    if (missingVideos.length) {
      showToast(`Video missing for ${describeMissingVideoDestinations(missingVideos)}. Choose a video in the matching media section.`, 'error');
      return;
    }
    if (isSubmitting) return;
    setIsSubmitting(true);
    try {
      await createContent(draft, true);
    } catch (error) {
      console.error('Failed to publish content immediately:', error);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSaveDraft = async () => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    try {
      await saveDraftContent(draft);
    } catch (error) {
      console.error('Failed to save draft content:', error);
    } finally {
      setIsSubmitting(false);
    }
  };

  const findImportedVariant = (kind: MediaKind, priorities: MediaAspect[]) => {
    for (const aspect of priorities) {
      const newOptions = (draft.mediaVariants || []).filter(item => item.mediaKind === kind && item.aspectRatio === aspect);
      const existingOptions = (draft.existingMediaVariants || []).filter(item => item.mediaKind === kind && item.aspectRatio === aspect);
      const options: (DraftMediaVariant | StoredMediaVariant)[] = newOptions.length ? newOptions : existingOptions;
      if (options.length) {
        const requested = draft.mediaSelections?.[kind]?.[aspect] ?? 0;
        if (requested === -1) continue;
        const index = requested >= 0 && requested < options.length ? requested : 0;
        return { aspect, options, selected: options[index], index };
      }
    }
    return null;
  };

  const setMediaSelection = (kind: MediaKind, aspect: MediaAspect, index: number) => {
    setDraft(prev => ({
      ...prev,
      mediaSelections: {
        ...prev.mediaSelections,
        [kind]: { ...prev.mediaSelections?.[kind], [aspect]: index }
      }
    }));
  };

  const clearImportedMedia = (kind: MediaKind, aspect: MediaAspect) => {
    setDraft(prev => ({
      ...prev,
      mediaSelections: {
        ...prev.mediaSelections,
        [kind]: {
          ...prev.mediaSelections?.[kind],
          [aspect]: -1
        }
      }
    }));
  };

  const renderDetectedMedia = (kind: MediaKind, route: ReturnType<typeof findImportedVariant>, label: string, onClear: () => void) => route ? (
    <div className="rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50/60 dark:bg-emerald-950/20 px-3 py-2.5 flex items-center gap-3 min-w-0">
      {kind === 'video' ? <FileVideo className="w-5 h-5 text-emerald-600 shrink-0" /> : <ImageIcon className="w-5 h-5 text-emerald-600 shrink-0" />}
      <div className="min-w-0 flex-1">
        <span className="block text-[10px] uppercase tracking-wide text-emerald-700 dark:text-emerald-300">{label} · {route.aspect}</span>
        {route.options.length > 1 ? <select value={route.index} onChange={event => setMediaSelection(kind, route.aspect, Number(event.target.value))}
          className="mt-1 w-full text-xs rounded border border-emerald-200 dark:border-emerald-800 bg-white dark:bg-slate-900 px-2 py-1.5 text-slate-800 dark:text-slate-100">
          {route.options.map((item, index) => {
            const name = 'file' in item ? item.file.name : item.fileName;
            return <option key={`${name}-${index}`} value={index}>{name} ({item.width}×{item.height})</option>;
          })}
        </select> : (() => {
          const item = route.selected;
          const name = 'file' in item ? item.file.name : item.fileName;
          return <span title={name} className="block truncate text-xs font-medium text-slate-800 dark:text-slate-100 mt-1">{name} ({item.width}×{item.height})</span>;
        })()}
      </div>
      <button type="button" onClick={onClear} className="text-[11px] text-rose-600 hover:underline shrink-0" aria-label={`Clear ${label.toLowerCase()}`}>Clear</button>
    </div>
  ) : null;

  const facebookVideo = findImportedVariant('video', ['portrait', 'square', 'landscape']);
  const facebookThumb = draft.verticalThumb ? null : facebookVideo ? findImportedVariant('thumbnail', [facebookVideo.aspect]) : null;
  const youtubeVideo = findImportedVariant('video', ['landscape', 'portrait']);
  const youtubeThumb = draft.youtubeThumb ? null : youtubeVideo ? findImportedVariant('thumbnail', [youtubeVideo.aspect]) : null;
  const directVerticalAspect = draft.verticalVideoDimensions
    ? classifyAspect(draft.verticalVideoDimensions.width, draft.verticalVideoDimensions.height)
    : null;
  const directVerticalWarning = Boolean(draft.verticalFile && (
    !draft.verticalVideoDimensions || !['portrait', 'square'].includes(directVerticalAspect || '')
  ));
  const selectedAssetGroups = (['Facebook', 'YouTube', 'TikTok', 'Instagram'] as PlatformType[])
    .map(platform => ({
      platform,
      assets: accessibleAssets.filter(asset =>
        asset.platform === platform && draft.selectedAssetIds.includes(asset.id)
      )
    }))
    .filter(group => group.assets.length > 0);

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-2 border-b border-slate-200/80 dark:border-slate-800/80">
        <div>
          <h1 className="text-2xl font-bold font-display text-slate-900 dark:text-white tracking-tight">
            Create & Queue Video
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Prepare platform-specific media and metadata, then save a draft or schedule it in the local queue.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {canAccessPage(currentUser?.role, 'bulk-upload') && (
            <button
              onClick={() => setActivePage('bulk-upload')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-indigo-200 dark:border-indigo-800 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 transition-colors shadow-2xs cursor-pointer"
              title="Upload multiple video folders at once with auto-aspect routing"
            >
              <Layers className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
              <span>Bulk Upload</span>
            </button>
          )}
          {canSaveDraft(currentUser?.role) && (
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => { void handleSaveDraft(); }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-50 transition-colors shadow-2xs cursor-pointer"
            >
              <Save className="w-3.5 h-3.5 text-slate-400" />
              <span>Save Draft</span>
            </button>
          )}
        </div>
      </div>

      
      <div className="p-4 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs">
        <div className={`grid grid-cols-1 ${steps.length === 2 ? 'md:grid-cols-2' : 'md:grid-cols-3'} gap-4`}>
          {steps.map((st, idx) => {
            const isCompleted = idx < currentStep;
            const isCurrent = idx === currentStep;
            return (
              <div
                key={st.label}
                onClick={() => {
                  if (idx <= currentStep) setCurrentStep(idx);
                }}
                className={`flex items-center gap-3 p-2 rounded-lg cursor-pointer transition-colors ${
                  isCurrent
                    ? 'bg-indigo-50/80 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300'
                    : 'text-slate-500 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                }`}
              >
                <div
                  className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold shrink-0 ${
                    isCompleted
                      ? 'bg-emerald-600 text-white'
                      : isCurrent
                      ? 'bg-indigo-600 text-white shadow-xs'
                      : 'border border-slate-200 dark:border-slate-700 text-slate-400'
                  }`}
                >
                  {isCompleted ? <Check className="w-4 h-4 stroke-[3]" /> : idx + 1}
                </div>
                <div className="min-w-0">
                  <div className={`text-xs font-semibold truncate ${isCurrent ? 'text-indigo-950 dark:text-indigo-200' : 'text-slate-700 dark:text-slate-300'}`}>
                    {st.label}
                  </div>
                  <div className="text-[11px] text-slate-400 truncate">{st.desc}</div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      
      {currentStep === 0 && (
        <div className="space-y-6">
          
          <div className="p-5 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <label className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Target Social Assets & Destinations ({draft.selectedAssetIds.length} / {accessibleAssets.length} selected)
                </label>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Select which Facebook Pages, YouTube Channels, and TikTok accounts will receive this video.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleSelectAllAssets}
                  className="px-2.5 py-1 text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
                >
                  Select All
                </button>
                <span className="text-slate-300 dark:text-slate-700">·</span>
                <button
                  type="button"
                  onClick={handleClearAssets}
                  className="px-2.5 py-1 text-[11px] font-semibold text-slate-500 hover:text-slate-700 dark:text-slate-400"
                >
                  Clear
                </button>
              </div>
            </div>

            <div className="flex flex-wrap gap-2.5">
              {accessibleAssets.map(asset => {
                const isSelected = draft.selectedAssetIds.includes(asset.id);
                return (
                  <button
                    key={asset.id}
                    type="button"
                    onClick={() => handleToggleAsset(asset.id)}
                    className={`inline-flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-semibold border transition-all ${
                      isSelected
                        ? 'border-indigo-600 bg-indigo-50/70 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-200 shadow-2xs'
                        : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/40 text-slate-600 dark:text-slate-400 hover:border-slate-300'
                    }`}
                  >
                    <span className="w-5 h-5 rounded-full bg-white dark:bg-slate-800 shadow-2xs flex items-center justify-center"><PlatformIcon platform={asset.platform} className="w-3.5 h-3.5" /></span>
                    <span>{asset.name}</span>
                    {isSelected && <Check className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 ml-1" />}
                  </button>
                );
              })}
            </div>
          </div>

          
          <div className="space-y-4">
            <div className="p-4 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-5">
              <label htmlFor="content-category" className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300 shrink-0">Content Category</label>
              <select id="content-category" value={(settings.contentCategories?.length ? settings.contentCategories : ['News Media']).includes(draft.type) ? draft.type : (settings.contentCategories?.[0] || 'News Media')} onChange={event => setDraft(prev => ({ ...prev, type: event.target.value as ContentCategory }))}
                className="w-full sm:max-w-sm text-xs px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:border-indigo-600">
                {(settings.contentCategories?.length ? settings.contentCategories : ['News Media']).map(category => <option key={category} value={category}>{category}</option>)}
              </select>
            </div>

            
            <div className="p-5 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs space-y-4">
              <label className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 block">
                Content Sources & Ingestion Paths
              </label>

              
              {hasMinRole(currentUser?.role, 'Analyst') && (
                <div>
                  <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5 mb-1">
                    <FileVideo className="w-3.5 h-3.5 text-indigo-600" />
                    <span>1. Local Folder</span>
                  </label>
                  <div className="mt-3 rounded-lg border border-indigo-100 dark:border-indigo-900/60 bg-indigo-50/40 dark:bg-indigo-950/20 p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        readOnly
                        aria-label="Selected media folder"
                        placeholder="No folder selected"
                        value={draft.sourcePath}
                        className="min-w-0 flex-1 text-xs font-mono px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200"
                      />
                      <button type="button" onClick={() => folderInputRef.current?.click()} disabled={folderScanning}
                        className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 px-4 py-2 text-xs font-semibold text-white">
                        <Upload className="w-3.5 h-3.5" />
                        {folderScanning ? 'Scanning folder…' : 'Browse folder'}
                      </button>
                      <input ref={folderInputRef} type="file" multiple accept="video/*,image/*" {...{ webkitdirectory: '', directory: '' }}
                        onChange={event => { void scanFolder(event.target.files); event.currentTarget.value = ''; }} className="hidden" />
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-2">Folderটি আপনার কম্পিউটার বা এই browser-এ access থাকা network drive থেকে বাছুন। শুধু path paste করলে browser ফাইল পড়তে পারে না।</p>
                    {folderScanning && <p className="text-[11px] mt-2 text-indigo-600">Folder files scan হচ্ছে…</p>}
                  </div>
                </div>
              )}

              
              {settings.enableOnlineVideoUrl && (
                <div className="pt-2 border-t border-slate-100 dark:border-slate-800">
                  <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5 mb-1">
                    <Link2 className="w-3.5 h-3.5 text-indigo-600" />
                    <span>2. Online Video URL (Supported Source / Feed)</span>
                  </label>
                  <input
                    type="url"
                    placeholder="https://..."
                    value={draft.sourceUrl}
                    onChange={e => setDraft(prev => ({ ...prev, sourceUrl: e.target.value }))}
                    className="w-full text-xs font-mono px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-800/50 text-slate-800 dark:text-slate-200 focus:outline-none focus:border-indigo-600"
                  />
                  <span className="text-[11px] text-slate-400 mt-1 block">
                    Paste authorized cloud link, CDN stream, or approved external source link.
                  </span>
                </div>
              )}
            </div>
          </div>

          
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            
            <div className="p-5 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                    <span className="w-5 h-5 rounded bg-blue-100 dark:bg-blue-950 text-blue-700 dark:text-blue-300 text-xs font-bold flex items-center justify-center">
                      f
                    </span>
                    <span>Facebook, TikTok & Instagram Video</span>
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    Tailored for vertical feeds (1:1 Square or 9:16 Vertical format)
                  </p>
                </div>
              </div>

              
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <label className="font-medium text-slate-700 dark:text-slate-300">
                    Vertical Video File (.mp4 / .mov)
                    {(facebookVideo?.aspect === 'landscape' || directVerticalWarning) && (
                      <span role="status" className="ml-1 text-[10px] font-semibold text-rose-600 dark:text-rose-400">
                        [{directVerticalWarning
                          ? draft.verticalVideoDimensions
                            ? `${describeVideoAspect(draft.verticalVideoDimensions)} video; 9:16 or 1:1 recommended for Facebook/TikTok`
                            : 'Could not read aspect ratio; 9:16 or 1:1 recommended for Facebook/TikTok'
                          : '16:9 file; 9:16 or 1:1 recommended for Facebook/TikTok'}]
                      </span>
                    )}
                  </label>
                  {draft.verticalFileName && !facebookVideo && (
                    <button
                      type="button"
                      onClick={() => setDraft(prev => ({ ...prev, verticalFileName: '', verticalFile: undefined, verticalVideoDimensions: undefined }))}
                      className="text-[11px] text-rose-500 hover:underline cursor-pointer"
                    >
                      Clear
                    </button>
                  )}
                </div>
                {facebookVideo ? renderDetectedMedia('video', facebookVideo, 'Folder video detected', () => clearImportedMedia('video', facebookVideo.aspect)) : <div className="relative border-2 border-dashed border-slate-200 dark:border-slate-700 rounded-lg p-4 text-center hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors">
                  <input
                    type="file"
                    accept="video/*"
                    onChange={e => handleFileUpload('verticalFileName', e)}
                    className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                  />
                  <Upload className="w-5 h-5 text-indigo-600 mx-auto mb-1" />
                  <span className="text-xs font-medium text-slate-700 dark:text-slate-200 block truncate max-w-xs mx-auto">
                    {draft.verticalFileName || 'Click to select 9:16 vertical video'}
                  </span>
                  <span className="text-[10px] text-slate-400">Up to 1080x1920 HD, 60fps</span>
                </div>}
                {draft.verticalFile && <MediaAspectPreview file={draft.verticalFile} kind="video" aspectRatio="9:16" label="Vertical Video" />}
              </div>

              
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <label className="font-medium text-slate-700 dark:text-slate-300">
                    Vertical Cover / Thumbnail Image (9:16)
                  </label>
                  {draft.verticalThumbName && (
                    <button
                      type="button"
                      onClick={() => setDraft(prev => ({
                        ...prev,
                        verticalThumbName: '',
                        verticalThumb: undefined,
                        mediaVariants: (prev.mediaVariants || []).filter(item => item.file !== prev.verticalThumb)
                      }))}
                      className="text-[11px] text-rose-500 hover:underline cursor-pointer"
                    >
                      Clear
                    </button>
                  )}
                </div>
                {facebookThumb ? renderDetectedMedia('thumbnail', facebookThumb, 'Matching folder thumbnail detected', () => clearImportedMedia('thumbnail', facebookThumb.aspect)) : <div className="relative border border-slate-200 dark:border-slate-700 rounded-lg p-2.5 flex items-center gap-3 bg-slate-50/60 dark:bg-slate-800/30">
                  <input
                    type="file"
                    accept="image/*"
                    onChange={e => { void handleThumbnailUpload('verticalThumbName', e); }}
                    className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                  />
                  <ImageIcon className="w-5 h-5 text-slate-400 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <span className="text-xs font-medium text-slate-700 dark:text-slate-200 truncate block">
                      {draft.verticalThumbName || 'Select cover photo (.jpg / .png)'}
                    </span>
                    <span className="text-[10px] text-slate-400">Recommended 9:16 aspect ratio</span>
                  </div>
                </div>}
                {draft.verticalThumb && <MediaAspectPreview file={draft.verticalThumb} kind="image" aspectRatio="9:16" label="Vertical Cover" />}
              </div>
            </div>

            
            <div className="p-5 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                    <span className="w-5 h-5 rounded bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300 text-xs font-bold flex items-center justify-center">
                      ▶
                    </span>
                    <span>YouTube Video</span>
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    Standard landscape or supported formats (16:9 widescreen or Shorts)
                  </p>
                </div>
              </div>

              
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <label className="font-medium text-slate-700 dark:text-slate-300">
                    YouTube Master Video File
                  </label>
                  {draft.youtubeFileName && !youtubeVideo && (
                    <button
                      type="button"
                      onClick={() => setDraft(prev => ({ ...prev, youtubeFileName: '', youtubeFile: undefined, youtubeVideoDimensions: undefined }))}
                      className="text-[11px] text-rose-500 hover:underline cursor-pointer"
                    >
                      Clear
                    </button>
                  )}
                </div>
                {youtubeVideo ? renderDetectedMedia('video', youtubeVideo, 'Folder video detected', () => clearImportedMedia('video', youtubeVideo.aspect)) : <div className="relative border-2 border-dashed border-slate-200 dark:border-slate-700 rounded-lg p-4 text-center hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors">
                  <input
                    type="file"
                    accept="video/*"
                    onChange={e => handleFileUpload('youtubeFileName', e)}
                    className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                  />
                  <Upload className="w-5 h-5 text-rose-600 mx-auto mb-1" />
                  <span className="text-xs font-medium text-slate-700 dark:text-slate-200 block truncate max-w-xs mx-auto">
                    {draft.youtubeFileName || 'Click to select master YouTube video'}
                  </span>
                  <span className="text-[10px] text-slate-400">1080p / 4K Ultra HD supported</span>
                </div>}
                {draft.youtubeFile && <MediaAspectPreview file={draft.youtubeFile} kind="video" aspectRatio="16:9" label="YouTube Video" />}
              </div>

              
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <label className="font-medium text-slate-700 dark:text-slate-300">
                    YouTube Thumbnail (Typically 16:9, 1280x720)
                  </label>
                  {draft.youtubeThumbName && (
                    <button
                      type="button"
                      onClick={() => setDraft(prev => ({
                        ...prev,
                        youtubeThumbName: '',
                        youtubeThumb: undefined,
                        mediaVariants: (prev.mediaVariants || []).filter(item => item.file !== prev.youtubeThumb)
                      }))}
                      className="text-[11px] text-rose-500 hover:underline cursor-pointer"
                    >
                      Clear
                    </button>
                  )}
                </div>
                {youtubeThumb ? renderDetectedMedia('thumbnail', youtubeThumb, 'Matching folder thumbnail detected', () => clearImportedMedia('thumbnail', youtubeThumb.aspect)) : <div className="relative border border-slate-200 dark:border-slate-700 rounded-lg p-2.5 flex items-center gap-3 bg-slate-50/60 dark:bg-slate-800/30">
                  <input
                    type="file"
                    accept="image/*"
                    onChange={e => { void handleThumbnailUpload('youtubeThumbName', e); }}
                    className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                  />
                  <ImageIcon className="w-5 h-5 text-slate-400 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <span className="text-xs font-medium text-slate-700 dark:text-slate-200 truncate block">
                      {draft.youtubeThumbName || 'Select 16:9 thumbnail image'}
                    </span>
                    <span className="text-[10px] text-slate-400">1280×720 or 1920×1080 PNG/JPG</span>
                  </div>
                </div>}
                {draft.youtubeThumb && <MediaAspectPreview file={draft.youtubeThumb} kind="image" aspectRatio="16:9" label="YouTube Thumbnail" />}
              </div>
            </div>
          </div>
        </div>
      )}

      
      {currentStep === 1 && (
        <div className="space-y-4">
          {calendarScheduleTime && (
            <div className="rounded-xl border border-indigo-200 dark:border-indigo-900 bg-indigo-50/70 dark:bg-indigo-950/30 px-4 py-3 text-xs text-indigo-800 dark:text-indigo-200 flex items-center justify-between gap-3">
              <span>
                This post is set to schedule for <strong>{calendarScheduleTime.replace('T', ' at ')}</strong> ({settings.timezone}). Choose the destinations in Content Source & Media; this time will apply to each selected destination.
              </span>
              <button
                type="button"
                onClick={() => {
                  setCalendarScheduleTime(null);
                  const initialMinTime = getMinScheduleLocalString(settings.timezone || 'Asia/Dhaka');
                  setDraft(prev => ({
                    ...prev,
                    assetTiming: Object.fromEntries(accessibleAssets.map(asset => [
                      asset.id, asset.platform === 'YouTube' ? 'schedule' : 'now'
                    ])),
                    assetTimes: Object.fromEntries(accessibleAssets.map(asset => [
                      asset.id, initialMinTime
                    ]))
                  }));
                }}
                className="px-2.5 py-1 text-[11px] font-medium rounded-lg bg-indigo-100 hover:bg-indigo-200 dark:bg-indigo-900/60 dark:hover:bg-indigo-800 text-indigo-700 dark:text-indigo-200 transition-colors shrink-0"
              >
                Clear preset schedule
              </button>
            </div>
          )}
          <div className={`grid grid-cols-1 gap-6 items-start ${settings.enableSeoAndInstantPublish ? 'lg:grid-cols-3' : ''}`}>
          
          <div className={`${settings.enableSeoAndInstantPublish ? 'lg:col-span-2 ' : ''}space-y-6`}>
            
            {socialAssets.length > 0 && (
              <div className="p-5 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                    <span>Facebook, TikTok & Instagram Captions</span>
                  </h3>
                  <span className="text-[11px] text-slate-500">Asset-specific customization</span>
                </div>

                {socialAssets.some(asset => !hasVideoForPlatform(draft, asset.platform)) && (
                  <p role="alert" className="rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                    No video is selected for {describeMissingVideoDestinations(socialAssets.filter(asset => !hasVideoForPlatform(draft, asset.platform)))}. Captions alone cannot be queued; choose a video in the matching media section.
                  </p>
                )}

                
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      Edit caption and first comment per page/handle:
                    </span>
                    <div className="flex items-center gap-3">
                      <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={syncAllSocial}
                          onChange={e => setSyncAllSocial(e.target.checked)}
                          className="rounded text-indigo-600 focus:ring-indigo-500 w-3.5 h-3.5"
                        />
                        <span className="font-medium">Sync to all platforms</span>
                      </label>
                      <button
                        type="button"
                        onClick={copyActiveToAllSocial}
                        className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded border border-slate-300 dark:border-slate-600 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                        title="Copy current active caption and comment to all selected social platforms"
                      >
                        <Copy className="w-3 h-3" />
                        <span>Copy to all</span>
                      </button>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {socialAssets.map(a => (
                      <button
                        key={a.id}
                        type="button"
                        onClick={() => setActiveSocialAssetId(a.id)}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                          activeSocialAssetId === a.id
                            ? 'border-indigo-600 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 font-semibold'
                            : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:bg-slate-50'
                        }`}
                      >
                        <PlatformIcon platform={a.platform} className="w-3.5 h-3.5" />
                        <span>{a.name}</span>
                      </button>
                    ))}
                  </div>
                </div>

                
                {activeSocialAssetId && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <label className="font-semibold text-slate-800 dark:text-slate-200">
                        Caption for {accessibleAssets.find(a => a.id === activeSocialAssetId)?.name}
                        {syncAllSocial && (
                          <span className="ml-1.5 text-[10px] font-normal text-indigo-600 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-950/60 px-1.5 py-0.5 rounded">
                            Syncing to all
                          </span>
                        )}
                      </label>
                      <span className="text-slate-400 font-mono text-[11px] tabular-nums">
                        {(draft.assetCaptions?.[activeSocialAssetId] || '').length} chars
                      </span>
                    </div>
                    <textarea
                      rows={4}
                      value={draft.assetCaptions?.[activeSocialAssetId] || ''}
                      onChange={e => updateSocialCaption(e.target.value)}
                      placeholder="Write captivating caption with #hashtags..."
                      className="w-full text-xs px-3 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-800/50 text-slate-800 dark:text-slate-100 focus:outline-none focus:border-indigo-600"
                    />

                    
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {['#News', '#Breaking', '#Bangladesh', '#Dhaka', '#Live', '#Viral'].map(tag => (
                        <button
                          key={tag}
                          type="button"
                          onClick={() => appendSocialHashtag(tag)}
                          className="px-2 py-0.5 rounded text-[11px] font-mono bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-slate-600 dark:text-slate-400"
                        >
                          {tag}
                        </button>
                      ))}
                    </div>

                    
                    <div className="pt-3 border-t border-slate-200/80 dark:border-slate-800 space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <label
                          htmlFor={`first-comment-${activeSocialAssetId}`}
                          className="font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5"
                        >
                          <MessageSquare className="w-3.5 h-3.5 text-indigo-600" />
                          <span>First Comment (Optional)</span>
                          {syncAllSocial && (
                            <span className="ml-1 text-[10px] font-normal text-indigo-600 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-950/60 px-1.5 py-0.5 rounded">
                              Syncing to all
                            </span>
                          )}
                        </label>
                        <span className="text-slate-400 font-mono text-[11px] tabular-nums">
                          {((draft.assetFirstComments && draft.assetFirstComments[activeSocialAssetId]) || '').length} chars
                        </span>
                      </div>
                      <textarea
                        id={`first-comment-${activeSocialAssetId}`}
                        rows={2}
                        value={(draft.assetFirstComments && draft.assetFirstComments[activeSocialAssetId]) || ''}
                        onChange={e => updateSocialFirstComment(e.target.value)}
                        placeholder="Write a pinned first comment with links, sources, or CTA (will be published right after post)..."
                        className="w-full text-xs px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-800/50 text-slate-800 dark:text-slate-100 focus:outline-none focus:border-indigo-600"
                      />
                    </div>
                  </div>
                )}
              </div>
            )}

            
            {ytAssets.length > 0 && (
              <div className="p-5 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                    <span className="w-5 h-5 rounded bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300 text-xs font-bold flex items-center justify-center">
                      ▶
                    </span>
                    <span>YouTube Title, Description & Keywords</span>
                  </h3>
                  <span className="text-[11px] text-slate-500">YouTube Data API Schema</span>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                    Set metadata once for your selected YouTube channels, or customize each channel.
                  </span>
                  <div className="flex items-center gap-3">
                    <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={syncAllYt}
                        onChange={e => setSyncAllYt(e.target.checked)}
                        className="rounded text-rose-600 focus:ring-rose-500 w-3.5 h-3.5"
                      />
                      <span className="font-medium">Sync to all channels</span>
                    </label>
                    <button
                      type="button"
                      onClick={copyActiveYtToAll}
                      className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded border border-slate-300 dark:border-slate-600 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                      title="Copy this channel's title, description, tags, and first comment to all selected YouTube channels"
                    >
                      <Copy className="w-3 h-3" />
                      <span>Copy to all</span>
                    </button>
                  </div>
                </div>

                {ytAssets.some(asset => !hasVideoForPlatform(draft, asset.platform)) && (
                  <p role="alert" className="rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                    No YouTube video is selected for {describeMissingVideoDestinations(ytAssets.filter(asset => !hasVideoForPlatform(draft, asset.platform)))}. Choose a YouTube video or a 16:9/9:16 folder video before queuing.
                  </p>
                )}

                
                {ytAssets.length > 1 && (
                  <div>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400 block mb-2">
                      Select channel to tailor metadata:
                    </span>
                    <div className="flex flex-wrap gap-2">
                      {ytAssets.map(a => (
                        <button
                          key={a.id}
                          type="button"
                          onClick={() => setActiveYtAssetId(a.id)}
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                            activeYtAssetId === a.id
                              ? 'border-rose-600 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 font-semibold'
                              : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:bg-slate-50'
                          }`}
                        >
                          <span>▶</span>
                          <span>{a.name}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <label className="font-semibold text-slate-800 dark:text-slate-200">
                      YouTube Video Title (Max 100 chars)
                    </label>
                    <span
                      className={`text-[11px] font-mono tabular-nums ${
                        currentYtMeta.title.length > 90 ? 'text-rose-600 font-bold' : 'text-slate-400'
                      }`}
                    >
                      {currentYtMeta.title.length} / 100
                    </span>
                  </div>
                  <input
                    type="text"
                    maxLength={100}
                    value={currentYtMeta.title}
                    onChange={e => {
                      const val = e.target.value;
                      updateActiveYtMeta(cur => ({ ...cur, title: val }));
                    }}
                    placeholder="Enter clickable, SEO-optimized title..."
                    className="w-full text-xs font-medium px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-800/50 text-slate-800 dark:text-slate-100 focus:outline-none focus:border-rose-600"
                  />
                </div>

                
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-slate-800 dark:text-slate-200 block">
                    YouTube Description (Summary, links & timestamps)
                  </label>
                  <textarea
                    rows={4}
                    value={currentYtMeta.desc}
                    onChange={e => {
                      const val = e.target.value;
                      updateActiveYtMeta(cur => ({ ...cur, desc: val }));
                    }}
                    placeholder="Video description, context, source attribution, and subscription link..."
                    className="w-full text-xs px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-800/50 text-slate-800 dark:text-slate-100 focus:outline-none focus:border-rose-600"
                  />
                </div>

                
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <label className="font-semibold text-slate-800 dark:text-slate-200">
                      YouTube Tags / Search Keywords (Comma separated)
                    </label>
                    <span className="text-[11px] text-slate-400 font-mono tabular-nums">
                      {currentYtMeta.tags.length} / 500 chars
                    </span>
                  </div>
                  <input
                    type="text"
                    value={currentYtMeta.tags}
                    onChange={e => {
                      const val = e.target.value;
                      updateActiveYtMeta(cur => ({ ...cur, tags: val }));
                    }}
                    placeholder="e.g. বাংলাদেশ, news, breaking news, politics, updates"
                    className="w-full text-xs font-mono px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-800/50 text-slate-800 dark:text-slate-100 focus:outline-none focus:border-rose-600"
                  />
                </div>

                
                <div className="space-y-1 pt-1">
                  <div className="flex items-center justify-between text-xs">
                    <label
                      htmlFor={`yt-first-comment-${activeYtAssetId}`}
                      className="font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5"
                    >
                      <MessageSquare className="w-3.5 h-3.5 text-rose-600" />
                      <span>YouTube First Comment (Optional)</span>
                    </label>
                    <span className="text-[11px] text-slate-400 font-mono tabular-nums">
                      {(currentYtMeta.firstComment || '').length} chars
                    </span>
                  </div>
                  <textarea
                    id={`yt-first-comment-${activeYtAssetId}`}
                    rows={2}
                    value={currentYtMeta.firstComment || ''}
                    onChange={e => {
                      const val = e.target.value;
                      updateActiveYtMeta(cur => ({ ...cur, firstComment: val }));
                    }}
                    placeholder="Pinned first comment for this YouTube video (links, disclaimers, timestamps, or subscriber CTA)..."
                    className="w-full text-xs px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-800/50 text-slate-800 dark:text-slate-100 focus:outline-none focus:border-rose-600"
                  />
                </div>
              </div>
            )}
          </div>

          
          {settings.enableSeoAndInstantPublish && (
          <div className="p-5 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs space-y-4 sticky top-20">
            <div>
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                <Tag className="w-3.5 h-3.5 text-indigo-600" />
                <span>SEO Keyword Suggestions</span>
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                Click any keyword to add or remove it from the active YouTube channel tags list:
              </p>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {keywordSuggestions.map(kw => {
                const isUsed = currentTagsList.includes(kw);
                return (
                  <button
                    key={kw}
                    type="button"
                    onClick={() => handleToggleTag(kw)}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium transition-all ${
                      isUsed
                        ? 'bg-indigo-600 text-white font-semibold shadow-2xs'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                    }`}
                  >
                    <span>{kw}</span>
                    {isUsed && <Check className="w-3 h-3 ml-0.5" />}
                  </button>
                );
              })}
            </div>

            <div className="pt-3 border-t border-slate-100 dark:border-slate-800">
              <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-300 block mb-1">
                Current Active Tags:
              </span>
              <div className="p-2 rounded-lg bg-slate-50 dark:bg-slate-800/50 border border-slate-200/60 dark:border-slate-700 text-[11px] font-mono text-slate-600 dark:text-slate-300 break-words min-h-[48px]">
                {currentYtMeta.tags || <span className="text-slate-400">No tags added yet.</span>}
              </div>
              {currentYtMeta.tags && (
                <button
                  type="button"
                  onClick={() => updateActiveYtMeta(cur => ({ ...cur, tags: '' }))}
                  className="mt-2 text-[11px] text-rose-600 dark:text-rose-400 hover:underline block"
                >
                  Clear all tags
                </button>
              )}
            </div>
          </div>
          )}
          </div>
        </div>
      )}

      
      {currentStep === 2 && (
        <div className="space-y-6">
          
          <div className="p-5 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs space-y-3">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Selected Targets ({draft.selectedAssetIds.length} Channels)
            </h3>
            <div className="flex flex-wrap gap-2">
              {accessibleAssets
                .filter(a => draft.selectedAssetIds.includes(a.id))
                .map(a => (
                  <span
                    key={a.id}
                    className="inline-flex max-w-full items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 border border-slate-200 dark:border-slate-700"
                  >
                    <span className="text-indigo-600"><PlatformIcon platform={a.platform} className="w-3.5 h-3.5" /></span>
                    <span className="max-w-48 truncate">{a.name}</span>
                    <span className="text-[10px] text-slate-400">({a.platform})</span>
                  </span>
                ))}
            </div>
          </div>

          
          <div className="p-5 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                  Destination-Specific Publishing Time
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Choose Publish Now or a separate schedule (minimum {MIN_SCHEDULE_GAP_MINUTES} minutes ahead) for every selected page or channel.
                </p>
              </div>
              <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200/80 dark:border-indigo-900/60 text-[11px] font-medium text-indigo-700 dark:text-indigo-300 shrink-0">
                <Clock className="w-3.5 h-3.5" />
                <span>Earliest: {getMinScheduleLocalString(settings.timezone || 'Asia/Dhaka', scheduleClockMs).replace('T', ' ')}</span>
              </div>
            </div>

            <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-300 flex items-start gap-2">
              <Cloud className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
              <span>
                <strong>Hybrid Scheduling:</strong> <strong>YouTube</strong> and <strong>Facebook</strong> schedules upload immediately to Google/Meta cloud servers and publish on time even if your PC is turned off. <strong>Instagram</strong> and <strong>TikTok</strong> stay in your local queue and auto-publish at release time (or catch up on next startup).
              </span>
            </div>

            <div className="space-y-4">
              {selectedAssetGroups.map(({ platform, assets: platformAssets }) => {
                const tz = settings.timezone || 'Asia/Dhaka';
                const minScheduleStr = getMinScheduleLocalString(tz, scheduleClockMs);
                const maxFbScheduleStr = getMaxFacebookScheduleLocalString(tz, scheduleClockMs);
                const isCloudPush = platform === 'YouTube' || platform === 'Facebook';
                return (
                <section key={platform} className="rounded-xl border border-slate-200/70 dark:border-slate-800 overflow-hidden">
                  <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 bg-slate-100/80 dark:bg-slate-800/70 border-b border-slate-200/70 dark:border-slate-800">
                    <div className="flex items-center gap-2.5">
                      <span className="w-7 h-7 rounded-lg bg-white dark:bg-slate-900 flex items-center justify-center text-indigo-600 shrink-0">
                        <PlatformIcon platform={platform} className="w-4 h-4" />
                      </span>
                      <h4 className="text-xs font-bold text-slate-800 dark:text-slate-100">{platform}</h4>
                      <span className="text-[10px] text-slate-500 dark:text-slate-400">{platformAssets.length} {platformAssets.length === 1 ? 'destination' : 'destinations'}</span>
                    </div>
                    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                      isCloudPush
                        ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                        : 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800'
                    }`}>
                      {isCloudPush ? <Cloud className="w-3 h-3" /> : <Clock className="w-3 h-3" />}
                      {isCloudPush ? 'Cloud-Push · Works Offline' : 'Local Queue · Auto-Catchup'}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 p-2.5 bg-slate-50/40 dark:bg-slate-900/20">
                    {platformAssets.map(asset => {
                      const timing = draft.assetTiming?.[asset.id] || 'now';
                      const timeVal = draft.assetTimes?.[asset.id] || '';
                      const isTooEarly = timing === 'schedule' && Boolean(timeVal) && timeVal < minScheduleStr;
                      return (
                        <div key={asset.id} className="min-w-0 p-3 rounded-lg border border-slate-200/70 dark:border-slate-800 bg-white dark:bg-slate-800/60 space-y-2.5">
                          <h5 className="text-xs font-semibold text-slate-900 dark:text-white truncate" title={asset.name}>{asset.name}</h5>
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="inline-flex items-center gap-1 bg-slate-50 dark:bg-slate-900 p-1 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px]">
                              <button
                                type="button"
                                onClick={() => setDraft(prev => ({
                                  ...prev,
                                  assetTiming: { ...prev.assetTiming, [asset.id]: 'now' }
                                }))}
                                className={`px-2.5 py-1.5 rounded font-medium transition-colors ${timing === 'now' ? 'bg-indigo-600 text-white font-semibold shadow-2xs' : 'text-slate-600 dark:text-slate-400 hover:text-slate-900'}`}
                              >
                                Publish Now
                              </button>
                              <button
                                type="button"
                                onClick={() => setDraft(prev => {
                                  const existing = prev.assetTimes?.[asset.id] || '';
                                  const freshMin = getMinScheduleLocalString(tz);
                                  return {
                                    ...prev,
                                    assetTiming: { ...prev.assetTiming, [asset.id]: 'schedule' },
                                    assetTimes: {
                                      ...prev.assetTimes,
                                      [asset.id]: !existing || existing < freshMin ? freshMin : existing
                                    }
                                  };
                                })}
                                className={`px-2.5 py-1.5 rounded font-medium transition-colors ${timing === 'schedule' ? 'bg-indigo-600 text-white font-semibold shadow-2xs' : 'text-slate-600 dark:text-slate-400 hover:text-slate-900'}`}
                              >
                                Schedule
                              </button>
                            </div>
                            {timing === 'schedule' && (
                              <input
                                type="datetime-local"
                                required
                                min={minScheduleStr}
                                max={platform === 'Facebook' ? maxFbScheduleStr : undefined}
                                value={timeVal}
                                onChange={event => setDraft(prev => ({
                                  ...prev,
                                  assetTimes: { ...prev.assetTimes, [asset.id]: event.target.value }
                                }))}
                                className={`w-full sm:w-52 min-w-0 text-[11px] font-mono px-2 py-1.5 rounded-lg border bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none ${
                                  isTooEarly
                                    ? 'border-rose-400 dark:border-rose-600 focus:border-rose-600'
                                    : 'border-slate-200 dark:border-slate-700 focus:border-indigo-600'
                                }`}
                              />
                            )}
                          </div>
                          {isTooEarly && (
                            <p className="text-[10px] text-rose-600 dark:text-rose-400 font-medium">
                              Must be at least {MIN_SCHEDULE_GAP_MINUTES} minutes ahead ({minScheduleStr.replace('T', ' ')} or later).
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </section>
                );
              })}
            </div>
          </div>
        </div>
      )}

      
      <div className="pt-4 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
        <button
          type="button"
          disabled={currentStep === 0}
          onClick={() => setCurrentStep(prev => Math.max(0, prev - 1))}
          className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors shadow-2xs ${
            currentStep === 0 ? 'opacity-40 cursor-not-allowed' : ''
          }`}
        >
          <ChevronLeft className="w-4 h-4" />
          <span>Back</span>
        </button>

        <div className="flex items-center gap-3">
          {settings.enableSeoAndInstantPublish && !calendarScheduleTime && <button
            type="button"
            disabled={isSubmitting}
            onClick={() => { void handleAutoPublish(); }}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-rose-700 dark:text-rose-200 bg-rose-50 dark:bg-rose-950/50 hover:bg-rose-100 dark:hover:bg-rose-900/60 disabled:opacity-50 rounded-lg border border-rose-200 dark:border-rose-900 transition-colors cursor-pointer"
          >
            <Send className="w-3.5 h-3.5" />
            <span>{isSubmitting ? 'Submitting…' : 'Publish Immediately'}</span>
          </button>}

          <button
            type="button"
            disabled={isSubmitting}
            onClick={() => { void handleNext(); }}
            className="inline-flex items-center gap-1.5 px-5 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 disabled:opacity-50 rounded-lg shadow-xs transition-colors cursor-pointer"
          >
            <span>
              {currentStep === (calendarScheduleTime ? 1 : 2)
                ? calendarScheduleTime
                  ? 'Save to Schedule'
                  : draft.selectedAssetIds.some(id => draft.assetTiming?.[id] === 'schedule')
                  ? 'Schedule & Publish'
                  : 'Publish Now'
                : 'Next Step'}
            </span>
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
};
