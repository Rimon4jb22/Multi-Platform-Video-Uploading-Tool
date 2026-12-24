import React, { useState, useEffect, useRef } from 'react';
import { useApp } from '../../context/AppContext';
import { ContentCategory } from '../../types';
import {
  Globe,
  Save,
  KeyRound,
  ShieldCheck,
  Server,
  Sliders,
  RefreshCw,
  Trash2,
  Download,
  Upload,
  FileJson,
  Zap,
  AlertCircle,
  Loader2,
  Clock,
  HardDrive,
  Terminal,
  Info,
  Plus,
  X,
  Lock
} from 'lucide-react';
import { PlatformApiSetup } from './PlatformApiSetup';
import { ConfirmDialog } from '../modals/ConfirmDialog';
import { api, formatError } from '../../lib/api';
import { canEditBrandName } from '../../lib/rbac';

export const SettingsPage: React.FC = () => {
  const {
    currentUser,
    settings,
    updateSettings,
    appVersion,
    appBuild,
    databaseEngine,
    systemInfo,
    showToast,
    retryAllFailed,
    refreshWorkspace
  } = useApp();

  const [activeTab, setActiveTab] = useState<'general' | 'automation' | 'platform' | 'system'>(() => {
    if (typeof window !== 'undefined') {
      const tab = new URLSearchParams(window.location.search).get('tab');
      if (tab === 'general' || tab === 'automation' || tab === 'platform' || tab === 'system') {
        return tab;
      }
    }
    return 'general';
  });

  const canChangeBrandName = canEditBrandName(currentUser?.role);
  const brandName = settings.workspaceName?.trim() || 'MPVUT';


  const [wsName, setWsName] = useState<string>(settings.workspaceName);
  const [tz, setTz] = useState<string>(settings.timezone);
  const [defaultCat, setDefaultCat] = useState<ContentCategory>(settings.defaultCategory);


  const [retryTemp, setRetryTemp] = useState<boolean>(settings.retryTemporaryFailures);
  const [enableOnlineVideoUrl, setEnableOnlineVideoUrl] = useState<boolean>(Boolean(settings.enableOnlineVideoUrl));
  const [enableSeoAndInstantPublish, setEnableSeoAndInstantPublish] = useState<boolean>(Boolean(settings.enableSeoAndInstantPublish));
  const [contentCategories, setContentCategories] = useState<string[]>(
    settings.contentCategories?.length ? settings.contentCategories : ['News Media']
  );
  const [newCategoryInput, setNewCategoryInput] = useState<string>('');
  const [reqReview, setReqReview] = useState<boolean>(settings.requireReview);

  const [isSaving, setIsSaving] = useState(false);
  const [isRetryingAll, setIsRetryingAll] = useState(false);
  const [isPurging, setIsPurging] = useState(false);
  const [isPurgeConfirmOpen, setIsPurgeConfirmOpen] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [isRestoringBackup, setIsRestoringBackup] = useState(false);
  const [restoreBackupError, setRestoreBackupError] = useState<string | null>(null);
  const [stagedStudioBackup, setStagedStudioBackup] = useState<{
    file: File;
    fileName: string;
    fileSize: string;
    exportedAt: string | null;
    hasWorkspace: boolean;
    membersCount: number;
    assetsCount: number;
    contentsCount: number;
    jobsCount: number;
  } | null>(null);
  const backupFileInputRef = useRef<HTMLInputElement | null>(null);


  const [currentTimeStr, setCurrentTimeStr] = useState('');
  useEffect(() => {
    const updateTime = () => {
      try {
        const now = new Date();
        const formatter = new Intl.DateTimeFormat('en-US', {
          timeZone: tz,
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          hour12: true,
          timeZoneName: 'short'
        });
        setCurrentTimeStr(formatter.format(now));
      } catch {
        setCurrentTimeStr('');
      }
    };
    updateTime();
    const timer = setInterval(updateTime, 1000);
    return () => clearInterval(timer);
  }, [tz]);


  useEffect(() => {
    setWsName(settings.workspaceName);
    setTz(settings.timezone);
    setDefaultCat(settings.defaultCategory);
    setRetryTemp(settings.retryTemporaryFailures);
    setEnableOnlineVideoUrl(Boolean(settings.enableOnlineVideoUrl));
    setEnableSeoAndInstantPublish(Boolean(settings.enableSeoAndInstantPublish));
    setContentCategories(
      settings.contentCategories?.length ? settings.contentCategories : ['News Media']
    );
    setReqReview(settings.requireReview);
  }, [settings]);

  const handleAddCategory = () => {
    const trimmed = newCategoryInput.trim();
    if (!trimmed) return;
    if (contentCategories.some(cat => cat.toLowerCase() === trimmed.toLowerCase())) {
      showToast('This content category already exists.', 'error');
      return;
    }
    setContentCategories(prev => [...prev, trimmed]);
    setNewCategoryInput('');
  };

  const handleRemoveCategory = (target: string) => {
    if (target === 'News Media') return;
    const next = contentCategories.filter(cat => cat !== target);
    setContentCategories(next);
    if (defaultCat === target) {
      setDefaultCat('News Media');
    }
  };

  const handleSaveSettings = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setIsSaving(true);
    try {
      const normalizedCategories = contentCategories.includes('News Media')
        ? contentCategories
        : ['News Media', ...contentCategories];
      const safeDefaultCat = normalizedCategories.includes(defaultCat)
        ? defaultCat
        : 'News Media';
      await updateSettings({
        workspaceName: canChangeBrandName ? (wsName.trim() || brandName) : settings.workspaceName,
        timezone: tz,
        defaultCategory: safeDefaultCat,
        requireReview: reqReview,
        retryTemporaryFailures: retryTemp,
        notifyOnFailure: settings.notifyOnFailure,
        autoPublish: settings.autoPublish,
        enableOnlineVideoUrl,
        enableSeoAndInstantPublish,
        contentCategories: normalizedCategories
      });
    } catch {

    } finally {
      setIsSaving(false);
    }
  };

  const handleRetryAll = async () => {
    setIsRetryingAll(true);
    try {
      await retryAllFailed();
    } finally {
      setIsRetryingAll(false);
    }
  };

  const handlePurgeCache = async () => {
    setIsPurging(true);
    try {
      const res = await api<{ message: string }>('admin/purge-cache/', { method: 'POST' });
      await refreshWorkspace();
      showToast(res.message || 'Temporary cache cleared', 'success');
    } catch (err) {
      const details = formatError(err, 'Could not purge temporary cache');
      showToast(details.message, 'error');
    } finally {
      setIsPurging(false);
      setIsPurgeConfirmOpen(false);
    }
  };

  const handleExportBackup = async () => {
    setIsExporting(true);
    try {
      const res = await fetch('/api/admin/export-backup/', { credentials: 'same-origin' });
      if (!res.ok) throw new Error('Backup download failed');
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `smpmt_studio_backup_${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
      showToast('Studio data backup downloaded successfully', 'success');
    } catch {
      showToast('Failed to download backup', 'error');
    } finally {
      setIsExporting(false);
    }
  };

  const handleBackupFileSelected = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setRestoreBackupError(null);

    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const text = e.target?.result as string;
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('Invalid JSON format: expected a Studio backup object.');
        }

        const hasWorkspace = Boolean(parsed.workspace && typeof parsed.workspace === 'object' && Object.keys(parsed.workspace).length > 0);
        const membersCount = Array.isArray(parsed.members) ? parsed.members.length : 0;
        const assetsCount = Array.isArray(parsed.assets) ? parsed.assets.length : 0;
        const contentsCount = Array.isArray(parsed.contents) ? parsed.contents.length : 0;
        const jobsCount = Array.isArray(parsed.jobs) ? parsed.jobs.length : 0;

        if (!hasWorkspace && membersCount === 0 && assetsCount === 0 && contentsCount === 0 && jobsCount === 0) {
          throw new Error('No restorable studio data (workspace, members, assets, contents, or jobs) found in this JSON file.');
        }

        const fileSize = file.size < 1024 ? `${file.size} B` : file.size < 1024 * 1024 ? `${(file.size / 1024).toFixed(1)} KB` : `${(file.size / (1024 * 1024)).toFixed(2)} MB`;
        setStagedStudioBackup({
          file,
          fileName: file.name,
          fileSize,
          exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : null,
          hasWorkspace,
          membersCount,
          assetsCount,
          contentsCount,
          jobsCount,
        });
      } catch (err: any) {
        setRestoreBackupError(err?.message || 'Failed to read or parse Studio backup JSON file.');
        setStagedStudioBackup(null);
      }
    };
    reader.onerror = () => {
      setRestoreBackupError('Failed to read the selected backup file.');
      setStagedStudioBackup(null);
    };
    reader.readAsText(file);
    event.target.value = '';
  };

  const handleApplyStudioRestore = async () => {
    if (!stagedStudioBackup) return;
    setIsRestoringBackup(true);
    setRestoreBackupError(null);
    try {
      const formData = new FormData();
      formData.append('file', stagedStudioBackup.file);
      const res = await api<{ detail: string }>('admin/restore-backup/', {
        method: 'POST',
        body: formData,
      });
      await refreshWorkspace();
      showToast(res.detail || 'Studio backup restored successfully', 'success');
      setStagedStudioBackup(null);
    } catch (err) {
      const details = formatError(err, 'Failed to restore Studio backup.');
      setRestoreBackupError(`${details.message} (Code: ${details.code})`);
      showToast(details.message, 'error');
    } finally {
      setIsRestoringBackup(false);
    }
  };

  const formatBytes = (bytes = 0) => {
    if (!bytes || bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  };

  return (
    <div className="max-w-5xl space-y-6">
      
      <div className="pb-4 border-b border-slate-200/80 dark:border-slate-800/80 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-2xl font-bold font-display text-slate-900 dark:text-white tracking-tight">
              Super Admin Settings & Control Center
            </h1>
            <span className="text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200/60 dark:border-indigo-900/40">
              Manager & Super Admin
            </span>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Configure studio identity, delivery automation rules, master developer API gateways, and maintenance operations.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span className="font-mono text-[11px] font-bold px-3 py-1 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
            {appVersion} ({appBuild})
          </span>
        </div>
      </div>

      
      <div className="flex flex-wrap items-center gap-1.5 p-1 rounded-xl bg-slate-100 dark:bg-slate-800/60 border border-slate-200/60 dark:border-slate-700/60 w-fit text-xs font-semibold">
        <button
          onClick={() => setActiveTab('general')}
          className={`flex items-center gap-2 px-3.5 py-2 rounded-lg transition-all cursor-pointer ${
            activeTab === 'general'
              ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-2xs'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          <Sliders className="w-3.5 h-3.5" />
          <span>Studio & Defaults</span>
        </button>

        <button
          onClick={() => setActiveTab('automation')}
          className={`flex items-center gap-2 px-3.5 py-2 rounded-lg transition-all cursor-pointer ${
            activeTab === 'automation'
              ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-2xs'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          <ShieldCheck className="w-3.5 h-3.5" />
          <span>Publishing & Queue Engine</span>
        </button>

        <button
          onClick={() => setActiveTab('platform')}
          className={`flex items-center gap-2 px-3.5 py-2 rounded-lg transition-all cursor-pointer ${
            activeTab === 'platform'
              ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-2xs'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          <KeyRound className="w-3.5 h-3.5" />
          <span>Platform OAuth Gateways</span>
        </button>

        <button
          onClick={() => setActiveTab('system')}
          className={`flex items-center gap-2 px-3.5 py-2 rounded-lg transition-all cursor-pointer ${
            activeTab === 'system'
              ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-2xs'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          <Server className="w-3.5 h-3.5" />
          <span>Admin Maintenance & Diagnostics</span>
        </button>
      </div>

      
      {activeTab === 'general' && (
        <form onSubmit={handleSaveSettings} className="space-y-6 text-xs">
          
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            <div className="p-4 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs">
              <span className="text-[11px] text-slate-400 font-medium">Active Team</span>
              <div className="text-xl font-extrabold text-slate-900 dark:text-white mt-1">
                {systemInfo?.counts?.members ?? '—'}
              </div>
            </div>
            <div className="p-4 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs">
              <span className="text-[11px] text-slate-400 font-medium">Connected Assets</span>
              <div className="text-xl font-extrabold text-slate-900 dark:text-white mt-1">
                {systemInfo?.counts?.assets ?? '—'}
              </div>
            </div>
            <div className="p-4 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs">
              <span className="text-[11px] text-slate-400 font-medium">Content Library</span>
              <div className="text-xl font-extrabold text-slate-900 dark:text-white mt-1">
                {systemInfo?.counts?.contents ?? '—'}
              </div>
            </div>
            <div className="p-4 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs">
              <span className="text-[11px] text-slate-400 font-medium">Publishing Jobs</span>
              <div className="text-xl font-extrabold text-indigo-600 dark:text-indigo-400 mt-1">
                {systemInfo?.counts?.jobs ?? '—'}
              </div>
            </div>
          </div>

          <div className="p-6 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs space-y-6">
            <div className="flex items-center gap-2 pb-3 border-b border-slate-100 dark:border-slate-800/80">
              <Globe className="w-4 h-4 text-indigo-600" />
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                Studio Workspace Parameters
              </h2>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              
              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <label className="font-semibold text-slate-700 dark:text-slate-300">
                    Software Brand Name
                  </label>
                  <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border border-amber-200/70 dark:border-amber-900/50">
                    <Lock className="w-2.5 h-2.5" />
                    <span>Super Admin only</span>
                  </span>
                </div>
                <input
                  type="text"
                  value={wsName}
                  onChange={e => setWsName(e.target.value)}
                  disabled={!canChangeBrandName}
                  className="w-full text-xs px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 text-slate-900 dark:text-white focus:outline-none focus:border-indigo-600 disabled:opacity-60 disabled:cursor-not-allowed"
                  placeholder="e.g. MPVUT"
                />
                <p className="text-[11px] text-slate-400 mt-1">
                  {canChangeBrandName
                    ? 'Applies system-wide across the sidebar, browser title, sign-in screen, and PDF reports.'
                    : 'Only a Super Admin can change the software brand name.'}
                </p>
              </div>

              
              <div>
                <label className="font-semibold text-slate-700 dark:text-slate-300 block mb-1.5">
                  Default Content Category
                </label>
                <select
                  value={contentCategories.includes(defaultCat) ? defaultCat : 'News Media'}
                  onChange={e => setDefaultCat(e.target.value as ContentCategory)}
                  className="w-full text-xs px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 text-slate-900 dark:text-white focus:outline-none focus:border-indigo-600"
                >
                  {contentCategories.map(category => (
                    <option key={category} value={category}>
                      {category}
                    </option>
                  ))}
                </select>
                <p className="text-[11px] text-slate-400 mt-1">
                  Initial category pre-selected when authors create new video posts.
                </p>
              </div>

              
              <div className="md:col-span-2">
                <div className="flex items-center justify-between mb-1.5">
                  <label className="font-semibold text-slate-700 dark:text-slate-300">
                    Master Scheduling Timezone
                  </label>
                  {currentTimeStr && (
                    <span className="flex items-center gap-1.5 font-mono text-[11px] text-indigo-600 dark:text-indigo-400 font-semibold bg-indigo-50 dark:bg-indigo-950/60 px-2.5 py-0.5 rounded-full border border-indigo-200/60 dark:border-indigo-900/40">
                      <Clock className="w-3 h-3" />
                      <span>{currentTimeStr}</span>
                    </span>
                  )}
                </div>
                <select
                  value={tz}
                  onChange={e => setTz(e.target.value)}
                  className="w-full text-xs px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 text-slate-900 dark:text-white focus:outline-none focus:border-indigo-600"
                >
                  <option value="Asia/Dhaka">Asia/Dhaka (GMT+06:00 - Bangladesh Standard Time)</option>
                  <option value="UTC">UTC (Universal Coordinated Time)</option>
                  <option value="Asia/Kolkata">Asia/Kolkata (GMT+05:30 - Indian Standard Time)</option>
                  <option value="Asia/Singapore">Asia/Singapore (GMT+08:00 - Singapore Time)</option>
                  <option value="Asia/Dubai">Asia/Dubai (GMT+04:00 - Gulf Standard Time)</option>
                  <option value="Europe/London">Europe/London (GMT/BST - UK Time)</option>
                  <option value="America/New_York">America/New_York (EST/EDT - US Eastern Time)</option>
                  <option value="America/Los_Angeles">America/Los_Angeles (PST/PDT - US Pacific Time)</option>
                </select>
                <p className="text-[11px] text-slate-400 mt-1">
                  All publishing calendar dates, video schedules, and automated execution windows strictly follow this timezone.
                </p>
              </div>
            </div>

            <div className="pt-4 border-t border-slate-100 dark:border-slate-800/80 flex justify-end">
              <button
                type="submit"
                disabled={isSaving}
                className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-bold rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs transition-colors cursor-pointer"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{isSaving ? 'Saving…' : 'Save Studio Parameters'}</span>
              </button>
            </div>
          </div>
        </form>
      )}

      
      {activeTab === 'automation' && (
        <form onSubmit={handleSaveSettings} className="space-y-6 text-xs">
          <div className="p-4 rounded-xl border border-indigo-100 dark:border-indigo-900/60 bg-indigo-50/50 dark:bg-indigo-950/20 text-indigo-900 dark:text-indigo-200 flex items-start gap-3">
            <Info className="w-5 h-5 text-indigo-600 dark:text-indigo-400 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="font-semibold text-xs">Automated Publishing Pipeline Rules</p>
              <p className="text-[11px] leading-relaxed text-slate-600 dark:text-slate-300">
                These settings directly govern the automated publishing worker, error handling policies, and alert behaviors across all destinations. Toggle rules below to adjust how {brandName} processes your queue.
              </p>
            </div>
          </div>

          <div className="space-y-4">
            
            <div className="p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1 max-w-2xl">
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                    Auto-Retry Temporary Delivery Failures
                  </h3>
                  <span
                    className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                      retryTemp
                        ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-900/40'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-500'
                    }`}
                  >
                    {retryTemp ? 'ACTIVE' : 'PAUSED'}
                  </span>
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                  <strong>Enabled:</strong> If an upload fails due to temporary platform rate-limits or network dropouts, the system will automatically re-attempt up to 3 times before stopping.
                  <br />
                  <strong>Disabled:</strong> Any network hiccup halts the post immediately and leaves it marked as Failed.
                </p>
              </div>

              <button
                type="button"
                role="switch"
                aria-label="Automatic Temporary Failure Retries"
                aria-checked={retryTemp}
                onClick={() => setRetryTemp(!retryTemp)}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                  retryTemp ? 'bg-indigo-600' : 'bg-slate-300 dark:bg-slate-700'
                }`}
              >
                <span
                  className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-lg ring-0 transition duration-200 ease-in-out ${
                    retryTemp ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            
            <div className="p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1 max-w-2xl">
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                    Online Video URL Ingestion Field
                  </h3>
                  <span
                    className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                      enableOnlineVideoUrl
                        ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-900/40'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-500'
                    }`}
                  >
                    {enableOnlineVideoUrl ? 'ACTIVE' : 'OFF'}
                  </span>
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                  <strong>Enabled:</strong> Displays the "2. Online Video URL (Supported Source / Feed)" input field on the Create &amp; Queue Video page.
                  <br />
                  <strong>Disabled (Default):</strong> Hides the Online Video URL field from the Create page to keep the ingestion form focused on local folders.
                </p>
              </div>

              <button
                type="button"
                role="switch"
                aria-label="Toggle Online Video URL Ingestion Field"
                aria-checked={enableOnlineVideoUrl}
                onClick={() => setEnableOnlineVideoUrl(!enableOnlineVideoUrl)}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                  enableOnlineVideoUrl ? 'bg-indigo-600' : 'bg-slate-300 dark:bg-slate-700'
                }`}
              >
                <span
                  className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-lg ring-0 transition duration-200 ease-in-out ${
                    enableOnlineVideoUrl ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            
            <div className="p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1 max-w-2xl">
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                    SEO Keyword Suggestions &amp; Publish Immediately
                  </h3>
                  <span
                    className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                      enableSeoAndInstantPublish
                        ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-900/40'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-500'
                    }`}
                  >
                    {enableSeoAndInstantPublish ? 'ACTIVE' : 'OFF'}
                  </span>
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                  <strong>Enabled:</strong> Shows the SEO Keyword Suggestions panel in Create &amp; Queue Video and displays all Publish Immediately buttons across the system.
                  <br />
                  <strong>Disabled (Default):</strong> Hides both the SEO Keyword Suggestions panel and all Publish Immediately buttons system-wide.
                </p>
              </div>

              <button
                type="button"
                role="switch"
                aria-label="Toggle SEO Keyword Suggestions and Publish Immediately"
                aria-checked={enableSeoAndInstantPublish}
                onClick={() => setEnableSeoAndInstantPublish(!enableSeoAndInstantPublish)}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                  enableSeoAndInstantPublish ? 'bg-indigo-600' : 'bg-slate-300 dark:bg-slate-700'
                }`}
              >
                <span
                  className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-lg ring-0 transition duration-200 ease-in-out ${
                    enableSeoAndInstantPublish ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            
            <div className="p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs space-y-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                    Content Categories
                  </h3>
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-900/40">
                    {contentCategories.length} ACTIVE
                  </span>
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                  Manage the categories available in the <strong>Create &amp; Queue Video</strong> dropdown. <strong>News Media</strong> is the protected default category; add or remove custom categories below and click <strong>Save Publishing Rules</strong> to apply.
                </p>
              </div>

              <div className="flex flex-wrap gap-2">
                {contentCategories.map(category => {
                  const isDefault = category === 'News Media';
                  return (
                    <span
                      key={category}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border ${
                        isDefault
                          ? 'bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-900/60'
                          : 'bg-slate-50 dark:bg-slate-800/70 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      {isDefault && <Lock className="w-3 h-3 text-indigo-500" />}
                      <span>{category}</span>
                      {isDefault ? (
                        <span className="text-[10px] font-bold uppercase tracking-wider text-indigo-500 dark:text-indigo-400 ml-0.5">
                          Default
                        </span>
                      ) : (
                        <button
                          type="button"
                          aria-label={`Remove ${category}`}
                          onClick={() => handleRemoveCategory(category)}
                          className="ml-0.5 p-0.5 rounded-md text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition-colors cursor-pointer"
                          title={`Remove ${category}`}
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </span>
                  );
                })}
              </div>

              <div className="flex flex-col sm:flex-row gap-2 pt-1">
                <input
                  type="text"
                  maxLength={80}
                  value={newCategoryInput}
                  onChange={e => setNewCategoryInput(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddCategory();
                    }
                  }}
                  placeholder="Enter new category name (e.g. Sports Content, Tech Review)..."
                  className="flex-1 text-xs px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 text-slate-900 dark:text-white focus:outline-none focus:border-indigo-600"
                />
                <button
                  type="button"
                  onClick={handleAddCategory}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-bold rounded-xl bg-slate-900 dark:bg-slate-700 hover:bg-slate-800 dark:hover:bg-slate-600 text-white transition-colors cursor-pointer shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Category</span>
                </button>
              </div>
            </div>
          </div>

          <div className="pt-2 flex justify-end">
            <button
              type="submit"
              disabled={isSaving}
              className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-bold rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs transition-colors cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{isSaving ? 'Saving…' : 'Save Publishing Rules'}</span>
            </button>
          </div>
        </form>
      )}

      
      {activeTab === 'platform' && (
        <div className="space-y-6">
          
          <div className="p-4 rounded-xl border border-amber-200/80 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/20 text-amber-900 dark:text-amber-200 flex items-start gap-3">
            <KeyRound className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div className="space-y-1 text-xs">
              <p className="font-bold">
                Why are Developer Gateways configured here instead of in 'Social Destinations'?
              </p>
              <p className="text-[11px] leading-relaxed text-amber-800 dark:text-amber-300">
                <strong>Social Destinations</strong> is where your team manages individual social accounts (e.g. 5 Facebook Pages, 3 YouTube Channels).
                To allow automated publishing, Meta, Google, and TikTok require a central <strong>Developer App ID & Secret</strong>.
                Once you save the developer credentials below, any team member can connect their destination channels from the Social Destinations page with a single click, without ever needing developer access or API tokens.
              </p>
            </div>
          </div>

          <PlatformApiSetup />
        </div>
      )}

      
      {activeTab === 'system' && (
        <div className="space-y-6 text-xs">
          
          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            
            <div className="p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs space-y-3 flex flex-col justify-between">
              <div>
                <div className="flex items-center gap-2 text-rose-600 dark:text-rose-400">
                  <RefreshCw className="w-4 h-4" />
                  <h3 className="font-bold text-slate-900 dark:text-white text-xs">
                    Requeue All Failed Jobs
                  </h3>
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1.5 leading-relaxed">
                  Reset all {systemInfo?.counts?.failedJobs ?? 0} failed publishing items back into Ready state for immediate processing.
                </p>
              </div>

              <button
                type="button"
                disabled={isRetryingAll || (systemInfo?.counts?.failedJobs ?? 0) === 0}
                onClick={handleRetryAll}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-200/80 dark:border-rose-900/60 font-semibold hover:bg-rose-100 disabled:opacity-50 transition-colors cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isRetryingAll ? 'animate-spin' : ''}`} />
                <span>{isRetryingAll ? 'Requeueing…' : 'Requeue Failed Jobs'}</span>
              </button>
            </div>

            
            <div className="p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs space-y-3 flex flex-col justify-between">
              <div>
                <div className="flex items-center gap-2 text-amber-600 dark:text-amber-400">
                  <Trash2 className="w-4 h-4" />
                  <h3 className="font-bold text-slate-900 dark:text-white text-xs">
                    Purge Temporary File Cache
                  </h3>
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1.5 leading-relaxed">
                  Delete orphaned temporary video segments, upload chunks, and temporary media artifacts under Support/Runtime/tmp.
                </p>
              </div>

              <button
                type="button"
                disabled={isPurging}
                onClick={() => setIsPurgeConfirmOpen(true)}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border border-amber-200/80 dark:border-amber-900/60 font-semibold hover:bg-amber-100 disabled:opacity-50 transition-colors cursor-pointer"
              >
                <Trash2 className={`w-3.5 h-3.5 ${isPurging ? 'animate-spin' : ''}`} />
                <span>{isPurging ? 'Purging…' : 'Purge Temp Cache'}</span>
              </button>
            </div>

            
            <div className="p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs space-y-3 flex flex-col justify-between">
              <div>
                <div className="flex items-center gap-2 text-indigo-600 dark:text-indigo-400">
                  <FileJson className="w-4 h-4" />
                  <h3 className="font-bold text-slate-900 dark:text-white text-xs">
                    Studio Backup & Restore (.json)
                  </h3>
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1.5 leading-relaxed">
                  Download or restore a full JSON snapshot of content, jobs, team permissions, and workspace settings.
                </p>
              </div>

              <input
                ref={backupFileInputRef}
                type="file"
                accept=".json,application/json"
                onChange={handleBackupFileSelected}
                className="hidden"
              />
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={isExporting || isRestoringBackup}
                  onClick={handleExportBackup}
                  className="inline-flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border border-indigo-200/80 dark:border-indigo-900/60 text-xs font-semibold hover:bg-indigo-100 disabled:opacity-50 transition-colors cursor-pointer"
                >
                  <Download className={`w-3.5 h-3.5 ${isExporting ? 'animate-spin' : ''}`} />
                  <span>{isExporting ? 'Exporting…' : 'Download'}</span>
                </button>
                <button
                  type="button"
                  disabled={isRestoringBackup}
                  onClick={() => backupFileInputRef.current?.click()}
                  className="inline-flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200/80 dark:border-emerald-900/60 text-xs font-semibold hover:bg-emerald-100 disabled:opacity-50 transition-colors cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Restore</span>
                </button>
              </div>
            </div>
          </div>

          
          {stagedStudioBackup && (
            <div className="p-4 rounded-2xl border border-indigo-200/90 dark:border-indigo-800/80 bg-gradient-to-r from-indigo-50/70 to-emerald-50/40 dark:from-indigo-950/30 dark:to-slate-900/60 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <FileJson className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                  <span className="font-semibold text-slate-800 dark:text-slate-200 text-xs truncate">
                    {stagedStudioBackup.fileName}
                  </span>
                  <span className="text-[10px] text-slate-400 shrink-0">
                    ({stagedStudioBackup.fileSize})
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setStagedStudioBackup(null)}
                  disabled={isRestoringBackup}
                  className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 text-[11px] flex items-center gap-1 cursor-pointer shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Discard</span>
                </button>
              </div>

              <div className="flex flex-wrap gap-2 text-[11px]">
                {stagedStudioBackup.hasWorkspace && (
                  <span className="px-2.5 py-1 rounded-md bg-white dark:bg-slate-800 border border-indigo-100 dark:border-indigo-900/60 font-medium text-slate-700 dark:text-slate-200">
                    Workspace Settings
                  </span>
                )}
                <span className="px-2.5 py-1 rounded-md bg-white dark:bg-slate-800 border border-indigo-100 dark:border-indigo-900/60 font-medium text-slate-700 dark:text-slate-200">
                  Members: {stagedStudioBackup.membersCount}
                </span>
                <span className="px-2.5 py-1 rounded-md bg-white dark:bg-slate-800 border border-indigo-100 dark:border-indigo-900/60 font-medium text-slate-700 dark:text-slate-200">
                  Assets: {stagedStudioBackup.assetsCount}
                </span>
                <span className="px-2.5 py-1 rounded-md bg-white dark:bg-slate-800 border border-indigo-100 dark:border-indigo-900/60 font-medium text-slate-700 dark:text-slate-200">
                  Content: {stagedStudioBackup.contentsCount}
                </span>
                <span className="px-2.5 py-1 rounded-md bg-white dark:bg-slate-800 border border-indigo-100 dark:border-indigo-900/60 font-medium text-slate-700 dark:text-slate-200">
                  Jobs: {stagedStudioBackup.jobsCount}
                </span>
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pt-2 border-t border-indigo-100/70 dark:border-indigo-900/40">
                <p className="text-[10px] text-amber-700 dark:text-amber-300">
                  Clicking &apos;Setup &amp; Restore Backup&apos; restores workspace parameters, team roles, social assets, content items, and jobs into the active database.
                </p>
                <button
                  type="button"
                  onClick={handleApplyStudioRestore}
                  disabled={isRestoringBackup}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-xs font-semibold shadow-xs transition-colors cursor-pointer shrink-0"
                >
                  {isRestoringBackup ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Zap className="w-3.5 h-3.5" />}
                  <span>{isRestoringBackup ? 'Restoring…' : 'Setup & Restore Backup'}</span>
                </button>
              </div>
            </div>
          )}

          {restoreBackupError && (
            <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-300 text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{restoreBackupError}</span>
            </div>
          )}

          
          <div className="p-6 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <Terminal className="w-4 h-4 text-indigo-600" />
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                  Runtime Architecture & System Telemetry
                </h2>
              </div>
              <span className="text-[10px] font-mono text-emerald-600 dark:text-emerald-400 font-bold flex items-center gap-1">
                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                <span>System Operational</span>
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800">
                <span className="text-slate-400 text-[11px] block">Python Runtime</span>
                <span className="font-mono font-bold text-slate-900 dark:text-white text-xs">
                  {systemInfo?.pythonVersion ? `Python ${systemInfo.pythonVersion}` : 'Python 3.15.2'}
                </span>
              </div>

              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800">
                <span className="text-slate-400 text-[11px] block">Django Framework</span>
                <span className="font-mono font-bold text-slate-900 dark:text-white text-xs">
                  {systemInfo?.djangoVersion ? `Django ${systemInfo.djangoVersion}` : 'Django 6.1.3'}
                </span>
              </div>

              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800">
                <span className="text-slate-400 text-[11px] block">Configured Database</span>
                <span className="font-mono font-bold text-slate-900 dark:text-white text-xs">
                  {databaseEngine || systemInfo?.database || 'SQLite'}
                </span>
              </div>

              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800">
                <span className="text-slate-400 text-[11px] block">System Release & Build</span>
                <span className="font-mono font-bold text-indigo-600 dark:text-indigo-400 text-xs">
                  {appVersion} ({appBuild})
                </span>
              </div>

              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800">
                <span className="text-slate-400 text-[11px] block">Media Storage Used</span>
                <span className="font-mono font-bold text-slate-900 dark:text-white text-xs">
                  {formatBytes(systemInfo?.mediaStorageBytes)}
                </span>
              </div>

              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800">
                <span className="text-slate-400 text-[11px] block">Queue / Scheduler Mode</span>
                <span className="font-mono font-bold text-slate-900 dark:text-white text-xs">
                  In-Process Eager Scheduler
                </span>
              </div>

              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800 sm:col-span-2 lg:col-span-3">
                <span className="text-slate-400 text-[11px] block">Server Clock &amp; Time Sync</span>
                <span className={`font-mono font-bold text-xs ${
                  systemInfo?.clockStatus?.drifted
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-emerald-600 dark:text-emerald-400'
                }`}>
                  {systemInfo?.clockStatus
                    ? systemInfo.clockStatus.drifted
                      ? `Host drifted (${systemInfo.clockStatus.driftSeconds > 0 ? '+' : ''}${systemInfo.clockStatus.driftSeconds}s) — ${
                          systemInfo.clockStatus.usingSoftwareClock
                            ? `Software UTC active (${systemInfo.clockStatus.source || 'network'})`
                            : 'Host clock needs NTP sync'
                        }`
                      : `Synchronized (${systemInfo.clockStatus.source || 'host OS clock'})`
                    : 'Host OS clock'}
                </span>
              </div>
            </div>

            
            <div className="pt-2">
              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800 space-y-1">
                <div className="flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-300 text-[11px]">
                  <HardDrive className="w-3.5 h-3.5 text-slate-400" />
                  <span>Media Root Directory</span>
                </div>
                <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 truncate select-all">
                  {systemInfo?.mediaStoragePath || 'Support/Data/media/'}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {isPurgeConfirmOpen && (
        <ConfirmDialog
          title="Purge Temporary Cache"
          description="Are you sure you want to purge temporary storage and conversion cache? Orphaned temporary video segments and upload chunks will be removed."
          confirmLabel="Purge Cache"
          variant="warning"
          isConfirming={isPurging}
          onCancel={() => setIsPurgeConfirmOpen(false)}
          onConfirm={handlePurgeCache}
        />
      )}
    </div>
  );
};
