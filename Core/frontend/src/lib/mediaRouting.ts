import type { ContentDraft, MediaAspect, PlatformType, SocialAsset } from '../types';

export function classifyMediaAspect(width: number, height: number): MediaAspect | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  const ratio = width / height;
  const options: [MediaAspect, number][] = [['square', 1], ['portrait', 9 / 16], ['landscape', 16 / 9]];
  const match = options.map(([aspect, expected]) => ({ aspect, error: Math.abs(ratio - expected) / expected }))
    .sort((a, b) => a.error - b.error)[0];
  return match.error <= 0.08 ? match.aspect : null;
}

export function hasPortraitThumbnailForLandscapeVideo(
  videoAspect: MediaAspect | null,
  thumbnailAspect: MediaAspect | null
): boolean {
  return videoAspect === 'landscape' && thumbnailAspect === 'portrait';
}

export function hasVideoForPlatform(draft: ContentDraft, platform: PlatformType): boolean {
  const supportedAspects = platform === 'YouTube'
    ? ['landscape', 'portrait']
    : ['portrait', 'square', 'landscape'];
  const importedVideo = (draft.mediaVariants || []).some(variant =>
    variant.mediaKind === 'video' && supportedAspects.includes(variant.aspectRatio)
      && draft.mediaSelections?.video?.[variant.aspectRatio] !== -1
  ) || (draft.existingMediaVariants || []).some(variant =>
    variant.mediaKind === 'video' && supportedAspects.includes(variant.aspectRatio)
      && draft.mediaSelections?.video?.[variant.aspectRatio] !== -1
  );
  if (importedVideo) return true;

  return platform === 'YouTube'
    ? Boolean(draft.youtubeFile || draft.youtubeFileName)
    : Boolean(draft.verticalFile || draft.verticalFileName);
}

export function getMissingVideoDestinations(draft: ContentDraft, assets: SocialAsset[]): SocialAsset[] {
  return assets.filter(asset =>
    draft.selectedAssetIds.includes(asset.id) && !hasVideoForPlatform(draft, asset.platform)
  );
}

export function describeMissingVideoDestinations(assets: SocialAsset[]): string {
  return assets.map(asset => `${asset.platform} “${asset.name}”`).join(', ');
}
