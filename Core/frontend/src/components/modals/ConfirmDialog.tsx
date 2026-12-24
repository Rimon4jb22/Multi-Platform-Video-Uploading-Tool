import React from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { useAccessibleDialog } from '../../hooks/useAccessibleDialog';

type ConfirmDialogVariant = 'danger' | 'warning' | 'primary';

interface ConfirmDialogProps {
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: ConfirmDialogVariant;
  isConfirming?: boolean;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
}

const VARIANT_STYLES: Record<
  ConfirmDialogVariant,
  { iconBg: string; iconColor: string; confirmButton: string }
> = {
  danger: {
    iconBg: 'bg-rose-50 dark:bg-rose-950/50 border-rose-200 dark:border-rose-900/60',
    iconColor: 'text-rose-600 dark:text-rose-400',
    confirmButton: 'bg-rose-600 hover:bg-rose-700 text-white',
  },
  warning: {
    iconBg: 'bg-amber-50 dark:bg-amber-950/50 border-amber-200 dark:border-amber-900/60',
    iconColor: 'text-amber-600 dark:text-amber-400',
    confirmButton: 'bg-amber-600 hover:bg-amber-700 text-white',
  },
  primary: {
    iconBg: 'bg-indigo-50 dark:bg-indigo-950/50 border-indigo-200 dark:border-indigo-900/60',
    iconColor: 'text-indigo-600 dark:text-indigo-400',
    confirmButton: 'bg-indigo-600 hover:bg-indigo-700 text-white',
  },
};

export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  title,
  description,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  variant = 'danger',
  isConfirming = false,
  onConfirm,
  onCancel,
}) => {
  const dialogRef = useAccessibleDialog(() => {
    if (!isConfirming) onCancel();
  });
  const styles = VARIANT_STYLES[variant];

  return (
    <div
      ref={dialogRef}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
      aria-describedby="confirm-dialog-description"
      tabIndex={-1}
      onClick={event => {
        if (event.target === event.currentTarget && !isConfirming) {
          onCancel();
        }
      }}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs"
    >
      <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden">
        <div className="p-5 flex items-start gap-3.5">
          <div className={`p-2.5 rounded-xl border shrink-0 ${styles.iconBg}`}>
            <AlertTriangle className={`w-5 h-5 ${styles.iconColor}`} />
          </div>

          <div className="flex-1 min-w-0">
            <div className="flex items-start justify-between gap-2">
              <h2
                id="confirm-dialog-title"
                className="text-sm font-bold text-slate-900 dark:text-white leading-snug"
              >
                {title}
              </h2>
              <button
                type="button"
                disabled={isConfirming}
                onClick={onCancel}
                aria-label="Close confirmation dialog"
                className="p-1 -mt-1 -mr-1 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p
              id="confirm-dialog-description"
              className="mt-1.5 text-xs text-slate-600 dark:text-slate-300 leading-relaxed"
            >
              {description}
            </p>
          </div>
        </div>

        <div className="px-5 py-3.5 border-t border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 flex items-center justify-end gap-2.5">
          <button
            type="button"
            data-modal-initial-focus
            disabled={isConfirming}
            onClick={onCancel}
            className="px-4 py-2 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 transition-colors cursor-pointer"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={isConfirming}
            onClick={() => {
              void onConfirm();
            }}
            className={`px-4 py-2 text-xs font-semibold rounded-lg shadow-xs disabled:opacity-50 transition-colors cursor-pointer ${styles.confirmButton}`}
          >
            {isConfirming ? 'Processing…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};
