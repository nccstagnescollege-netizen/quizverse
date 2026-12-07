'use client';

import React, { useEffect, useState } from 'react';
import { useParams, usePathname } from 'next/navigation';
import { LiveProctoringMonitor } from '@/components/exam/LiveProctoringMonitor';
import { studentExamService } from '@/services/studentExamService';

export interface PersistentProctoringConfig {
  attemptId: string;
  quizId?: string;
  policy: any;
  isAccommodated: boolean;
  studentToken: string;
}

const STORAGE_PREFIX = 'qv_proctoring_session_';

export function publishPersistentProctoringConfig(
  token: string,
  config: PersistentProctoringConfig | null
) {
  if (typeof window === 'undefined' || !token) return;
  try {
    if (config) {
      localStorage.setItem(`${STORAGE_PREFIX}${token}`, JSON.stringify(config));
    } else {
      localStorage.removeItem(`${STORAGE_PREFIX}${token}`);
    }
  } catch {}
  window.dispatchEvent(
    new CustomEvent('qv:exam-proctoring-config', {
      detail: { token, config },
    })
  );
}

export function stopPersistentExamMedia(token?: string) {
  if (typeof window === 'undefined') return;
  if (token) {
    try {
      localStorage.removeItem(`${STORAGE_PREFIX}${token}`);
    } catch {}
  }
  window.dispatchEvent(new Event('qv:stop-exam-media'));
}

export function PersistentExamProctoringHost() {
  const params = useParams();
  const pathname = usePathname() || '';
  const rawToken = params?.token;
  const token = Array.isArray(rawToken) ? rawToken[0] : rawToken || '';

  const isActiveExamRoute =
    Boolean(token) &&
    (pathname.endsWith('/attempt') || pathname.endsWith('/review'));

  const [config, setConfig] = useState<PersistentProctoringConfig | null>(null);

  // Sync config from localStorage when entering /attempt or /review (e.g. reload on /review)
  useEffect(() => {
    if (!token || !isActiveExamRoute) {
      if (!isActiveExamRoute) {
        setConfig(null);
      }
      return;
    }

    try {
      const sess = studentExamService.getSession(token);
      const keyId = sess.attemptId || sess.registrationCode;
      if (keyId && studentExamService.isConcluded(token, keyId)) {
        localStorage.removeItem(`${STORAGE_PREFIX}${token}`);
        setConfig(null);
        return;
      }

      const raw = localStorage.getItem(`${STORAGE_PREFIX}${token}`);
      if (raw) {
        const parsed = JSON.parse(raw) as PersistentProctoringConfig;
        if (parsed?.attemptId && parsed?.policy) {
          setConfig((prev) => {
            if (
              prev &&
              prev.attemptId === parsed.attemptId &&
              prev.studentToken === parsed.studentToken &&
              JSON.stringify(prev.policy) === JSON.stringify(parsed.policy)
            ) {
              return prev;
            }
            return parsed;
          });
        }
      }
    } catch {}
  }, [token, isActiveExamRoute]);

  // Listen for live config publish (from /attempt init) and stop event (on final submit / expiry)
  useEffect(() => {
    const handleConfigEvent = (ev: Event) => {
      const detail = (ev as CustomEvent)?.detail;
      if (!detail || detail.token !== token) return;
      const incoming = detail.config as PersistentProctoringConfig | null;
      if (!incoming) {
        setConfig(null);
        return;
      }
      setConfig((prev) => {
        if (
          prev &&
          prev.attemptId === incoming.attemptId &&
          prev.studentToken === incoming.studentToken &&
          prev.isAccommodated === incoming.isAccommodated &&
          JSON.stringify(prev.policy) === JSON.stringify(incoming.policy)
        ) {
          return prev;
        }
        return incoming;
      });
    };

    const handleStopEvent = () => {
      if (token) {
        try {
          localStorage.removeItem(`${STORAGE_PREFIX}${token}`);
        } catch {}
      }
      setConfig(null);
    };

    window.addEventListener('qv:exam-proctoring-config', handleConfigEvent as EventListener);
    window.addEventListener('qv:stop-exam-media', handleStopEvent);
    return () => {
      window.removeEventListener('qv:exam-proctoring-config', handleConfigEvent as EventListener);
      window.removeEventListener('qv:stop-exam-media', handleStopEvent);
    };
  }, [token]);

  if (!isActiveExamRoute || !config?.attemptId || !config?.policy) {
    return null;
  }

  return (
    <LiveProctoringMonitor
      attemptId={config.attemptId}
      quizId={config.quizId}
      policy={config.policy}
      isAccommodated={config.isAccommodated}
      studentToken={config.studentToken || token}
    />
  );
}
