import React, { useState, useEffect } from 'react';
import { SocialAsset, SocialAssetInput, PlatformType } from '../../types';
import { X, Trash2 } from 'lucide-react';
import { PlatformIcon } from '../PlatformIcon';
import { useAccessibleDialog } from '../../hooks/useAccessibleDialog';

interface AssetModalProps {
  asset: SocialAsset | null;
  readOnly?: boolean;
  onClose: () => void;
  onSave: (assetData: SocialAssetInput) => Promise<boolean>;
  onDelete?: (id: string) => Promise<boolean>;
}

export const AssetModal: React.FC<AssetModalProps> = ({
  asset,
  readOnly = false,
  onClose,
  onSave,
  onDelete
}) => {
  const [platform, setPlatform] = useState<PlatformType>(asset?.platform || 'Facebook');
  const [isConfirmingDelete, setIsConfirmingDelete] = useState<boolean>(false);
  const [name, setName] = useState<string>(asset?.name || '');
  const [handle, setHandle] = useState<string>(asset?.handle || '');
  const [isSaving, setIsSaving] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const dialogRef = useAccessibleDialog(onClose);

  useEffect(() => {
    if (asset) {
      setPlatform(asset.platform);
      setName(asset.name);
      setHandle(asset.handle);
    }
  }, [asset]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || isSaving) return;

    const assetData: SocialAssetInput = asset ? {
        ...asset,
        platform,
        name,
        handle: handle || `@${name.toLowerCase().replace(/\s+/g, '')}`,
        status: asset.status,
      } : {
        platform,
        name,
        handle: handle || `@${name.toLowerCase().replace(/\s+/g, '')}`,
        status: 'Disconnected',
        icon: platform === 'Facebook' ? 'f' : platform === 'YouTube' ? '▶' : platform === 'TikTok' ? '♪' : '◎',
      };
    setIsSaving(true);
    try {
      if (await onSave(assetData)) onClose();
    } finally {
      setIsSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!asset || !onDelete || isDeleting) return;
    if (!isConfirmingDelete) { setIsConfirmingDelete(true); return; }
    setIsDeleting(true);
    try { if (await onDelete(asset.id)) onClose(); }
    finally { setIsDeleting(false); }
  };

  return (
    <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="asset-dialog-title" tabIndex={-1} className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
      <div className="w-full max-w-lg rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        
        <div className="p-5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
          <h2 id="asset-dialog-title" className="text-base font-bold text-slate-900 dark:text-white">
            {asset ? `⚙️ Manage Destination: ${asset.name}` : '＋ Add a Social Destination'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close destination dialog"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        
        <form onSubmit={handleSubmit} className="p-5 overflow-y-auto space-y-4 text-xs">
          
          <div>
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block mb-2">
              Select Platform
            </label>
            <div className="grid grid-cols-4 gap-2">
              {(['Facebook', 'YouTube', 'TikTok', 'Instagram'] as PlatformType[]).map(p => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setPlatform(p)}
                  className={`p-2.5 rounded-xl border text-center flex flex-col items-center gap-1.5 transition-all ${
                    platform === p
                      ? 'border-indigo-600 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 font-semibold shadow-2xs'
                      : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-50'
                  }`}
                >
                  <span className="w-6 h-6 rounded-md bg-white dark:bg-slate-800 shadow-2xs flex items-center justify-center font-bold text-xs">
                    <PlatformIcon platform={p} className="w-4 h-4" />
                  </span>
                  <span className="text-[11px]">{p}</span>
                </button>
              ))}
            </div>
          </div>

          
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block mb-1">
                Asset / Channel / Page Name <span className="text-rose-500">*</span>
              </label>
              <input
                data-modal-initial-focus
                type="text"
                required
                disabled={readOnly}
                placeholder="e.g. Northstar Media"
                value={name}
                onChange={e => setName(e.target.value)}
                className="w-full text-xs px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 text-slate-900 dark:text-white focus:outline-none focus:border-indigo-600 disabled:opacity-60"
              />
            </div>
            <div>
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block mb-1">
                Handle or URL
              </label>
              <input
                type="text"
                disabled={readOnly}
                placeholder="e.g. @northstar.media or youtube.com/@channel"
                value={handle}
                onChange={e => setHandle(e.target.value)}
                className="w-full text-xs px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 text-slate-900 dark:text-white focus:outline-none focus:border-indigo-600 disabled:opacity-60"
              />
            </div>
          </div>

          
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3">
            <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-100">Account authorization</h3>
            <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
              Save this destination first, then click <strong>Connect Account</strong> on its card to sign in with the platform.
              Developer app credentials are managed under <strong>Settings → Platform API &amp; OAuth Setup</strong>.
              Your account tokens are encrypted and stored automatically — no manual token entry needed.
            </p>
          </div>

          
          <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between">
            {!readOnly && asset && onDelete ? (
              <button
                type="button"
                onClick={handleDelete}
                disabled={isDeleting}
                className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg transition-colors ${
                  isConfirmingDelete
                    ? 'bg-rose-600 text-white hover:bg-rose-700 animate-pulse'
                    : 'text-rose-600 hover:text-rose-700 hover:bg-rose-50 dark:hover:bg-rose-950/40'
                }`}
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{isDeleting ? 'Removing…' : isConfirmingDelete ? 'Click again to disconnect' : 'Disconnect & Remove'}</span>
              </button>
            ) : (
              <div />
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                {readOnly ? 'Close' : 'Cancel'}
              </button>
              {!readOnly && (
                <button
                  type="submit"
                  disabled={isSaving}
                  className="px-4 py-2 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs"
                >
                  {isSaving ? 'Saving…' : asset ? 'Save Changes' : 'Save Destination'}
                </button>
              )}
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
