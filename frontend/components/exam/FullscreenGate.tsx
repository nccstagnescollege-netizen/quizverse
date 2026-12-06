'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { Maximize2, ShieldAlert, AlertTriangle } from 'lucide-react';

interface FullscreenGateProps {
  children: React.ReactNode;
  enabled?: boolean;
  mode: 'pre_exam' | 'in_exam';
  exitCount?: number;
  isPaused?: boolean;
  onFullscreenChange?: (isFullscreen: boolean) => void;
}

function getFullscreenElement(): Element | null {
  if (typeof document === 'undefined') return null;
  return (
    document.fullscreenElement ||
    (document as any).webkitFullscreenElement ||
    (document as any).mozFullScreenElement ||
    (document as any).msFullscreenElement ||
    null
  );
}

function isFullscreenApiSupported(): boolean {
  if (typeof document === 'undefined') return false;
  const el = document.documentElement as any;
  return Boolean(
    el &&
      (el.requestFullscreen ||
        el.webkitRequestFullscreen ||
        el.mozRequestFullScreen ||
        el.msRequestFullscreen)
  );
}

export function FullscreenGate({
  children,
  enabled = true,
  mode,
  exitCount = 0,
  isPaused = false,
  onFullscreenChange,
}: FullscreenGateProps) {
  const [mounted, setMounted] = useState(false);
  const [supported, setSupported] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [fsError, setFsError] = useState<string | null>(null);

  const syncFullscreenState = useCallback(() => {
    const fsActive = Boolean(getFullscreenElement());
    setIsFullscreen(fsActive);
    if (fsActive) {
      setFsError(null);
    }
    onFullscreenChange?.(fsActive);
  }, [onFullscreenChange]);

  useEffect(() => {
    setMounted(true);
    setSupported(isFullscreenApiSupported());
    syncFullscreenState();

    const events = [
      'fullscreenchange',
      'webkitfullscreenchange',
      'mozfullscreenchange',
      'MSFullscreenChange',
    ];
    events.forEach((evt) => document.addEventListener(evt, syncFullscreenState));
    return () => {
      events.forEach((evt) => document.removeEventListener(evt, syncFullscreenState));
    };
  }, [syncFullscreenState]);

  const handleRequestFullscreen = async () => {
    setFsError(null);
    try {
      const el = document.documentElement as any;
      if (el.requestFullscreen) {
        await el.requestFullscreen();
      } else if (el.webkitRequestFullscreen) {
        await el.webkitRequestFullscreen();
      } else if (el.mozRequestFullScreen) {
        await el.mozRequestFullScreen();
      } else if (el.msRequestFullscreen) {
        await el.msRequestFullscreen();
      }
      syncFullscreenState();
    } catch {
      setFsError(
        'Browser blocked automatic full-screen transition. Please press F11 (or click the button again) to enter full-screen mode.'
      );
    }
  };

  const shouldBlock = mounted && enabled && supported && !isFullscreen;

  return (
    <>
      <div className={shouldBlock ? 'blur-md pointer-events-none select-none transition-all duration-200' : ''}>
        {children}
      </div>

      {shouldBlock && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-[70] bg-slate-950/75 backdrop-blur-md flex items-center justify-center p-3 sm:p-4 overflow-y-auto"
        >
          <div className="max-w-md w-full max-h-[90dvh] overflow-y-auto glass-card rounded-2xl border border-primary-500/40 bg-surface-elevated p-5 sm:p-7 space-y-4 sm:space-y-5 text-center shadow-2xl my-auto">
            <div
              className={`w-12 h-12 sm:w-14 sm:h-14 rounded-2xl mx-auto flex items-center justify-center border ${
                isPaused
                  ? 'bg-rose-500/15 border-rose-500/30 text-rose-500 dark:text-rose-400'
                  : 'bg-primary-500/15 border-primary-500/30 text-primary-500 dark:text-primary-400'
              }`}
            >
              {isPaused ? <AlertTriangle className="w-6 h-6 sm:w-7 sm:h-7" /> : <Maximize2 className="w-6 h-6 sm:w-7 sm:h-7" />}
            </div>

            <div className="space-y-2">
              <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-mono uppercase tracking-wider bg-amber-500/15 border border-amber-500/30 text-amber-600 dark:text-amber-300">
                <ShieldAlert className="w-3 h-3 shrink-0" />
                <span>{mode === 'pre_exam' ? 'Pre-Exam Requirement' : 'Active Exam Safeguard'}</span>
              </div>

              <h2 className="text-base sm:text-lg font-bold text-foreground">
                {isPaused
                  ? 'Examination Paused — Full-Screen Required'
                  : mode === 'pre_exam'
                    ? 'Enter Full-Screen Mode Before Starting'
                    : 'Full-Screen Mode Required'}
              </h2>

              <p className="text-xs text-muted-foreground leading-relaxed">
                {mode === 'pre_exam'
                  ? 'This page is blurred until your browser enters full-screen mode. Please switch to full-screen before entering the examination.'
                  : 'You are not in full-screen mode, so the examination screen has been blurred. Please return to full-screen mode to continue your exam.'}
              </p>

              {mode === 'in_exam' && exitCount > 0 && (
                <p className="text-[11px] font-mono text-rose-500 dark:text-rose-300">
                  Full-screen exits detected: {exitCount}
                </p>
              )}
            </div>

            {fsError && (
              <p className="text-[11px] text-amber-700 dark:text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-xl p-2.5">
                {fsError}
              </p>
            )}

            <button
              type="button"
              onClick={handleRequestFullscreen}
              className={`w-full min-h-[44px] py-3 rounded-xl font-semibold text-xs sm:text-sm text-white transition shadow-lg flex items-center justify-center gap-2 cursor-pointer ${
                isPaused
                  ? 'bg-rose-600 hover:bg-rose-500 shadow-rose-600/25'
                  : 'bg-primary-600 hover:bg-primary-500 shadow-primary-500/25'
              }`}
            >
              <Maximize2 className="w-4 h-4 shrink-0" />
              <span>{mode === 'pre_exam' ? 'Enter Full-Screen Mode' : 'Return to Full-Screen Mode'}</span>
            </button>
          </div>
        </div>
      )}
    </>
  );
}
