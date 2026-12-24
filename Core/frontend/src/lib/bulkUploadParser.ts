import type { MediaAspect, SocialAsset } from '../types';
import { formatDateTimeLocal, getMinScheduleDate } from './dateTime';
import { classifyMediaAspect } from './mediaRouting';

type BulkItemSourceType = 'subfolder' | 'flat_item';

export interface BulkFolderItem {
  id: string;
  folderName: string;
  sourceType: BulkItemSourceType;
  parentFolder: string;
  subfolderName?: string;
  itemName: string;
  verticalVideo?: File;
  verticalThumb?: File;
  verticalThumbUrl?: string;
  verticalAspect?: string;
  verticalWarning?: string;
  verticalThumbWarning?: string;
  youtubeVideo?: File;
  youtubeThumb?: File;
  youtubeThumbUrl?: string;
  youtubeAspect?: string;
  youtubeWarning?: string;
  youtubeThumbWarning?: string;
  isYoutubeShorts?: boolean;
  caption: string;
  firstComment: string;
  ytTitle: string;
  ytDesc: string;
  ytTags: string;
  ytFirstComment: string;
  selectedAssetIds: string[];
  timing: Record<string, 'now' | 'schedule'>;
  times: Record<string, string>;
  publishMode?: 'now' | 'schedule';
  scheduleTime?: string;
}

const DEFAULT_CAPTION = '';
const DEFAULT_YT_TITLE = '';
const DEFAULT_YT_DESC = '';
const DEFAULT_YT_TAGS = '';

const VIDEO_EXTENSIONS = ['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.avi'];
const IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp'];

interface ParsedMediaEntry {
  file: File;
  kind: 'video' | 'image';
  aspect: MediaAspect | null;
  aspectLabel: string;
  width: number;
  height: number;
}

function hasExtension(fileName: string, extensions: string[]): boolean {
  const lower = fileName.toLowerCase();
  return extensions.some(ext => lower.endsWith(ext));
}

function getMediaKind(file: File): 'video' | 'image' | null {
  const lowerName = file.name.toLowerCase();
  if (lowerName.endsWith('.txt') || file.type === 'text/plain') {
    return null;
  }
  if (file.type.startsWith('video/') || hasExtension(lowerName, VIDEO_EXTENSIONS)) {
    return 'video';
  }
  if (file.type.startsWith('image/') || hasExtension(lowerName, IMAGE_EXTENSIONS)) {
    return 'image';
  }
  return null;
}

function extractMediaStem(fileName: string): string {
  const lastDot = fileName.lastIndexOf('.');
  let stem = lastDot > 0 ? fileName.slice(0, lastDot) : fileName;

  const suffixRegex = /([_\-\s]+|\s*\()(16[x\-]9|9[x\-]16|1[x\-]1|4[x\-]5|\d{3,4}[x\-]\d{3,4}|horizontal|vertical|square|landscape|portrait|youtube|yt|facebook|fb|tiktok|instagram|ig|shorts?|reels?|story|stories|thumb(?:nail)?s?|covers?|posters?|previews?|\d+)\)?$/i;

  let prev = '';
  while (prev !== stem) {
    prev = stem;
    const next = stem.replace(suffixRegex, '').trim();
    if (next.length > 0) {
      stem = next;
    } else {
      break;
    }
  }

  stem = stem.replace(/[_\-\s]+$/, '').trim();
  return stem || fileName;
}


function formatAspectLabel(aspect: MediaAspect | null, width: number, height: number): string {
  if (aspect === 'portrait') return '9:16';
  if (aspect === 'square') return '1:1';
  if (aspect === 'landscape') return '16:9';
  if (width > 0 && height > 0) {
    return `${(width / height).toFixed(2)}:1`;
  }
  return 'unknown';
}

async function readMediaDimensions(
  file: File,
  kind: 'video' | 'image'
): Promise<{ width: number; height: number } | null> {
  let objectUrl: string | null = null;
  try {
    objectUrl = URL.createObjectURL(file);
    const dimensions = await new Promise<{ width: number; height: number }>((resolve, reject) => {

      const timer = setTimeout(() => reject(new Error('Media dimension probe timed out')), 8000);
      const cleanup = () => clearTimeout(timer);
      if (kind === 'image') {
        const image = new Image();
        image.onload = () => { cleanup(); resolve({ width: image.naturalWidth, height: image.naturalHeight }); };
        image.onerror = () => { cleanup(); reject(new Error('Failed to load image dimensions')); };
        image.src = objectUrl!;
      } else {
        const video = document.createElement('video');
        video.preload = 'metadata';
        video.onloadedmetadata = () => { cleanup(); resolve({ width: video.videoWidth, height: video.videoHeight }); };
        video.onerror = () => { cleanup(); reject(new Error('Failed to load video dimensions')); };
        video.src = objectUrl!;
      }
    });
    if (dimensions.width <= 0 || dimensions.height <= 0) {
      return null;
    }
    return dimensions;
  } catch {
    return null;
  } finally {
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
    }
  }
}

async function mapWithConcurrency<T, R>(
  values: T[],
  concurrency: number,
  mapValue: (value: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(values.length);
  let nextIndex = 0;
  const workerCount = Math.min(values.length, concurrency);

  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (nextIndex < values.length) {
      const index = nextIndex++;
      results[index] = await mapValue(values[index]);
    }
  }));

  return results;
}

function safeFormatDateTime(date: Date, timezone: string): string {
  try {
    return formatDateTimeLocal(date, timezone);
  } catch {
    return date.toISOString().slice(0, 16);
  }
}

function assignMediaByAspect(entries: ParsedMediaEntry[]) {
  const videos = entries.filter(entry => entry.kind === 'video');
  const images = entries.filter(entry => entry.kind === 'image');

  const usedVideos = new Set<ParsedMediaEntry>();
  const pickVideo = (predicate: (entry: ParsedMediaEntry) => boolean): ParsedMediaEntry | undefined => {
    const match = videos.find(entry => !usedVideos.has(entry) && predicate(entry));
    if (match) usedVideos.add(match);
    return match;
  };


  let verticalVideoEntry =
    pickVideo(entry => entry.aspect === 'portrait') ??
    pickVideo(entry => entry.aspect === 'square');

  let youtubeVideoEntry = pickVideo(entry => entry.aspect === 'landscape');


  if (!verticalVideoEntry) {
    verticalVideoEntry = pickVideo(entry => entry.aspect === null && entry.width <= entry.height);
  }
  if (!youtubeVideoEntry) {
    youtubeVideoEntry = pickVideo(entry => entry.aspect === null && entry.width > entry.height);
  }


  let verticalWarning: string | undefined;
  if (!verticalVideoEntry) {
    const fallbackVideo = pickVideo(() => true) || youtubeVideoEntry;
    if (fallbackVideo) {
      verticalVideoEntry = fallbackVideo;
      verticalWarning = `Non-standard ${fallbackVideo.aspectLabel} video`;
    }
  }


  let youtubeWarning: string | undefined;
  let isYoutubeShorts = false;
  if (!youtubeVideoEntry) {
    const fallbackVideo = pickVideo(() => true) || verticalVideoEntry;
    if (fallbackVideo) {
      youtubeVideoEntry = fallbackVideo;
      if (fallbackVideo.aspect === 'portrait' || (fallbackVideo.width > 0 && fallbackVideo.width < fallbackVideo.height)) {
        isYoutubeShorts = true;
      } else if (fallbackVideo.aspect !== 'landscape') {
        youtubeWarning = `Non-standard ${fallbackVideo.aspectLabel} video`;
      }
    }
  }

  const pairingAspect = (entry: ParsedMediaEntry) => entry.aspect
    ?? (entry.width === entry.height ? 'square' : entry.width < entry.height ? 'portrait' : 'landscape');
  const imageForVideo = (video?: ParsedMediaEntry) => video
    ? images.find(entry => pairingAspect(entry) === pairingAspect(video))
    : undefined;
  const verticalThumbEntry = imageForVideo(verticalVideoEntry);
  const youtubeThumbEntry = imageForVideo(youtubeVideoEntry);

  const verticalThumbWarning: string | undefined = undefined;
  const youtubeThumbWarning: string | undefined = undefined;

  return {
    verticalVideo: verticalVideoEntry?.file,
    verticalAspect: verticalVideoEntry?.aspectLabel,
    verticalWarning,
    verticalThumb: verticalThumbEntry?.file,
    verticalThumbUrl: verticalThumbEntry ? URL.createObjectURL(verticalThumbEntry.file) : undefined,
    verticalThumbWarning,
    youtubeVideo: youtubeVideoEntry?.file,
    youtubeAspect: isYoutubeShorts ? '9:16 (Shorts)' : youtubeVideoEntry?.aspectLabel,
    youtubeWarning,
    youtubeThumb: youtubeThumbEntry?.file,
    youtubeThumbUrl: youtubeThumbEntry ? URL.createObjectURL(youtubeThumbEntry.file) : undefined,
    youtubeThumbWarning,
    isYoutubeShorts
  };
}

type BulkParseMode = 'auto' | 'subfolders' | 'flat';

export async function parseMasterFolder(
  files: FileList | File[],
  accessibleAssets: SocialAsset[],
  defaultAssetIds: string[],
  timezone: string,
  mode: BulkParseMode = 'auto'
): Promise<BulkFolderItem[]> {
  const fileList = Array.from(files);


  const hasSubfolders = fileList.some(file => {
    const relPath = (file.webkitRelativePath || file.name).replace(/\\/g, '/');
    const parts = relPath.split('/').filter(Boolean);
    return parts.length >= 3;
  });

  const effectiveMode: 'subfolders' | 'flat' =
    mode === 'auto' ? (hasSubfolders ? 'subfolders' : 'flat') : mode;

  interface ProjectFileGroup {
    groupName: string;
    sourceType: BulkItemSourceType;
    parentFolder: string;
    subfolderName?: string;
    itemName: string;
    files: File[];
  }
  const projectGroups: ProjectFileGroup[] = [];

  if (effectiveMode === 'subfolders') {


    const subfolderBuckets = new Map<string, File[]>();
    let rootFolder = '';

    for (const file of fileList) {
      if (file.name.toLowerCase().endsWith('.txt') || file.type === 'text/plain') continue;
      const kind = getMediaKind(file);
      if (!kind) continue;

      const relPath = (file.webkitRelativePath || file.name).replace(/\\/g, '/');
      const parts = relPath.split('/').filter(Boolean);
      if (!rootFolder && parts.length > 1) {
        rootFolder = parts[0];
      }
      const subfolder = parts.length >= 3 ? parts[1] : (parts.length === 2 ? parts[0] : 'Root');
      const existing = subfolderBuckets.get(subfolder) || [];
      existing.push(file);
      subfolderBuckets.set(subfolder, existing);
    }

    for (const [subfolder, subFiles] of subfolderBuckets.entries()) {
      projectGroups.push({
        groupName: subfolder,
        sourceType: 'subfolder',
        parentFolder: rootFolder,
        subfolderName: subfolder,
        itemName: subfolder,
        files: subFiles
      });
    }
  } else {

    const validFiles = fileList.filter(file => {
      if (file.name.toLowerCase().endsWith('.txt') || file.type === 'text/plain') return false;
      return Boolean(getMediaKind(file));
    });

    let rootFolder = '';
    const sample = validFiles[0];
    if (sample) {
      const parts = (sample.webkitRelativePath || sample.name).replace(/\\/g, '/').split('/').filter(Boolean);
      if (parts.length > 1) {
        rootFolder = parts[0];
      }
    }

    const videos = validFiles.filter(f => getMediaKind(f) === 'video');
    const images = validFiles.filter(f => getMediaKind(f) === 'image');

    const videoStems = new Map<string, File[]>();
    for (const v of videos) {
      const stem = extractMediaStem(v.name);
      const list = videoStems.get(stem) || [];
      list.push(v);
      videoStems.set(stem, list);
    }

    if (videoStems.size > 0) {
      for (const [stem, stemVideos] of videoStems.entries()) {
        const groupFiles: File[] = [...stemVideos];
        const lowerStem = stem.toLowerCase();

        for (const img of images) {
          const imgStem = extractMediaStem(img.name).toLowerCase();
          if (imgStem === lowerStem) {
            groupFiles.push(img);
          }
        }

        projectGroups.push({
          groupName: stem,
          sourceType: 'flat_item',
          parentFolder: rootFolder,
          subfolderName: undefined,
          itemName: stem,
          files: groupFiles
        });
      }
    } else {
      projectGroups.push({
        groupName: rootFolder || 'Media',
        sourceType: 'flat_item',
        parentFolder: rootFolder,
        subfolderName: undefined,
        itemName: rootFolder || 'Media',
        files: validFiles
      });
    }
  }


  const defaultTime = safeFormatDateTime(getMinScheduleDate(), timezone);
  const items: BulkFolderItem[] = [];
  let index = 0;

  for (const group of projectGroups) {
    const parsedEntries = await mapWithConcurrency(group.files, 4, async (file): Promise<ParsedMediaEntry | null> => {
      const kind = getMediaKind(file);
      if (!kind) return null;

      const dimensions = await readMediaDimensions(file, kind);
      const width = dimensions?.width ?? 0;
      const height = dimensions?.height ?? 0;
      const aspect = width > 0 && height > 0 ? classifyMediaAspect(width, height) : null;

      return {
        file,
        kind,
        aspect,
        aspectLabel: formatAspectLabel(aspect, width, height),
        width,
        height
      };
    });
    const validEntries = parsedEntries.filter((entry): entry is ParsedMediaEntry => entry !== null);

    if (validEntries.length === 0) {
      continue;
    }

    const media = assignMediaByAspect(validEntries);

    const timing: Record<string, 'now' | 'schedule'> = {};
    const times: Record<string, string> = {};
    for (const asset of accessibleAssets) {
      timing[asset.id] = 'now';
      times[asset.id] = defaultTime;
    }

    const id =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `bulk-${index}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    items.push({
      id,
      folderName: group.groupName,
      sourceType: group.sourceType,
      parentFolder: group.parentFolder,
      subfolderName: group.subfolderName,
      itemName: group.itemName,
      ...media,
      caption: DEFAULT_CAPTION,
      firstComment: '',
      ytTitle: group.itemName || group.groupName || DEFAULT_YT_TITLE,
      ytDesc: DEFAULT_YT_DESC,
      ytTags: DEFAULT_YT_TAGS,
      ytFirstComment: '',
      selectedAssetIds: [...defaultAssetIds],
      timing,
      times,
      publishMode: 'now',
      scheduleTime: defaultTime
    });

    index += 1;
  }

  return items;
}
