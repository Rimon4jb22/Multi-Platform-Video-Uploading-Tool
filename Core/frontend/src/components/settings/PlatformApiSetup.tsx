import React, { useEffect, useState, useRef } from 'react';
import { useApp } from '../../context/AppContext';
import { canEditOAuthCallbackBase, canEditOAuthGateway, canExportOAuthJson } from '../../lib/rbac';
import {
  Save,
  ShieldCheck,
  Copy,
  Check,
  ExternalLink,
  Eye,
  EyeOff,
  Download,
  Upload,
  FileJson,
  CheckCircle2,
  AlertCircle,
  Trash2,
  Zap,
  Loader2,
  Globe,
  RotateCcw,
  Power,
} from 'lucide-react';
import { api, formatError, jsonBody } from '../../lib/api';
import { safeExternalUrl } from '../../lib/urlSafety';
import { PlatformIcon } from '../PlatformIcon';
import { PlatformType } from '../../types';

type PlatformConfig = {
  platform: PlatformType;
  clientId: string;
  instagramLoginClientId?: string;
  instagramLoginConfigured?: boolean;
  unifiedLoginConfigId?: string;
  unifiedLoginConfigured?: boolean;
  configured: boolean;
  hasApiKey: boolean;
  updatedAt: string | null;
  callbackUrl: string;
};

type PlatformForm = {
  clientId: string;
  clientSecret: string;
  apiKey: string;
  instagramLoginClientId: string;
  instagramLoginClientSecret: string;
  unifiedLoginConfigId: string;
};

type TunnelStatus = {
  active: boolean;
  tunnelUrl: string | null;
  managed?: boolean;
  localUrl: string;
  configs?: PlatformConfig[];
};

type CallbackBaseConfig = {
  callbackBaseUrl: string;
  source: 'custom' | 'automatic';
  configs: PlatformConfig[];
};

interface StagedBackup {
  fileName: string;
  fileSize: string;
  rawJson: any;
  callbackBaseUrl: string | null;
  socialAssetsCount: number;
  platforms: {
    name: PlatformType;
    clientId: string;
    hasSecret: boolean;
    hasApiKey: boolean;
    instagramLoginClientId?: string;
    hasInstagramLoginSecret?: boolean;
    unifiedLoginConfigId?: string;
  }[];
}

const platforms: {
  name: PlatformType;
  idLabel: string;
  secretLabel: string;
  apiKey?: boolean;
  help: string;
  scopes: string;
  docs: string;
}[] = [
  {
    name: 'Facebook',
    idLabel: 'Meta App ID',
    secretLabel: 'Meta App Secret',
    help: 'Register Facebook Login and Pages API in your Meta Developer Console.',
    scopes: 'pages_show_list, pages_read_engagement, pages_manage_posts, pages_manage_engagement, publish_video',
    docs: 'https://developers.facebook.com/docs/pages-api/'
  },
  {
    name: 'YouTube',
    idLabel: 'Google OAuth Client ID',
    secretLabel: 'Google OAuth Client Secret',
    apiKey: true,
    help: 'Enable YouTube Data API v3 in Google Cloud Console. Requires OAuth 2.0 Client credentials.',
    scopes: 'https://www.googleapis.com/auth/youtube.upload, https://www.googleapis.com/auth/youtube.readonly, https://www.googleapis.com/auth/youtube, https://www.googleapis.com/auth/youtube.force-ssl',
    docs: 'https://developers.google.com/youtube/data/guides/auth/server-side-web-apps'
  },
  {
    name: 'TikTok',
    idLabel: 'TikTok Client Key',
    secretLabel: 'TikTok Client Secret',
    help: 'Add Login Kit and Content Posting API products in TikTok Developer Portal.',
    scopes: 'user.info.basic, video.publish',
    docs: 'https://developers.tiktok.com/docs/en/content-posting-api-get-started'
  },
  {
    name: 'Instagram',
    idLabel: 'Meta App ID (Instagram)',
    secretLabel: 'Meta App Secret',
    help: 'Keep Facebook Login for Page-linked accounts, or use Unified Login for Instagram Professional accounts with or without a Facebook Page.',
    scopes: 'instagram_basic, instagram_content_publish, instagram_manage_comments, instagram_manage_insights',
    docs: 'https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/'
  },
];

const emptyForm: PlatformForm = {
  clientId: '', clientSecret: '', apiKey: '',
  instagramLoginClientId: '', instagramLoginClientSecret: '', unifiedLoginConfigId: '',
};

export const PlatformApiSetup: React.FC = () => {
  const { currentUser, settings } = useApp();
  const brandName = settings.workspaceName?.trim() || 'MPVUT';
  const canEditSecrets = canEditOAuthGateway(currentUser?.role);
  const canEditCallbackBase = canEditOAuthCallbackBase(currentUser?.role);
  const canExportSecrets = canExportOAuthJson(currentUser?.role);
  const [configs, setConfigs] = useState<PlatformConfig[]>([]);
  const [forms, setForms] = useState<Record<string, PlatformForm>>({});
  const [busy, setBusy] = useState<PlatformType | null>(null);
  const [message, setMessage] = useState('');
  const [copiedPlatform, setCopiedPlatform] = useState<string | null>(null);
  const [visibleSecrets, setVisibleSecrets] = useState<Record<string, boolean>>({});
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [stagedBackup, setStagedBackup] = useState<StagedBackup | null>(null);
  const [backupError, setBackupError] = useState<string | null>(null);
  const [tunnelStatus, setTunnelStatus] = useState<TunnelStatus | null>(null);
  const [tunnelBusy, setTunnelBusy] = useState<'start' | 'stop' | null>(null);
  const [callbackBaseUrl, setCallbackBaseUrl] = useState('');
  const [callbackBaseSource, setCallbackBaseSource] = useState<CallbackBaseConfig['source']>('automatic');
  const [callbackBusy, setCallbackBusy] = useState<'save' | 'clear' | null>(null);
  const [callbackFeedback, setCallbackFeedback] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const timersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);

  useEffect(() => {
    return () => {
      timersRef.current.forEach(clearTimeout);
      timersRef.current = [];
    };
  }, []);

  const scheduleTimer = (fn: () => void, delayMs: number) => {
    const id = setTimeout(() => {
      timersRef.current = timersRef.current.filter(t => t !== id);
      fn();
    }, delayMs);
    timersRef.current.push(id);
  };
  const [tunnelError, setTunnelError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const toggleSecret = (key: string) => {
    setVisibleSecrets(current => ({ ...current, [key]: !current[key] }));
  };

  const handleExportBackup = async () => {
    setExporting(true);
    setBackupError(null);
    try {
      const suggestedFilename = `smpmt_oauth_gateway_backup_${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}.json`;
      const res = await fetch('/api/platform-configs/export/', {
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) {
        throw new Error(`Export failed with HTTP ${res.status}`);
      }
      const blob = await res.blob();
      const contentDisposition = res.headers.get('Content-Disposition');
      let filename = suggestedFilename;
      if (contentDisposition) {
        const match = contentDisposition.match(/filename="?([^"]+)"?/);
        if (match && match[1]) filename = match[1];
      }

      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => window.URL.revokeObjectURL(url), 1000);
      setMessage(`✓ Backup download started: ${filename}. Check this browser’s Downloads.`);
    } catch (err) {
      const details = formatError(err, 'Failed to export Platform OAuth Gateway credentials.');
      setBackupError(`${details.message} (Code: ${details.code})`);
    } finally {
      setExporting(false);
    }
  };

  const handleFileSelected = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setBackupError(null);

    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const text = e.target?.result as string;
        const parsed = JSON.parse(text);
        if (Object.prototype.hasOwnProperty.call(parsed, 'callbackBaseUrl') && typeof parsed.callbackBaseUrl !== 'string') {
          throw new Error('Invalid JSON format: "callbackBaseUrl" must be a string.');
        }
        const callbackBaseUrl = typeof parsed.callbackBaseUrl === 'string' ? parsed.callbackBaseUrl : null;
        const rawSocialAssets = parsed.socialAssets ?? parsed.assets ?? [];
        if (!Array.isArray(rawSocialAssets)) {
          throw new Error('Invalid JSON format: "socialAssets" must be an array.');
        }
        const socialAssetsCount = rawSocialAssets.filter((asset: any) =>
          asset && typeof asset === 'object' && typeof asset.platform === 'string'
          && platforms.some(platform => platform.name.toLowerCase() === asset.platform.toLowerCase())
          && typeof asset.name === 'string' && asset.name.trim().length > 0,
        ).length;

        const platformsObj = parsed.platforms || parsed;
        if (!platformsObj || typeof platformsObj !== 'object') {
          throw new Error('Invalid JSON format: missing "platforms" object.');
        }

        const detected: StagedBackup['platforms'] = [];
        for (const p of platforms) {
          const pData = platformsObj[p.name] || platformsObj[p.name.toLowerCase()];
          if (pData && typeof pData === 'object') {
            const clientId = String(pData.clientId || pData.client_id || '').trim();
            const clientSecret = String(pData.clientSecret || pData.client_secret || '').trim();
            const apiKey = String(pData.apiKey || pData.api_key || '').trim();
            const instagramLoginClientId = String(pData.instagramLoginClientId || '').trim();
            const instagramLoginClientSecret = String(pData.instagramLoginClientSecret || '').trim();
            const unifiedLoginConfigId = String(pData.unifiedLoginConfigId || '').trim();
            if ((clientId && clientSecret) || (p.name === 'Instagram' && (instagramLoginClientId && instagramLoginClientSecret || unifiedLoginConfigId))) {
              detected.push({
                name: p.name,
                clientId,
                hasSecret: Boolean(clientSecret),
                hasApiKey: Boolean(apiKey),
                instagramLoginClientId,
                hasInstagramLoginSecret: Boolean(instagramLoginClientSecret),
                unifiedLoginConfigId,
              });
            }
          }
        }

        if (detected.length === 0 && callbackBaseUrl === null && socialAssetsCount === 0) {
          throw new Error('No restorable gateway settings, callback URL, or social assets found in this JSON file.');
        }

        const sizeStr = file.size < 1024 ? `${file.size} B` : `${(file.size / 1024).toFixed(1)} KB`;
        setStagedBackup({
          fileName: file.name,
          fileSize: sizeStr,
          rawJson: parsed,
          callbackBaseUrl,
          socialAssetsCount,
          platforms: detected,
        });
      } catch (err: any) {
        setBackupError(err.message || 'Failed to read or parse JSON backup file.');
        setStagedBackup(null);
      }
    };
    reader.onerror = () => {
      setBackupError('Failed to read the selected file.');
      setStagedBackup(null);
    };
    reader.readAsText(file);

    event.target.value = '';
  };

  const handleApplyRestore = async () => {
    if (!stagedBackup) return;
    setImporting(true);
    setBackupError(null);
    try {
      const res = await api<{
        detail: string;
        importedCount: number;
        importedAssetsCount?: number;
        updatedPlatforms: string[];
        configs: PlatformConfig[];
        callbackBaseUrl?: string;
        callbackBaseSource?: CallbackBaseConfig['source'];
      }>('platform-configs/import/', {
        method: 'POST',
        body: jsonBody(stagedBackup.rawJson),
      });

      if (res.configs) {
        setConfigs(res.configs);
        setForms(Object.fromEntries(res.configs.map(item => [item.platform, {
          ...emptyForm,
          clientId: item.clientId,
          instagramLoginClientId: item.instagramLoginClientId || '',
          unifiedLoginConfigId: item.unifiedLoginConfigId || '',
        }])));
      }
      // Older backend processes may not include callback-base fields in the
      // import response. Keep the value already loaded by the callback config
      // request instead of replacing it with undefined and crashing the view.
      if (typeof res.callbackBaseUrl === 'string') {
        setCallbackBaseUrl(res.callbackBaseUrl);
      }
      if (res.callbackBaseSource === 'custom' || res.callbackBaseSource === 'automatic') {
        setCallbackBaseSource(res.callbackBaseSource);
      }
      const callbackNote = stagedBackup.callbackBaseUrl === null
        ? ' Callback Base URL was not included in this backup; the current setting was kept.'
        : '';
      setMessage(`✓ ${res.detail}${callbackNote}`);
      setStagedBackup(null);
    } catch (err) {
      const details = formatError(err, 'Failed to restore OAuth Gateway configurations.');
      setBackupError(`${details.message} (Code: ${details.code})`);
    } finally {
      setImporting(false);
    }
  };

  useEffect(() => {
    api<PlatformConfig[]>('platform-configs/')
      .then(items => {
        setConfigs(items);
        setForms(Object.fromEntries(items.map(item => [item.platform, {
          ...emptyForm,
          clientId: item.clientId,
          instagramLoginClientId: item.instagramLoginClientId || '',
          unifiedLoginConfigId: item.unifiedLoginConfigId || '',
        }])));
      })
      .catch(error => {
        const details = formatError(error, 'Could not load saved platform configurations.');
        setMessage(`${details.message} (Code: ${details.code})`);
      });

    api<TunnelStatus>('platform-configs/https-tunnel/')
      .then(status => setTunnelStatus(status))
      .catch(() => {
        // Non-fatal: tunnel status card will show default local state
      });

    api<CallbackBaseConfig>('platform-configs/callback-base/')
      .then(config => {
        setCallbackBaseUrl(config.callbackBaseUrl);
        setCallbackBaseSource(config.source);
        setConfigs(config.configs);
      })
      .catch(error => {
        const details = formatError(error, 'Could not load the OAuth callback base URL.');
        setCallbackFeedback({ kind: 'error', text: `${details.message} (Code: ${details.code})` });
      });
  }, []);

  const saveCallbackBase = async (clear = false) => {
    const action = clear ? 'clear' : 'save';
    setCallbackBusy(action);
    setCallbackFeedback(null);
    try {
      const config = await api<CallbackBaseConfig>('platform-configs/callback-base/', {
        method: 'PUT',
        body: jsonBody({ callbackBaseUrl: clear ? '' : callbackBaseUrl }),
      });
      setCallbackBaseUrl(config.callbackBaseUrl);
      setCallbackBaseSource(config.source);
      setConfigs(config.configs);
      setCallbackFeedback({
        kind: 'success',
        text: clear
          ? 'Callback override cleared. Callback URLs now follow the active tunnel or this app’s address.'
          : 'Callback base URL saved and applied to all platform callback URLs.',
      });
    } catch (error) {
      const details = formatError(error, clear ? 'Could not clear the callback override.' : 'Could not save the callback base URL.');
      setCallbackFeedback({ kind: 'error', text: `${details.message} (Code: ${details.code})` });
    } finally {
      setCallbackBusy(null);
    }
  };

  const handleTunnelAction = async (action: 'start' | 'stop') => {
    setTunnelBusy(action);
    setTunnelError(null);
    try {
      const res = await api<TunnelStatus>('platform-configs/https-tunnel/', {
        method: 'POST',
        body: jsonBody({ action }),
      });
      setTunnelStatus(res);
      if (res.configs) {
        setConfigs(res.configs);
      }

      if (action === 'start' && res.tunnelUrl) {
        setMessage(`✓ HTTPS Tunnel active at ${res.tunnelUrl}. Callback URLs updated.`);
        const safeTunnelTarget = safeExternalUrl(`${res.tunnelUrl}/settings?tab=platform`);
        if (safeTunnelTarget && window.location.origin !== res.tunnelUrl) {
          scheduleTimer(() => {
            window.location.href = safeTunnelTarget;
          }, 500);
        }
      } else if (action === 'stop') {
        setMessage('✓ HTTPS Tunnel stopped. Returning to normal local mode.');
        const isLocalOrigin =
          window.location.hostname === '127.0.0.1' ||
          window.location.hostname === 'localhost';
        if (!isLocalOrigin && res.localUrl) {
          scheduleTimer(() => {
            window.location.href = `${res.localUrl}/settings?tab=platform`;
          }, 500);
        }
      }
    } catch (err) {
      const details = formatError(err, action === 'start' ? 'Failed to start HTTPS tunnel connection.' : 'Failed to stop HTTPS tunnel.');
      setTunnelError(`${details.message} (Code: ${details.code})`);
    } finally {
      setTunnelBusy(null);
    }
  };

  const updateForm = (platform: PlatformType, field: keyof PlatformForm, value: string) => {
    setForms(current => ({ ...current, [platform]: { ...(current[platform] || emptyForm), [field]: value } }));
  };

  const copyUrl = async (url: string, platform: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedPlatform(platform);
      scheduleTimer(() => setCopiedPlatform(null), 2000);
    } catch {
      setMessage('Could not access the clipboard. Copy the callback URL manually.');
    }
  };

  const save = async (event: React.FormEvent, platform: PlatformType) => {
    event.preventDefault();
    const form = forms[platform] || emptyForm;
    setBusy(platform);
    setMessage('');
    try {
      const saved = await api<PlatformConfig>('platform-configs/', {
        method: 'PUT',
        body: jsonBody({ platform, ...form }),
      });
      setConfigs(current => [...current.filter(item => item.platform !== platform), saved]);
      setForms(current => ({ ...current, [platform]: {
        ...emptyForm,
        clientId: saved.clientId,
        instagramLoginClientId: saved.instagramLoginClientId || '',
        unifiedLoginConfigId: saved.unifiedLoginConfigId || '',
      } }));
      setMessage(`✓ ${platform} credentials saved and encrypted at rest in local database.`);
    } catch (error) {
      const details = formatError(error, 'Could not save platform credentials.');
      setMessage(`${details.message} (Code: ${details.code})`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-6 text-xs">
      <div className="p-4 rounded-xl border border-indigo-100 dark:border-indigo-900/60 bg-indigo-50/50 dark:bg-indigo-950/20 text-indigo-900 dark:text-indigo-200 flex items-start gap-3">
        <ShieldCheck className="w-5 h-5 text-indigo-600 dark:text-indigo-400 shrink-0 mt-0.5" />
        <div className="space-y-1">
          <p className="font-semibold text-xs">Encrypted Developer App Configuration</p>
          <p className="text-[11px] leading-relaxed text-slate-600 dark:text-slate-300">
            Set your developer App IDs and secrets here. Sensitive tokens are encrypted at rest with project-local keys and are never exposed in browser storage. Copy each platform's OAuth callback URL into your developer app settings.
          </p>
        </div>
      </div>

      {message && (
        <div className="p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300 text-xs font-semibold">
          {message}
        </div>
      )}

      {/* ── BACKUP & QUICK RESTORE GATEWAY CONTROLS ── */}
      <div className="p-4 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs space-y-3.5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-3 border-b border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-indigo-50 dark:bg-indigo-950/60 flex items-center justify-center text-indigo-600 dark:text-indigo-400 shrink-0">
              <FileJson className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-xs font-bold text-slate-900 dark:text-white">
                OAuth Gateway Backup & Quick Restore
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {canExportSecrets
                  ? 'Download credentials and the callback base as JSON, or restore them after a reset or reinstall. Exports appear in this browser’s Downloads.'
                  : 'Select a previously exported JSON backup to restore gateway settings, callback URL, and connected Social Assets. JSON export is available only to Super Admin.'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {/* Export JSON Button (Super Admin only) */}
            {canExportSecrets && (
              <button
                type="button"
                onClick={handleExportBackup}
                disabled={exporting}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700/60 text-slate-700 dark:text-slate-200 text-[11px] font-semibold transition-colors disabled:opacity-50 cursor-pointer"
                title="Download all gateway settings as JSON backup"
              >
                {exporting ? <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-600" /> : <Download className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />}
                <span>{exporting ? 'Exporting…' : 'Export JSON Backup'}</span>
              </button>
            )}

            {/* Choose File Button */}
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              onChange={handleFileSelected}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={importing}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-indigo-200 dark:border-indigo-800/60 bg-indigo-50/60 dark:bg-indigo-950/30 hover:bg-indigo-100/60 dark:hover:bg-indigo-900/40 text-indigo-700 dark:text-indigo-300 text-[11px] font-semibold transition-colors disabled:opacity-50 cursor-pointer"
              title="Select a previously exported JSON backup file"
            >
              <Upload className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
              <span>Pick JSON File</span>
            </button>
          </div>
        </div>

        {/* Staged Backup File Preview & Setup Action */}
        {stagedBackup && (
          <div className="p-3.5 rounded-xl border border-indigo-200/90 dark:border-indigo-800/80 bg-gradient-to-r from-indigo-50/70 to-blue-50/40 dark:from-indigo-950/30 dark:to-slate-900/50 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <FileJson className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                <span className="font-semibold text-slate-800 dark:text-slate-200 text-xs">
                  {stagedBackup.fileName}
                </span>
                <span className="text-[10px] text-slate-400">
                  ({stagedBackup.fileSize})
                </span>
              </div>
              <button
                type="button"
                onClick={() => setStagedBackup(null)}
                className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 text-[11px] flex items-center gap-1 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Discard</span>
              </button>
            </div>

            <div className="space-y-1.5">
              <p className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                Found {stagedBackup.platforms.length} platform configuration(s) ready to restore:
              </p>
              {stagedBackup.callbackBaseUrl !== null && (
                <p className="text-[11px] text-slate-600 dark:text-slate-300">
                  OAuth Callback Base URL:{' '}
                  <span className="font-mono">
                    {stagedBackup.callbackBaseUrl || 'Automatic (no custom callback base)'}
                  </span>
                </p>
              )}
              {stagedBackup.callbackBaseUrl === null && (
                <p className="text-[11px] text-amber-700 dark:text-amber-300">
                  OAuth Callback Base URL: Not included in this older backup; the current setting will be kept.
                </p>
              )}
              <p className="text-[11px] text-slate-600 dark:text-slate-300">
                Social Assets ready to restore: <span className="font-semibold">{stagedBackup.socialAssetsCount}</span>
              </p>
              <div className="flex flex-wrap gap-2">
                {stagedBackup.platforms.map(p => (
                  <div
                    key={p.name}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-white dark:bg-slate-800 border border-indigo-100 dark:border-indigo-900/60 shadow-2xs text-[11px]"
                  >
                    <PlatformIcon platform={p.name} className="w-3.5 h-3.5 rounded" />
                    <span className="font-semibold text-slate-800 dark:text-slate-200">{p.name}</span>
                    <span className="text-[10px] font-mono text-slate-500 truncate max-w-[120px]">
                      {p.clientId.length > 14 ? `${p.clientId.slice(0, 7)}…${p.clientId.slice(-4)}` : p.clientId}
                    </span>
                    <CheckCircle2 className="w-3 h-3 text-emerald-500 shrink-0 ml-0.5" />
                  </div>
                ))}
              </div>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pt-2 border-t border-indigo-100/70 dark:border-indigo-900/40">
              <p className="text-[10px] text-amber-700 dark:text-amber-300">
                {`Clicking 'Setup & Apply Backup' restores all gateway settings, the callback base URL, and ${stagedBackup.socialAssetsCount} Social Asset(s) from this backup.`}
              </p>
              <button
                type="button"
                onClick={handleApplyRestore}
                disabled={importing || (stagedBackup.platforms.length === 0 && stagedBackup.socialAssetsCount === 0 && stagedBackup.callbackBaseUrl === null)}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-xs font-semibold shadow-xs transition-colors cursor-pointer shrink-0"
              >
                {importing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Zap className="w-3.5 h-3.5" />}
                <span>{importing ? 'Restoring…' : 'Setup & Apply Backup'}</span>
              </button>
            </div>
          </div>
        )}

        {backupError && (
          <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-300 text-xs flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{backupError}</span>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {platforms.map(platform => {
          const config = configs.find(item => item.platform === platform.name);
          const form = forms[platform.name] || emptyForm;

          return (
            <form
              key={platform.name}
              onSubmit={event => save(event, platform.name)}
              className="p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs space-y-4 flex flex-col justify-between"
            >
              <div className="space-y-3.5">
                <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
                  <div className="flex items-center gap-2.5">
                    <PlatformIcon platform={platform.name} className="w-6 h-6 rounded" />
                    <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                      {platform.name}
                    </h3>
                  </div>
                  <span
                    className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                      config?.configured
                        ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-900/40'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-500'
                    }`}
                  >
                    {config?.configured ? 'Configured' : 'Not setup'}
                  </span>
                </div>

                <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                  {platform.help}
                </p>

                {/* OAuth Callback URL with 1-click Copy */}
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                    OAuth Redirect / Callback URL
                  </label>
                  <div className="flex items-center gap-1.5">
                    <input
                      readOnly
                      value={config?.callbackUrl || `http://127.0.0.1:1028/api/oauth/${platform.name.toLowerCase()}/callback/`}
                      className="w-full text-[11px] font-mono px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300 select-all"
                    />
                    <button
                      type="button"
                      onClick={() => copyUrl(config?.callbackUrl || `http://127.0.0.1:1028/api/oauth/${platform.name.toLowerCase()}/callback/`, platform.name)}
                      className="px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 transition-colors shrink-0 flex items-center gap-1 text-[11px] font-semibold cursor-pointer"
                      title="Copy callback URL"
                    >
                      {copiedPlatform === platform.name ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedPlatform === platform.name ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>
                  {platform.name === 'YouTube' && (
                    <p className="mt-1 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                      Doesn&apos;t need HTTPS. Please configure it without HTTPS.
                    </p>
                  )}
                </div>

                {/* Client ID / App Key */}
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    {platform.idLabel}
                  </label>
                  <input
                    required={platform.name !== 'Instagram'}
                    disabled={!canEditSecrets}
                    value={form.clientId}
                    onChange={event => updateForm(platform.name, 'clientId', event.target.value)}
                    placeholder={`Enter ${platform.idLabel}`}
                    className="w-full text-xs px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 text-slate-900 dark:text-white focus:outline-none focus:border-indigo-600 disabled:opacity-70 disabled:cursor-not-allowed"
                    autoComplete="off"
                  />
                </div>

                {/* Client Secret */}
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    {platform.secretLabel}
                  </label>
                  <div className="relative">
                    <input
                      type={visibleSecrets[`${platform.name}-clientSecret`] ? 'text' : 'password'}
                      disabled={!canEditSecrets}
                      value={form.clientSecret}
                      onChange={event => updateForm(platform.name, 'clientSecret', event.target.value)}
                      placeholder={config?.configured ? '•••••••••••••••• (Saved — leave blank to keep)' : `Enter ${platform.secretLabel}`}
                      required={!config?.configured && platform.name !== 'Instagram'}
                      className="w-full text-xs pl-3 pr-9 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 text-slate-900 dark:text-white focus:outline-none focus:border-indigo-600 disabled:opacity-70 disabled:cursor-not-allowed"
                      autoComplete="new-password"
                    />
                    <button
                      type="button"
                      onClick={() => toggleSecret(`${platform.name}-clientSecret`)}
                      aria-label={visibleSecrets[`${platform.name}-clientSecret`] ? 'Hide password' : 'Show password'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 transition-colors cursor-pointer focus:outline-none"
                    >
                      {visibleSecrets[`${platform.name}-clientSecret`] ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>

                {platform.name === 'Instagram' && (
                  <div className="space-y-3 rounded-xl border border-fuchsia-100 dark:border-fuchsia-900/50 bg-fuchsia-50/40 dark:bg-fuchsia-950/10 p-3">
                    <div>
                      <p className="text-[11px] font-bold text-slate-800 dark:text-slate-100">Instagram API with Unified Login</p>
                      <p className="mt-1 text-[10px] leading-relaxed text-slate-500 dark:text-slate-400">
                        Create a Facebook Login for Business configuration in Meta → Instagram → API setup with Unified Login. Users choose their own business portfolio and Instagram account; the account does not need a Facebook Page.
                      </p>
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">Unified Login Configuration ID</label>
                      <input
                        disabled={!canEditSecrets}
                        value={form.unifiedLoginConfigId}
                        onChange={event => updateForm(platform.name, 'unifiedLoginConfigId', event.target.value)}
                        placeholder="Enter Meta config_id"
                        className="w-full text-xs px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 text-slate-900 dark:text-white focus:outline-none focus:border-indigo-600 disabled:opacity-70 disabled:cursor-not-allowed"
                        autoComplete="off"
                      />
                    </div>
                  </div>
                )}

                {/* Optional API Key for YouTube */}
                {platform.apiKey && (
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      YouTube Data API Key <span className="font-normal text-slate-400">(Optional read-only key)</span>
                    </label>
                    <div className="relative">
                      <input
                        type={visibleSecrets[`${platform.name}-apiKey`] ? 'text' : 'password'}
                        disabled={!canEditSecrets}
                        value={form.apiKey}
                        onChange={event => updateForm(platform.name, 'apiKey', event.target.value)}
                        placeholder={config?.hasApiKey ? '•••••••••••••••• (Saved)' : 'Optional read-only Google API Key'}
                        className="w-full text-xs pl-3 pr-9 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 text-slate-900 dark:text-white focus:outline-none focus:border-indigo-600 disabled:opacity-70 disabled:cursor-not-allowed"
                        autoComplete="new-password"
                      />
                      <button
                        type="button"
                        onClick={() => toggleSecret(`${platform.name}-apiKey`)}
                        aria-label={visibleSecrets[`${platform.name}-apiKey`] ? 'Hide password' : 'Show password'}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 transition-colors cursor-pointer focus:outline-none"
                      >
                        {visibleSecrets[`${platform.name}-apiKey`] ? (
                          <EyeOff className="w-4 h-4" />
                        ) : (
                          <Eye className="w-4 h-4" />
                        )}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between">
                <a
                  href={platform.docs}
                  target="_blank"
                  rel="noreferrer"
                  className="text-[11px] font-medium text-indigo-600 dark:text-indigo-400 hover:underline flex items-center gap-1"
                >
                  <span>Developer Docs</span>
                  <ExternalLink className="w-3 h-3" />
                </a>

                {canEditSecrets ? (
                  <button
                    type="submit"
                    disabled={busy === platform.name}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-xs font-semibold shadow-xs transition-colors cursor-pointer"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{busy === platform.name ? 'Saving…' : 'Save Credentials'}</span>
                  </button>
                ) : (
                  <span className="text-[11px] font-medium text-slate-400">
                    Only a Super Admin can edit developer credentials (use JSON restore for backups)
                  </span>
                )}
              </div>
            </form>
          );
        })}
      </div>

      {/* HTTPS Tunnel Connection Control Section */}
      <div className="p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <div
              className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                tunnelStatus?.active
                  ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400'
                  : 'bg-indigo-50 dark:bg-indigo-950/50 text-indigo-600 dark:text-indigo-400'
              }`}
            >
              <Globe className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="font-bold text-slate-900 dark:text-white text-sm">
                  Temporary HTTPS Tunnel Connection
                </h3>
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wide ${
                    tunnelStatus?.active
                      ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300'
                      : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      tunnelStatus?.active ? 'bg-emerald-500 animate-pulse' : 'bg-slate-400'
                    }`}
                  />
                  {tunnelStatus?.active ? 'HTTPS Active' : 'Local HTTP Mode'}
                </span>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
                Start a temporary Cloudflare HTTPS tunnel when you need temporary public HTTPS access. If no Callback Base URL override is set, OAuth callback URLs use the active tunnel while it is running.
              </p>
            </div>
          </div>
        </div>

        {tunnelStatus?.active && tunnelStatus.tunnelUrl && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200/80 dark:border-emerald-900/60">
            <div className="min-w-0">
              <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                Active Temporary HTTPS URL
              </p>
              <p className="text-xs font-mono text-emerald-900 dark:text-emerald-200 truncate">
                {tunnelStatus.tunnelUrl}
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => copyUrl(tunnelStatus.tunnelUrl!, 'https-tunnel')}
                className="px-2.5 py-1.5 rounded-lg border border-emerald-300/80 dark:border-emerald-800 bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/60 text-[11px] font-semibold flex items-center gap-1 cursor-pointer transition-colors"
              >
                {copiedPlatform === 'https-tunnel' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedPlatform === 'https-tunnel' ? 'Copied' : 'Copy URL'}</span>
              </button>
              {safeExternalUrl(`${tunnelStatus.tunnelUrl}/settings?tab=platform`) && (
                <a
                  href={safeExternalUrl(`${tunnelStatus.tunnelUrl}/settings?tab=platform`)}
                  className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold flex items-center gap-1 transition-colors"
                >
                  <span>Open HTTPS</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>
          </div>
        )}

        {tunnelError && (
          <div className="flex items-start gap-2 px-3.5 py-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{tunnelError}</span>
          </div>
        )}

        <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={tunnelBusy !== null}
            onClick={() => handleTunnelAction('start')}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-xs font-semibold shadow-xs transition-colors cursor-pointer"
          >
            {tunnelBusy === 'start' ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <RotateCcw className="w-4 h-4" />
            )}
            <span>
              {tunnelBusy === 'start'
                ? 'Starting HTTPS Tunnel…'
                : 'Restart with HTTPS Connection'}
            </span>
          </button>

          <button
            type="button"
            disabled={tunnelBusy !== null || !tunnelStatus?.active}
            onClick={() => handleTunnelAction('stop')}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700/70 disabled:opacity-50 text-slate-700 dark:text-slate-200 text-xs font-semibold transition-colors cursor-pointer"
          >
            {tunnelBusy === 'stop' ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Power className="w-4 h-4 text-rose-500" />
            )}
            <span>
              {tunnelBusy === 'stop'
                ? 'Stopping HTTPS Tunnel…'
                : 'Stop HTTPS & Restart Normally'}
            </span>
          </button>
        </div>
      </div>

      {/* Fixed OAuth callback base is independent of the temporary tunnel above. */}
      <div className="p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs space-y-4">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0 bg-indigo-50 dark:bg-indigo-950/50 text-indigo-600 dark:text-indigo-400">
            <Globe className="w-5 h-5" aria-hidden="true" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="font-bold text-slate-900 dark:text-white text-sm">OAuth Callback Base URL</h3>
              <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wide bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                {callbackBaseSource === 'custom' ? 'Custom relay' : 'Automatic'}
              </span>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
              Optional fixed HTTPS relay domain used to build all platform callback URLs. Saving applies immediately; add each displayed callback URL to its provider’s developer settings. Clearing returns to the active temporary tunnel or this app’s address.
            </p>
          </div>
        </div>

        {callbackFeedback && (
          <div
            role={callbackFeedback.kind === 'error' ? 'alert' : 'status'}
            aria-live="polite"
            className={`p-3 rounded-lg border text-xs font-semibold ${
              callbackFeedback.kind === 'error'
                ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300'
                : 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300'
            }`}
          >
            {callbackFeedback.text}
          </div>
        )}

        <div>
          <label htmlFor="oauth-callback-base-url" className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
            Callback Base URL
          </label>
          <input
            id="oauth-callback-base-url"
            type="url"
            inputMode="url"
            autoComplete="url"
            spellCheck={false}
            maxLength={255}
            readOnly={!canEditCallbackBase}
            value={callbackBaseUrl}
            onChange={event => setCallbackBaseUrl(event.target.value)}
            placeholder="https://oauth.example.com"
            aria-describedby="oauth-callback-base-help"
            className="w-full text-xs font-mono px-3 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 text-slate-900 dark:text-white focus:outline-none focus:border-indigo-600 read-only:opacity-80"
          />
          <p id="oauth-callback-base-help" className="mt-1 text-[10px] text-slate-500 dark:text-slate-400">
            Enter an HTTPS domain only, without a path. It must already serve {brandName}’s static OAuth relay pages; this setting does not configure DNS or hosting. Clear Override returns to automatic callback URLs.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 dark:border-slate-800 pt-3">
          <button
            type="button"
            onClick={() => void saveCallbackBase(false)}
            disabled={!canEditCallbackBase || callbackBusy !== null || !callbackBaseUrl.trim()}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-semibold shadow-xs transition-colors cursor-pointer"
          >
            {callbackBusy === 'save' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            <span>{callbackBusy === 'save' ? 'Saving…' : 'Save Callback URL'}</span>
          </button>
          <button
            type="button"
            onClick={() => void saveCallbackBase(true)}
            disabled={!canEditCallbackBase || callbackBusy !== null || callbackBaseSource === 'automatic'}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700/70 disabled:opacity-50 text-slate-700 dark:text-slate-200 text-xs font-semibold transition-colors cursor-pointer"
          >
            {callbackBusy === 'clear' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Power className="w-4 h-4 text-rose-500" />}
            <span>{callbackBusy === 'clear' ? 'Clearing…' : 'Clear Override'}</span>
          </button>
          {!canEditCallbackBase && (
            <span className="text-[10px] text-slate-500 dark:text-slate-400">A Manager or Super Admin can change this setting.</span>
          )}
        </div>
      </div>
    </div>
  );
};
