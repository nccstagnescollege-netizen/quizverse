'use client';

import React from 'react';
import { WifiOff, RefreshCw, CheckCircle2, X } from 'lucide-react';

export type NetworkToastMode = 'hidden' | 'offline' | 'syncing' | 'synced';

interface NetworkStatusToastProps {
  mode: NetworkToastMode;
  queuedCount?: number;
  onRetrySync?: () => void;
  onDismiss?: () => void;
}

/**
 * Mobile-friendly floating connectivity & offline-queue sync status banner
 * shown during live exams when Wi-Fi drops, fails temporarily, or reconnects.
 */
export const NetworkStatusToast: React.FC<NetworkStatusToastProps> = ({
  mode,
  queuedCount = 0,
  onRetrySync,
  onDismiss,
}) => {
  if (mode === 'hidden') return null;

  const isOffline = mode === 'offline';
  const isSyncing = mode === 'syncing';
  const isSynced = mode === 'synced';

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[75] w-[calc(100%-1.5rem)] max-w-md pointer-events-auto"
    >
      <div
        className={`flex items-center justify-between gap-3 px-4 py-3 rounded-2xl border shadow-2xl backdrop-blur-xl text-xs sm:text-sm transition-all ${
          isOffline
            ? 'bg-rose-950/95 border-rose-500/40 text-rose-100'
            : isSyncing
            ? 'bg-amber-950/95 border-amber-500/40 text-amber-100'
            : 'bg-emerald-950/95 border-emerald-500/40 text-emerald-100'
        }`}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          {isOffline && <WifiOff className="w-4 h-4 text-rose-400 shrink-0" />}
          {isSyncing && <RefreshCw className="w-4 h-4 text-amber-400 animate-spin shrink-0" />}
          {isSynced && <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />}

          <div className="min-w-0">
            <p className="font-semibold leading-tight">
              {isOffline && 'Connection lost — answers saved locally'}
              {isSyncing && 'Back online — syncing saved answers...'}
              {isSynced && 'Connected — all answers synced safely'}
            </p>
            {(isOffline || isSyncing) && (
              <p className="text-[11px] opacity-85 truncate mt-0.5">
                {queuedCount > 0
                  ? `${queuedCount} queued response${queuedCount === 1 ? '' : 's'} will sync automatically.`
                  : 'Syncing automatically as soon as network stabilizes.'}
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {isOffline && onRetrySync && (
            <button
              type="button"
              onClick={onRetrySync}
              className="px-2.5 py-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-400/30 text-[11px] font-semibold transition-colors"
            >
              Retry
            </button>
          )}
          {onDismiss && (isSynced || isOffline) && (
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Dismiss network notification"
              className="p-1 rounded-lg hover:bg-white/10 transition-colors opacity-80 hover:opacity-100"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
