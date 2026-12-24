import React from 'react';
import { useApp } from '../../context/AppContext';
import { CheckCircle2, AlertTriangle, Info, X } from 'lucide-react';

export const ToastContainer: React.FC = () => {
  const { toasts, dismissToast } = useApp();

  if (toasts.length === 0) return null;

  return (
    <div
      className="fixed top-5 right-5 z-50 flex flex-col gap-2 w-[min(26rem,calc(100vw-2.5rem))] pointer-events-none"
      aria-live="assertive"
    >
      {toasts.map(toast => {
        const isSuccess = toast.type === 'success';
        const isError = toast.type === 'error';

        return (
          <div
            key={toast.id}
            role={isError ? 'alert' : 'status'}
            className={`pointer-events-auto p-3.5 rounded-xl border shadow-lg flex items-start gap-3 text-xs transition-all animate-in fade-in slide-in-from-top-2 duration-200 ${
              isSuccess
                ? 'bg-slate-900 text-white border-slate-800'
                : isError
                ? 'bg-rose-950 text-rose-100 border-rose-800'
                : 'bg-slate-900 text-white border-slate-800'
            }`}
          >
            {isSuccess && <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />}
            {isError && <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />}
            {!isSuccess && !isError && <Info className="w-4 h-4 text-indigo-400 shrink-0 mt-0.5" />}
            <div className="min-w-0 flex-1 space-y-1">
              <p className="font-medium leading-relaxed whitespace-pre-wrap break-words">{toast.text}</p>
              {isError && toast.code && (
                <button
                  type="button"
                  title="Copy this error code"
                  onClick={() => { void navigator.clipboard?.writeText(toast.code!).catch(() => undefined); }}
                  className="font-mono text-[10px] text-rose-300 hover:text-white underline underline-offset-2"
                >
                  Error code: {toast.code} · click to copy
                </button>
              )}
            </div>
            <button
              type="button"
              aria-label="Dismiss toast"
              title="Dismiss"
              onClick={() => dismissToast(toast.id)}
              className="p-1 -mr-1 -mt-1 rounded-md text-slate-400 hover:text-white hover:bg-white/10 dark:hover:bg-slate-800 transition-colors shrink-0 cursor-pointer pointer-events-auto"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
};
