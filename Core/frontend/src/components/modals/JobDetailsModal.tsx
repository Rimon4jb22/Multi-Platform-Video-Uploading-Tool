import React from 'react';
import { PublishingJob } from '../../types';
import { X, AlertTriangle, Terminal, RotateCw, ExternalLink } from 'lucide-react';
import { useAccessibleDialog } from '../../hooks/useAccessibleDialog';
import { safeExternalUrl } from '../../lib/urlSafety';

interface JobDetailsModalProps {
  job: PublishingJob | null;
  onClose: () => void;
  onRetry?: (jobId: string) => void;
}

export const JobDetailsModal: React.FC<JobDetailsModalProps> = ({
  job,
  onClose,
  onRetry
}) => {
  const dialogRef = useAccessibleDialog(onClose);
  if (!job) return null;

  return (
    <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="job-dialog-title" tabIndex={-1} className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
      <div className="w-full max-w-xl rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        
        <div className="p-5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
          <div>
            <span className="text-[10px] font-mono uppercase tracking-wider text-slate-400 block">
              Job Inspection · ID: {job.id}
            </span>
            <h2 id="job-dialog-title" className="text-base font-bold text-slate-900 dark:text-white mt-0.5 truncate max-w-md">
              {job.contentTitle}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close job details dialog"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        
        <div className="p-5 overflow-y-auto space-y-5 text-xs">
          
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200/60 dark:border-slate-800">
            <div>
              <span className="text-[10px] uppercase font-bold text-slate-400 block">Platform</span>
              <span className="font-semibold text-slate-800 dark:text-slate-200 mt-0.5 block">
                {job.platform}
              </span>
            </div>
            <div>
              <span className="text-[10px] uppercase font-bold text-slate-400 block">Target Asset</span>
              <span className="font-semibold text-slate-800 dark:text-slate-200 mt-0.5 block truncate">
                {job.assetName}
              </span>
            </div>
            <div>
              <span className="text-[10px] uppercase font-bold text-slate-400 block">Status</span>
              <span className="font-semibold text-slate-800 dark:text-slate-200 mt-0.5 block">
                {job.status}
              </span>
            </div>
            <div>
              <span className="text-[10px] uppercase font-bold text-slate-400 block">Attempts</span>
              <span className="font-mono text-slate-800 dark:text-slate-200 mt-0.5 block tabular-nums">
                {job.attempt} / {job.maxAttempts}
              </span>
            </div>
          </div>

          
          <div>
            <span className="text-[10px] uppercase font-bold text-slate-400 block mb-1">
              Queue Worker
            </span>
            <div className="flex items-center gap-2 p-2.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-mono text-[11px]">
              <Terminal className="w-4 h-4 text-indigo-500" />
              <span>{job.workerThread || 'No worker assigned (local queue only)'}</span>
            </div>
          </div>

          
          {job.lastError && (
            <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/60 text-rose-800 dark:text-rose-200">
              <div className="flex items-center gap-1.5 font-semibold text-xs mb-1">
                <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400" />
                <span>Publishing Failure Diagnostics:</span>
              </div>
              <p className="text-[11px] font-mono leading-relaxed">{job.lastError}</p>
            </div>
          )}

          
          {safeExternalUrl(job.publishedUrl) && (
            <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/60 text-emerald-800 dark:text-emerald-200 flex items-center justify-between">
              <div>
                <span className="text-[10px] uppercase font-bold block">
                  {job.status === 'Scheduled' ? 'Cloud Scheduled URL (Staged on Platform)' : 'Live Remote URL'}
                </span>
                <span className="text-xs font-mono truncate max-w-xs block">{job.publishedUrl}</span>
              </div>
              <a
                href={safeExternalUrl(job.publishedUrl)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-300 font-semibold border border-emerald-300 dark:border-emerald-800 shadow-2xs hover:underline"
              >
                <span>Open</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>
          )}

          
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-[10px] uppercase font-bold text-slate-400">
                Queue Activity
              </span>
              <span className="text-[10px] text-slate-400 font-mono">
                {job.executionLogs?.length || 0} events
              </span>
            </div>
            <div className="p-3 rounded-xl bg-slate-950 text-slate-300 font-mono text-[11px] leading-relaxed max-h-52 overflow-y-auto space-y-1.5 border border-slate-800">
              {job.executionLogs && job.executionLogs.length > 0 ? (
                job.executionLogs.map((log, i) => (
                  <div key={i} className="flex items-start gap-2">
                    <span className="text-slate-600 select-none">{i + 1}</span>
                    <span className="text-slate-200">{log}</span>
                  </div>
                ))
              ) : (
                <div className="text-slate-500 italic">No execution events recorded yet.</div>
              )}
            </div>
          </div>
        </div>

        
        <div className="p-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between">
          <button
            onClick={onClose}
            className="px-4 py-2 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            Close
          </button>

          {onRetry && job.status === 'Failed' && (
            <button
              onClick={() => {
                onRetry(job.id);
                onClose();
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-amber-600 hover:bg-amber-700 text-white shadow-xs"
            >
              <RotateCw className="w-3.5 h-3.5" />
              <span>Retry This Job</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
