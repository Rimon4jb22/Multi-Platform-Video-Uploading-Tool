import React, { useState, useEffect, useRef } from 'react';
import { useApp } from '../../context/AppContext';
import { AnalyticsSummaryResponse, HandleAnalytics, SocialAsset } from '../../types';
import { AssetModal } from '../modals/AssetModal';
import { Plus, CheckCircle2, AlertTriangle, Share2, X } from 'lucide-react';
import { PlatformIcon } from '../PlatformIcon';
import { api, formatError, jsonBody } from '../../lib/api';
import { canManageAssets } from '../../lib/rbac';
import { metricsSyncLabel } from '../../lib/analyticsStatus';

export const SocialAssetsPage: React.FC = () => {
  const { assets, addAsset, updateAsset, deleteAsset, currentUser, reloadAssets } = useApp();

  const [selectedAsset, setSelectedAsset] = useState<SocialAsset | null>(null);
  const [isModalOpen, setIsModalOpen] = useState<boolean>(false);
  const [connectingId, setConnectingId] = useState<string | null>(null);
  const [connectError, setConnectError] = useState('');
  const [connectSuccess, setConnectSuccess] = useState('');
  const [metricsByAssetId, setMetricsByAssetId] = useState<Record<string, HandleAnalytics>>({});
  const [oauthNotice, setOauthNotice] = useState<{ status: string | null; reason: string | null }>(() => {
    const params = new URLSearchParams(window.location.search);
    return { status: params.get('oauth'), reason: params.get('reason') };
  });
  const oauthTabRef = useRef<Window | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.has('oauth') || url.searchParams.has('reason')) {
      url.searchParams.delete('oauth');
      url.searchParams.delete('reason');
      window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
    }
    return () => {
      if (cleanupRef.current) {
        cleanupRef.current();
        cleanupRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!oauthNotice.status) return;
    const timeoutId = window.setTimeout(() => {
      setOauthNotice({ status: null, reason: null });
    }, 10000);
    return () => window.clearTimeout(timeoutId);
  }, [oauthNotice.status]);

  useEffect(() => {
    const controller = new AbortController();
    api<AnalyticsSummaryResponse>('analytics/summary/?days=0', { signal: controller.signal })
      .then(summary => {
        const handles = summary.platforms.flatMap(platform => platform.handles);
        setMetricsByAssetId(Object.fromEntries(handles.map(handle => [handle.id, handle])));
      })
      .catch(error => {
        if (!controller.signal.aborted) {
          console.error('Could not load destination metric sync states:', error);
        }
      });
    return () => controller.abort();
  }, [assets]);

  const connectAccount = async (asset: SocialAsset, authMethod: 'facebook_login' | 'instagram_login' | 'unified_login' = 'facebook_login') => {

    if (cleanupRef.current) { cleanupRef.current(); cleanupRef.current = null; }
    if (oauthTabRef.current && !oauthTabRef.current.closed) { oauthTabRef.current.close(); }

    setConnectingId(asset.id);
    setConnectError('');
    setConnectSuccess('');
    setOauthNotice({ status: null, reason: null });
    const oauthTab = window.open('about:blank', '_blank');
    oauthTabRef.current = oauthTab;
    try {
      const result = await api<{ authorizationUrl: string }>(`oauth/${asset.platform.toLowerCase()}/start/`, {
        method: 'POST', body: jsonBody({
          assetId: asset.id,
          mode: 'popup',
          ...(asset.platform === 'Instagram' ? { authMethod } : {}),
        }),
      });

      if (!oauthTab || oauthTab.closed) {

        window.location.assign(result.authorizationUrl);
        return;
      }
      oauthTab.location.replace(result.authorizationUrl);

      const allowedOrigins = new Set([window.location.origin]);
      try {
        const redirectUri = new URL(result.authorizationUrl).searchParams.get('redirect_uri');
        if (redirectUri) allowedOrigins.add(new URL(redirectUri).origin);
      } catch {

      }

      const handleMessage = (event: MessageEvent) => {
        const isAllowedOrigin = allowedOrigins.has(event.origin);
        if (!isAllowedOrigin) return;
        const data = event.data as {
          oauth?: string;
          reason?: string;
          oauthRelay?: boolean;
          pathname?: string;
          search?: string;
        };
        if (data?.oauthRelay && typeof data.pathname === 'string' && data.pathname.startsWith('/api/oauth/')) {
          cleanup();
          try { oauthTab.close(); } catch {}
          void (async () => {
            try {
              const resp = await fetch(`${data.pathname}${data.search || ''}`, { credentials: 'include' });
              const html = await resp.text();
              if (resp.ok && html.includes('Authorization complete.')) {
                setConnectSuccess('Platform account authorized successfully!');
                setOauthNotice({ status: null, reason: null });
                void reloadAssets();
              } else {
                const match = html.match(/Authorization failed:\s*([^<\n]+)/);
                setConnectError(match?.[1]?.trim() || 'Authorization failed. Check your platform app setup and try again.');
              }
            } catch {
              setConnectError('Could not complete authorization callback with the local server.');
            } finally {
              setConnectingId(null);
            }
          })();
          return;
        }
        if (data?.oauth === 'connected') {
          cleanup();
          setConnectingId(null);
          setConnectSuccess('Platform account authorized successfully!');
          setOauthNotice({ status: null, reason: null });
          void reloadAssets();
        } else if (data?.oauth === 'failed') {
          cleanup();
          setConnectingId(null);
          setConnectError(data.reason || 'Authorization failed. Check your platform app setup and try again.');
        }
      };

      const checkClosedInterval = setInterval(() => {
        if (oauthTab.closed) {
          cleanup();
          setConnectingId(null);
        }
      }, 1000);

      const cleanup = () => {
        window.removeEventListener('message', handleMessage);
        clearInterval(checkClosedInterval);
      };
      cleanupRef.current = cleanup;

      window.addEventListener('message', handleMessage);
    } catch (error) {
      console.error('OAuth authorization start failed:', error);
      const details = formatError(error, 'Could not start platform authorization. Check the platform app setup and retry.');
      setConnectError(`${details.message} (Error code: ${details.code})`);
      setConnectingId(null);
    }
  };

  const handleOpenAdd = () => {
    setSelectedAsset(null);
    setIsModalOpen(true);
  };

  const handleOpenEdit = (asset: SocialAsset) => {
    setSelectedAsset(asset);
    setIsModalOpen(true);
  };

  return (
    <div className="space-y-6">
      
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-2 border-b border-slate-200/80 dark:border-slate-800/80">
        <div>
          <h1 className="text-2xl font-bold font-display text-slate-900 dark:text-white tracking-tight">
            Social Destinations
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Connect platform access to publish. Analytics metrics sync separately from account authorization.
          </p>
        </div>

        {canManageAssets(currentUser?.role) && (
          <button
            onClick={handleOpenAdd}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs transition-colors self-start sm:self-auto"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Destination</span>
          </button>
        )}
      </div>

      {connectError && <p role="alert" className="p-3 rounded-lg border border-rose-200 bg-rose-50 text-xs text-rose-700">{connectError}</p>}
      {connectSuccess && <p role="status" className="p-3 rounded-lg border border-emerald-200 bg-emerald-50 text-xs text-emerald-700">{connectSuccess}</p>}
      {oauthNotice.status === 'connected' && (
        <div role="status" className="flex items-start gap-3 p-3 rounded-lg border border-emerald-200 bg-emerald-50 text-xs text-emerald-700">
          <span className="flex-1">Platform account authorized successfully.</span>
          <button type="button" aria-label="Dismiss authorization notice" onClick={() => setOauthNotice({ status: null, reason: null })} className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded hover:bg-emerald-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600">
            <X aria-hidden="true" className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      {oauthNotice.status === 'failed' && (
        <div role="alert" className="flex items-start gap-3 p-3 rounded-lg border border-amber-200 bg-amber-50 text-xs text-amber-800">
          <span className="flex-1">The authorized account did not match this destination name or handle.</span>
          <button type="button" aria-label="Dismiss authorization error" onClick={() => setOauthNotice({ status: null, reason: null })} className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded hover:bg-amber-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-600">
            <X aria-hidden="true" className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {assets.some(a => (a.platform === 'Facebook' || a.platform === 'Instagram') && a.status === 'Reconnect') && (
        <div role="alert" className="p-3 rounded-lg border border-amber-200 bg-amber-50 dark:border-amber-900/60 dark:bg-amber-950/40 text-xs text-amber-800 dark:text-amber-200">
          One or more Meta destinations were omitted from the last Facebook authorization and need reconnection. In Meta&apos;s permission dialog, choose <strong>Opt in to all current and future Pages</strong> (or keep all existing Pages checked) so connecting one Page does not revoke the others.
        </div>
      )}

      
      {assets.length === 0 ? (
        <section
          aria-labelledby="destinations-empty-title"
          className="flex min-h-[320px] flex-col items-center justify-center rounded-2xl border border-dashed border-slate-300 bg-white px-6 py-12 text-center shadow-2xs dark:border-slate-700 dark:bg-slate-900 sm:min-h-[360px]"
        >
          <div aria-hidden="true" className="mb-5 flex h-16 w-16 items-center justify-center rounded-2xl border border-indigo-100 bg-indigo-50 text-indigo-600 dark:border-indigo-900/70 dark:bg-indigo-950/50 dark:text-indigo-300">
            <Share2 className="h-7 w-7" />
          </div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-indigo-600 dark:text-indigo-300">Workspace setup</p>
          <h2 id="destinations-empty-title" className="mt-2 text-lg font-bold tracking-tight text-slate-900 dark:text-white">
            Add your first destination
          </h2>
          <p className="mt-2 max-w-md text-sm leading-relaxed text-slate-600 dark:text-slate-400">
            Create a Facebook, YouTube, TikTok, or Instagram destination to organize content and schedules for that channel.
          </p>
          {canManageAssets(currentUser?.role) && (
            <button
              type="button"
              onClick={handleOpenAdd}
              className="mt-6 inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-indigo-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900"
            >
              <Plus aria-hidden="true" className="h-4 w-4" />
              Add Destination
            </button>
          )}
          <p className="mt-4 text-xs text-slate-500 dark:text-slate-400">
            Platform publishing stays disconnected until you configure API/OAuth access.
          </p>
        </section>
      ) : (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3">
        {assets.map(asset => {
          const isConnected = asset.status === 'Connected';
          const isReconnect = asset.status === 'Reconnect';

          return (
            <div
              key={asset.id}
              className="p-5 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs flex flex-col justify-between space-y-4 hover:border-slate-300 dark:hover:border-slate-700 transition-colors"
            >
              <div>
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div
                      className={`w-10 h-10 rounded-xl flex items-center justify-center font-bold text-base shadow-2xs ${
                        asset.platform === 'Facebook'
                          ? 'bg-blue-100 dark:bg-blue-950/70 text-blue-700 dark:text-blue-300'
                          : asset.platform === 'YouTube'
                          ? 'bg-rose-100 dark:bg-rose-950/70 text-rose-700 dark:text-rose-300'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200'
                      }`}
                    >
                        <PlatformIcon platform={asset.platform} className="w-5 h-5" />
                    </div>
                    <div>
                      <h3 className="font-semibold text-sm text-slate-900 dark:text-white leading-tight">
                        {asset.name}
                      </h3>
                      <span className="text-[11px] text-slate-400 font-medium">
                        {asset.platform}{asset.followers ? ` · ${asset.followers}` : ''}
                      </span>
                    </div>
                  </div>

                  <span
                    className={`text-[11px] font-semibold flex items-center gap-1 ${
                      isConnected
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : isReconnect
                        ? 'text-amber-600 dark:text-amber-400'
                        : 'text-slate-400'
                    }`}
                  >
                    {isConnected ? (
                      <CheckCircle2 className="w-3.5 h-3.5" />
                    ) : (
                      <AlertTriangle className="w-3.5 h-3.5" />
                    )}
                  <span>
                    {asset.status === 'Connected'
                      ? 'Publishing API connected'
                      : isReconnect
                      ? 'Reconnect required'
                      : 'Publishing API disconnected'}
                  </span>
                  {metricsByAssetId[asset.id] && (
                    <span className="ml-2 text-slate-500 dark:text-slate-400">
                      · {metricsSyncLabel(metricsByAssetId[asset.id].syncStatus)}
                    </span>
                  )}
                  </span>
                </div>

                <div className="mt-3 p-2 rounded-lg bg-slate-50 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800 text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                  {asset.handle}
                </div>
              </div>

              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2 text-xs">
                <button
                  onClick={() => handleOpenEdit(asset)}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 font-medium flex items-center gap-1.5 transition-colors"
                >
                  <span>Destination details</span>
                </button>

                {canManageAssets(currentUser?.role) && (asset.platform === 'Instagram' ? (
                  <div className="flex items-center gap-1.5">
                    <button onClick={() => connectAccount(asset, 'facebook_login')} disabled={connectingId === asset.id} className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60 text-[10px] font-semibold text-slate-700 dark:text-slate-200">
                      {connectingId === asset.id ? 'Opening…' : 'Page login'}
                    </button>
                    <button onClick={() => connectAccount(asset, 'unified_login')} disabled={connectingId === asset.id} className="px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-[10px] font-semibold text-white">
                      {connectingId === asset.id ? 'Opening…' : 'No-Page login'}
                    </button>
                  </div>
                ) : (
                  <button onClick={() => connectAccount(asset)} disabled={connectingId === asset.id} className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-[11px] font-semibold text-white">{connectingId === asset.id ? 'Opening…' : isConnected ? 'Reconnect account' : 'Connect with OAuth'}</button>
                ))}
              </div>
            </div>
          );
        })}
        </div>
      )}

      
      {isModalOpen && (
        <AssetModal
          asset={selectedAsset}
          readOnly={!canManageAssets(currentUser?.role)}
          onClose={() => setIsModalOpen(false)}
          onSave={data => 'id' in data ? updateAsset(data as SocialAsset) : addAsset(data)}
          onDelete={canManageAssets(currentUser?.role) ? deleteAsset : undefined}
        />
      )}
    </div>
  );
};
