'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import {
  GraduationCap,
  Clock,
  Award,
  Layers,
  HelpCircle,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ShieldCheck,
  CheckCircle2,
  Bookmark,
  Check,
  X,
  RotateCcw,
  Maximize2,
  Minimize2,
  Wifi,
  WifiOff,
  Menu,
  ChevronLeft,
  ChevronRight,
  Send,
  Flag,
  FileText,
  Eye,
  Sparkles,
  Info,
  Fingerprint,
} from 'lucide-react';
import {
  studentExamService,
  StudentAttemptDetail,
  StudentQuestionItem,
  StudentSectionItem,
} from '@/services/studentExamService';
import { securityService } from '@/services/securityService';
import { ThemeToggle } from '@/components/ui/ThemeToggle';
import { DynamicWatermark } from '@/components/exam/DynamicWatermark';
import { CaptureSignalMonitor } from '@/components/exam/CaptureSignalMonitor';
import { CaptureCapabilityCheck } from '@/components/exam/CaptureCapabilityCheck';
import { LiveProctoringMonitor } from '@/components/exam/LiveProctoringMonitor';
import { interruptionService } from '@/services/interruptionService';
import { InterruptionRecoveryModal, InterruptionType } from '@/components/exam/InterruptionRecoveryModal';
import { FullscreenGate } from '@/components/exam/FullscreenGate';
import { NetworkStatusToast, NetworkToastMode } from '@/components/exam/NetworkStatusToast';

export default function ExamAttemptPage() {
  const params = useParams();
  const router = useRouter();
  const token = (params?.token as string) || '';

  // Attempt Data
  const [loading, setLoading] = useState(true);
  const [attemptDetail, setAttemptDetail] = useState<StudentAttemptDetail | null>(null);
  const [sessionToken, setSessionToken] = useState<string>('');
  const [error, setError] = useState<string | null>(null);

  // Active View State
  const [currentSectionIndex, setCurrentSectionIndex] = useState(0);
  const [currentQuestionIndex, setCurrentQuestionIndex] = useState(0);
  const [visitedQuestionIds, setVisitedQuestionIds] = useState<Set<string>>(new Set());
  const [localAnswers, setLocalAnswers] = useState<Record<string, {
    selected_option_ids: string[];
    text_response: string;
    is_flagged_for_review: boolean;
  }>>({});

  // Sync & Connection State
  const [syncStatus, setSyncStatus] = useState<'saved' | 'syncing' | 'failed' | 'offline'>('saved');
  const [isOnline, setIsOnline] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);

  // Mobile Question Palette Drawer
  const [isMobilePaletteOpen, setIsMobilePaletteOpen] = useState(false);

  // Authoritative Server Countdown Timer
  const [remainingSeconds, setRemainingSeconds] = useState<number>(0);
  const [examConcluded, setExamConcluded] = useState<boolean>(false);
  const [navigatingToReview, setNavigatingToReview] = useState<boolean>(false);
  const timerIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const submitActionLockRef = useRef<boolean>(false);
  const inFlightFlushRef = useRef<Promise<boolean> | null>(null);

  // Time spent per question tracking & debounced batch answer queue
  const questionStartTimeRef = useRef<number>(Date.now());
  const pendingAnswerBatchRef = useRef<
    Record<
      string,
      {
        quiz_question_id: string;
        selected_option_ids: string[];
        text_response: string;
        is_flagged_for_review: boolean;
        time_spent_seconds: number;
        idempotency_key: string;
      }
    >
  >({});
  const answerDebounceTimerRef = useRef<NodeJS.Timeout | null>(null);

  // Phase 14 Security & Anti-Cheating Telemetry State
  const [securityWarning, setSecurityWarning] = useState<string | null>(null);
  const [tabSwitchCount, setTabSwitchCount] = useState<number>(0);
  const [fullscreenRequiredPrompt, setFullscreenRequiredPrompt] = useState<boolean>(false);
  const eventSequenceRef = useRef<number>(1);

  // Phase 22 Advanced Browser Examination Lockdown State
  const [fullscreenExitCount, setFullscreenExitCount] = useState<number>(0);
  const [isExamPaused, setIsExamPaused] = useState<boolean>(false);
  const [showFullscreenModal, setShowFullscreenModal] = useState<boolean>(false);
  const lastFocusLossTimestampRef = useRef<number>(0);

  // Phase 27 Interruption & Incident Management State
  const [interruptionModalOpen, setInterruptionModalOpen] = useState<boolean>(false);
  const [interruptionType, setInterruptionType] = useState<InterruptionType>('network_offline');
  const [interruptionMessage, setInterruptionMessage] = useState<string | undefined>(undefined);
  const [queuedAnswersCount, setQueuedAnswersCount] = useState<number>(0);
  const [networkToast, setNetworkToast] = useState<NetworkToastMode>('hidden');
  const networkToastTimerRef = useRef<NodeJS.Timeout | null>(null);

  const showTimedSyncedToast = useCallback(() => {
    setNetworkToast('synced');
    if (networkToastTimerRef.current) {
      clearTimeout(networkToastTimerRef.current);
    }
    networkToastTimerRef.current = setTimeout(() => {
      setNetworkToast('hidden');
      networkToastTimerRef.current = null;
    }, 4000);
  }, []);

  // 0. Guard against accessing concluded examinations (scoped by attempt/candidate)
  useEffect(() => {
    if (typeof window !== 'undefined' && token) {
      studentExamService.clearLegacyConcluded(token);
      const sess = studentExamService.getSession(token);
      const keyId = sess.attemptId || sess.registrationCode;
      if (keyId && studentExamService.isConcluded(token, keyId)) {
        router.replace(`/exam/${token}/result`);
      }
    }
  }, [token, router]);

  // 1. Initial Load & Attempt Verification
  useEffect(() => {
    async function initExam() {
      if (!token) return;
      try {
        setLoading(true);
        setError(null);

        const session = studentExamService.getSession(token);
        if (!session.sessionToken || !session.attemptId) {
          // Attempt credentials missing in session storage, redirect to landing
          router.replace(`/exam/${token}`);
          return;
        }

        setSessionToken(session.sessionToken);

        const data = await studentExamService.getAttemptQuestions(session.attemptId, session.sessionToken);
        setAttemptDetail(data);
        setRemainingSeconds(data.remaining_seconds);

        // Prepopulate answers from attempt records
        const initialAnswers: Record<string, any> = {};
        const initialVisited = new Set<string>();

        if (data.questions.length > 0) {
          initialVisited.add(data.questions[0].id);
        }

        Object.entries(data.answers || {}).forEach(([qid, ans]) => {
          initialAnswers[qid] = {
            selected_option_ids: ans.selected_option_ids || [],
            text_response: ans.text_response || '',
            is_flagged_for_review: !!ans.is_flagged_for_review,
          };
          initialVisited.add(qid);
        });

        // Phase 22: Restore any locally cached un-synced answers from accidental reloads
        try {
          if (typeof window !== 'undefined') {
            const cached = localStorage.getItem(`qv_cached_answers_${session.attemptId}`);
            if (cached) {
              const parsed = JSON.parse(cached);
              Object.assign(initialAnswers, parsed);
            }
          }
        } catch {}

        setLocalAnswers(initialAnswers);
        setVisitedQuestionIds(initialVisited);
      } catch (err: any) {
        const msg = (err.message || '').toLowerCase();
        if (msg.includes('submitted') || msg.includes('concluded') || msg.includes('finalized') || msg.includes('403')) {
          const sess = studentExamService.getSession(token);
          studentExamService.markConcluded(token, sess.attemptId || sess.registrationCode);
          router.replace(`/exam/${token}/result`);
          return;
        }
        setError(err.message || 'Failed to initialize active examination session.');
      } finally {
        setLoading(false);
      }
    }
    initExam();
  }, [token, router]);

  // 2. Offline Queue Flusher
  const flushOfflineQueues = useCallback(async (attId: string, sessToken: string): Promise<boolean> => {
    try {
      const pendingEventsRaw = localStorage.getItem(`qv_pending_events_${attId}`);
      if (pendingEventsRaw) {
        const events = JSON.parse(pendingEventsRaw);
        if (Array.isArray(events) && events.length > 0) {
          await securityService.submitSecurityEvents(attId, sessToken, events);
          localStorage.removeItem(`qv_pending_events_${attId}`);
        }
      }
    } catch {}

    try {
      const pendingAnswersRaw = localStorage.getItem(`qv_pending_answers_${attId}`);
      if (!pendingAnswersRaw) return true;
      const answersMap = JSON.parse(pendingAnswersRaw);
      const entries = Object.entries(answersMap);
      if (entries.length === 0) {
        localStorage.removeItem(`qv_pending_answers_${attId}`);
        setQueuedAnswersCount(0);
        return true;
      }

      const batchList = entries.map(([qid, ansData]: [string, any]) => ({
        quiz_question_id: qid,
        selected_option_ids: ansData.selected_option_ids || [],
        text_response: ansData.text_response || '',
        is_flagged_for_review: Boolean(ansData.is_flagged_for_review),
        time_spent_seconds: ansData.time_spent_seconds || 5,
        idempotency_key: ansData.idempotency_key || `ans_${attId}_${qid}_${Date.now()}`,
      }));

      await studentExamService.batchSaveAnswers(attId, sessToken, batchList);
      localStorage.removeItem(`qv_pending_answers_${attId}`);
      setQueuedAnswersCount(0);
      return true;
    } catch {
      return false;
    }
  }, []);

  // 2. Network connectivity listeners
  useEffect(() => {
    const handleOnline = async () => {
      setIsOnline(true);
      setInterruptionModalOpen(false);
      if (attemptDetail && sessionToken) {
        setSyncStatus('syncing');
        setNetworkToast('syncing');
        await flushOfflineQueues(attemptDetail.attempt_id, sessionToken);
        setSyncStatus('saved');
        showTimedSyncedToast();
        sendSecurityEvent('NETWORK', 'NETWORK_RECONNECTED');
        interruptionService.recordInterruptionEvent(sessionToken, {
          attempt_id: attemptDetail.attempt_id,
          quiz_id: attemptDetail.quiz_id || attemptDetail.attempt_id,
          event_type: 'NETWORK_ONLINE',
          severity_level: 0,
          idempotency_key: `net_on_${attemptDetail.attempt_id}_${Date.now()}`,
        }).catch(() => {});
      } else {
        setSyncStatus('saved');
        showTimedSyncedToast();
      }
    };
    const handleOffline = () => {
      setIsOnline(false);
      setSyncStatus('offline');
      setNetworkToast('offline');
      setInterruptionType('network_offline');
      setInterruptionModalOpen(true);
      try {
        const pending = JSON.parse(localStorage.getItem(`qv_pending_answers_${attemptDetail?.attempt_id}`) || '{}');
        setQueuedAnswersCount(Object.keys(pending).length);
      } catch {}
      setSecurityWarning('Network Disconnected: Your answers are saved locally on this device and will sync automatically when reconnected.');
      if (attemptDetail && sessionToken) {
        sendSecurityEvent('NETWORK', 'NETWORK_DISCONNECTED');
        interruptionService.recordInterruptionEvent(sessionToken, {
          attempt_id: attemptDetail.attempt_id,
          quiz_id: attemptDetail.quiz_id || attemptDetail.attempt_id,
          event_type: 'NETWORK_OFFLINE',
          severity_level: 1,
          idempotency_key: `net_off_${attemptDetail.attempt_id}_${Date.now()}`,
        }).catch(() => {});
      }
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [attemptDetail, sessionToken, flushOfflineQueues, showTimedSyncedToast]);

  // 2b. Phase 14 & 22 Security Telemetry Sender
  const sendSecurityEvent = useCallback(async (
    category: string,
    eventName: string,
    durationMs?: number,
    metadata?: Record<string, any>
  ) => {
    if (!attemptDetail || !sessionToken) return;
    const seq = eventSequenceRef.current++;
    const eventItem = {
      event_category: category,
      event_name: eventName,
      client_timestamp: new Date().toISOString(),
      duration_ms: durationMs,
      sequence_number: seq,
      event_metadata: metadata,
    };

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      try {
        const existing = JSON.parse(localStorage.getItem(`qv_pending_events_${attemptDetail.attempt_id}`) || '[]');
        existing.push(eventItem);
        localStorage.setItem(`qv_pending_events_${attemptDetail.attempt_id}`, JSON.stringify(existing.slice(-50)));
      } catch {}
      return;
    }

    try {
      const res = await securityService.submitSecurityEvents(attemptDetail.attempt_id, sessionToken, [eventItem]);
      if (res.warnings && res.warnings.length > 0) {
        setSecurityWarning(res.warnings[0]);
      }
    } catch {
      try {
        const existing = JSON.parse(localStorage.getItem(`qv_pending_events_${attemptDetail.attempt_id}`) || '[]');
        existing.push(eventItem);
        localStorage.setItem(`qv_pending_events_${attemptDetail.attempt_id}`, JSON.stringify(existing.slice(-50)));
      } catch {}
    }
  }, [attemptDetail, sessionToken]);

  // Explicit Fullscreen Requester
  const requestFullscreenExplicit = async () => {
    try {
      if (document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen();
      } else if ((document.documentElement as any).webkitRequestFullscreen) {
        await (document.documentElement as any).webkitRequestFullscreen();
      }
      setIsFullscreen(true);
      setShowFullscreenModal(false);
      setIsExamPaused(false);
      setFullscreenRequiredPrompt(false);
      sendSecurityEvent('FULLSCREEN', 'FULLSCREEN_ENTER');
    } catch (err) {
      console.warn('Fullscreen entry declined or unsupported on device:', err);
    }
  };

  // Phase 27: Interruption Session Recovery & Offline Synchronization Handler
  const handleSyncAndResumeFromInterruption = async () => {
    if (!attemptDetail || !sessionToken) return;
    try {
      const recoveryRes = await interruptionService.recoverSession(sessionToken, {
        attempt_id: attemptDetail.attempt_id,
        quiz_id: attemptDetail.quiz_id || attemptDetail.attempt_id,
        reason: interruptionType.toUpperCase(),
        offline_answers_count: queuedAnswersCount,
      });

      if (recoveryRes.recovery_status === 'EXPIRED') {
        setExamConcluded(true);
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new Event('qv:stop-exam-media'));
        }
        router.replace(`/exam/${token}/result`);
        return;
      }

      if (recoveryRes.server_remaining_seconds !== undefined) {
        setRemainingSeconds(recoveryRes.server_remaining_seconds);
      }

      await flushOfflineQueues(attemptDetail.attempt_id, sessionToken);
      setQueuedAnswersCount(0);
      setIsExamPaused(false);
      setInterruptionModalOpen(false);
    } catch (err) {
      console.error('Failed to resume from interruption', err);
      setInterruptionModalOpen(false);
      setIsExamPaused(false);
    }
  };

  // 2c. Phase 22 Browser Event Listeners
  useEffect(() => {
    if (!attemptDetail || !sessionToken) return;
    const policy = attemptDetail.security_policy;
    if (!policy) return;

    let hiddenStartTime: number | null = null;

    // Helper: Is active target inside an editable answer input
    const isInsideAnswerInput = (target: EventTarget | null) => {
      if (!target || !(target as HTMLElement).tagName) return false;
      const tag = (target as HTMLElement).tagName.toUpperCase();
      return tag === 'INPUT' || tag === 'TEXTAREA' || (target as HTMLElement).isContentEditable;
    };

    // 500ms Debounced Focus Loss & Tab Switch Handler
    const handleFocusLoss = (source: string) => {
      const now = Date.now();
      if (now - lastFocusLossTimestampRef.current < 500) {
        return; // Deduplicate simultaneous events
      }
      lastFocusLossTimestampRef.current = now;

      setTabSwitchCount((prev) => {
        const next = prev + 1;
        const maxPermitted = policy.max_focus_loss_count || policy.max_focus_losses_warning || 5;
        if (next >= maxPermitted) {
          setSecurityWarning(
            `Focus loss threshold reached (${next}/${maxPermitted}). All background transitions are timestamped for invigilator review.`
          );
        }
        return next;
      });

      sendSecurityEvent('FOCUS_LOSS', source === 'blur' ? 'WINDOW_FOCUS_LOST' : 'TAB_HIDDEN', undefined, { source });

      // Phase 27: Centralized Interruption Event Reporting
      const isMobile = /android|iphone|ipad|ipod/i.test(navigator.userAgent);
      const evType = isMobile ? 'APP_BACKGROUND' : 'TAB_SWITCH';
      interruptionService.recordInterruptionEvent(sessionToken, {
        attempt_id: attemptDetail.attempt_id,
        quiz_id: attemptDetail.quiz_id || attemptDetail.attempt_id,
        event_type: evType,
        severity_level: 2,
        idempotency_key: `evt_${attemptDetail.attempt_id}_${evType}_${now}`,
        details: {
          source,
          platform: isMobile ? 'mobile' : 'desktop',
          switch_count: tabSwitchCount + 1,
        },
      }).then((res) => {
        if (res.action_required === 'EXAM_PAUSED') {
          setIsExamPaused(true);
          setInterruptionType(isMobile ? 'app_switched' : 'focus_lost');
          setInterruptionModalOpen(true);
        } else if (res.action_required === 'REVALIDATION_REQUIRED') {
          setIsExamPaused(true);
          setInterruptionType('revalidation_required');
          setInterruptionModalOpen(true);
        }
      }).catch(() => {});
    };

    const handleFocusGained = (source: string) => {
      const dur = hiddenStartTime ? Date.now() - hiddenStartTime : undefined;
      hiddenStartTime = null;
      sendSecurityEvent('FOCUS_LOSS', source === 'focus' ? 'WINDOW_FOCUS_GAINED' : 'TAB_VISIBLE', dur, { source });
    };

    // Visibility Change
    const handleVisibilityChange = () => {
      if (document.hidden) {
        hiddenStartTime = Date.now();
        handleFocusLoss('visibilitychange');
      } else {
        handleFocusGained('visibilitychange');
      }
    };

    // Window Focus / Blur
    const handleWindowBlur = () => {
      handleFocusLoss('blur');
    };
    const handleWindowFocus = () => {
      handleFocusGained('focus');
    };

    // Fullscreen change
    const handleFullscreenChange = () => {
      const isFs = !!(document.fullscreenElement || (document as any).webkitFullscreenElement);
      setIsFullscreen(isFs);

      // Back up answers to localStorage on fullscreen transitions
      try {
        localStorage.setItem(`qv_cached_answers_${attemptDetail.attempt_id}`, JSON.stringify(localAnswers));
      } catch {}

      if (!isFs) {
        setFullscreenExitCount((prev) => prev + 1);
        sendSecurityEvent('FULLSCREEN', 'FULLSCREEN_EXIT');

        const fsPolicy = policy.fullscreen_exit_policy || (policy.require_fullscreen ? 'warning_only' : 'none');
        if (fsPolicy === 'pause_exam') {
          setIsExamPaused(true);
        } else if (fsPolicy === 'record_incident' || fsPolicy === 'flag_review' || policy.require_fullscreen) {
          setShowFullscreenModal(true);
        }
      } else {
        setIsExamPaused(false);
        setShowFullscreenModal(false);
        setFullscreenRequiredPrompt(false);
        sendSecurityEvent('FULLSCREEN', 'FULLSCREEN_ENTER');
      }
    };

    // Keyboard Shortcut Interception & Deterrence
    const handleKeyDown = (e: KeyboardEvent) => {
      const inInput = isInsideAnswerInput(e.target);

      // 1. Deter Print shortcut: Ctrl+P / Cmd+P
      if ((e.ctrlKey || e.metaKey) && (e.key === 'p' || e.key === 'P')) {
        e.preventDefault();
        setSecurityWarning('Printing examination material is restricted.');
        sendSecurityEvent('PRINT', 'PRINT_ATTEMPT');
        return;
      }

      // 2. Deter DevTools shortcuts (F12, Ctrl+Shift+I, Ctrl+Shift+J, Ctrl+U)
      if (
        e.key === 'F12' ||
        ((e.ctrlKey || e.metaKey) && e.shiftKey && ['I', 'i', 'J', 'j', 'C', 'c'].includes(e.key)) ||
        ((e.ctrlKey || e.metaKey) && (e.key === 'u' || e.key === 'U'))
      ) {
        e.preventDefault();
        setSecurityWarning('Developer console shortcuts are restricted within the examination interface.');
        return;
      }

      // 3. Copy / Cut shortcut deterrence outside answer inputs
      if ((e.ctrlKey || e.metaKey) && ['c', 'C', 'x', 'X'].includes(e.key)) {
        if (policy.disable_copy !== false || policy.block_copy_paste) {
          if (!inInput) {
            e.preventDefault();
            setSecurityWarning('Copying question text is prohibited.');
            sendSecurityEvent('CLIPBOARD', 'RESTRICTED_COPY_ATTEMPT');
          }
        }
      }

      // 4. Paste shortcut deterrence
      if ((e.ctrlKey || e.metaKey) && ['v', 'V'].includes(e.key)) {
        if (policy.disable_paste) {
          e.preventDefault();
          setSecurityWarning('Pasting into answer response fields is restricted.');
          sendSecurityEvent('CLIPBOARD', 'RESTRICTED_PASTE_ATTEMPT');
        }
      }
    };

    // Clipboard events
    const handleCopy = (e: ClipboardEvent) => {
      if (policy.disable_copy !== false || policy.block_copy_paste) {
        if (!isInsideAnswerInput(e.target)) {
          e.preventDefault();
          setSecurityWarning('Copying question text is prohibited.');
          sendSecurityEvent('CLIPBOARD', 'RESTRICTED_COPY_ATTEMPT');
        }
      }
    };

    const handlePaste = (e: ClipboardEvent) => {
      if (policy.disable_paste) {
        e.preventDefault();
        setSecurityWarning('Pasting is restricted in this examination.');
        sendSecurityEvent('CLIPBOARD', 'RESTRICTED_PASTE_ATTEMPT');
      }
    };

    const handleCut = (e: ClipboardEvent) => {
      if (policy.disable_copy !== false || policy.block_copy_paste) {
        if (!isInsideAnswerInput(e.target)) {
          e.preventDefault();
          sendSecurityEvent('CLIPBOARD', 'RESTRICTED_COPY_ATTEMPT');
        }
      }
    };

    // Context menu deterrence
    const handleContextMenu = (e: MouseEvent) => {
      if (policy.disable_context_menu !== false || policy.block_context_menu) {
        e.preventDefault();
        setSecurityWarning('Context menu is restricted during the examination.');
        sendSecurityEvent('CONTEXT_MENU', 'CONTEXT_MENU_ATTEMPT');
      }
    };

    // BeforePrint
    const handleBeforePrint = () => {
      setSecurityWarning('Printing examination material is restricted.');
      sendSecurityEvent('PRINT', 'PRINT_ATTEMPT');
    };

    // Navigation Protection: beforeunload warning
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (policy.navigation_warning !== false) {
        e.preventDefault();
        e.returnValue = 'You have an active examination attempt in progress. Leaving may finalize your submission.';
        return e.returnValue;
      }
    };

    // History popstate trap for browser back button
    window.history.pushState(null, '', window.location.href);
    const handlePopState = () => {
      window.history.pushState(null, '', window.location.href);
      setSecurityWarning('Browser back navigation is restricted during the examination.');
      sendSecurityEvent('NAVIGATION', 'NAVIGATION_ATTEMPT');
    };

    if (policy.track_tab_switch !== false) {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }
    if (policy.track_focus_loss !== false) {
      window.addEventListener('blur', handleWindowBlur);
      window.addEventListener('focus', handleWindowFocus);
    }
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('copy', handleCopy);
    document.addEventListener('paste', handlePaste);
    document.addEventListener('cut', handleCut);
    document.addEventListener('contextmenu', handleContextMenu);
    window.addEventListener('beforeprint', handleBeforePrint);
    window.addEventListener('beforeunload', handleBeforeUnload);
    window.addEventListener('popstate', handlePopState);

    if (policy.require_fullscreen && !document.fullscreenElement) {
      setFullscreenRequiredPrompt(true);
    }

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('blur', handleWindowBlur);
      window.removeEventListener('focus', handleWindowFocus);
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('copy', handleCopy);
      document.removeEventListener('paste', handlePaste);
      document.removeEventListener('cut', handleCut);
      document.removeEventListener('contextmenu', handleContextMenu);
      window.removeEventListener('beforeprint', handleBeforePrint);
      window.removeEventListener('beforeunload', handleBeforeUnload);
      window.removeEventListener('popstate', handlePopState);
    };
  }, [attemptDetail, sessionToken, sendSecurityEvent, localAnswers]);

  // 3. Countdown Timer Engine
  useEffect(() => {
    if (remainingSeconds <= 0) return;

    timerIntervalRef.current = setInterval(() => {
      setRemainingSeconds((prev) => {
        if (prev <= 1) {
          clearInterval(timerIntervalRef.current!);
          handleTimeExpired();
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => {
      if (timerIntervalRef.current) clearInterval(timerIntervalRef.current);
    };
  }, [remainingSeconds]);

  const handleTimeExpired = async () => {
    if (submitActionLockRef.current || examConcluded) return;
    submitActionLockRef.current = true;
    setNavigatingToReview(true);
    setExamConcluded(true);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('qv:stop-exam-media'));
    }
    if (!attemptDetail || !sessionToken) return;
    if (currentQuestion) {
      const ans = localAnswers[currentQuestion.id];
      if (ans && (ans.selected_option_ids.length > 0 || ans.text_response.trim().length > 0 || ans.is_flagged_for_review || pendingAnswerBatchRef.current[currentQuestion.id])) {
        const timeSpent = Math.max(1, Math.round((Date.now() - questionStartTimeRef.current) / 1000));
        questionStartTimeRef.current = Date.now();
        const prevQueued = pendingAnswerBatchRef.current[currentQuestion.id];
        pendingAnswerBatchRef.current[currentQuestion.id] = {
          quiz_question_id: currentQuestion.id,
          selected_option_ids: ans.selected_option_ids,
          text_response: ans.text_response,
          is_flagged_for_review: ans.is_flagged_for_review,
          time_spent_seconds: prevQueued ? prevQueued.time_spent_seconds + timeSpent : timeSpent,
          idempotency_key: `ans_${attemptDetail.attempt_id}_${currentQuestion.id}_${Date.now()}`,
        };
      }
    }
    await flushAnswerBatch();
    await flushOfflineQueues(attemptDetail.attempt_id, sessionToken);
    try {
      await studentExamService.submitAttempt(attemptDetail.attempt_id, sessionToken);
    } catch {
      // Ignored if already auto-submitted on server
    } finally {
      const sess = studentExamService.getSession(token);
      studentExamService.markConcluded(token, attemptDetail?.attempt_id || sess.registrationCode);
      router.replace(`/exam/${token}/result`);
    }
  };

  // Fullscreen Toggle
  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(() => {});
      setIsFullscreen(true);
    } else {
      document.exitFullscreen().catch(() => {});
      setIsFullscreen(false);
    }
  };

  // 4. Section & Question Derivations
  const sections = attemptDetail?.sections || [];
  const currentSection: StudentSectionItem | undefined = sections[currentSectionIndex];

  // Filter questions belonging to current section (or all if no sections)
  const allQuestions = attemptDetail?.questions || [];
  const sectionQuestions = currentSection
    ? allQuestions.filter((q) => q.section_id === currentSection.id)
    : allQuestions;

  const currentQuestion: StudentQuestionItem | undefined = sectionQuestions[currentQuestionIndex];

  // Flush any debounced answer updates atomically in one batch request
  const flushAnswerBatch = useCallback(async (): Promise<boolean> => {
    if (answerDebounceTimerRef.current) {
      clearTimeout(answerDebounceTimerRef.current);
      answerDebounceTimerRef.current = null;
    }
    if (inFlightFlushRef.current) {
      await inFlightFlushRef.current.catch(() => false);
    }
    if (!attemptDetail || !sessionToken) return true;

    const runFlush = async (): Promise<boolean> => {
      let allSucceeded = true;
      while (Object.keys(pendingAnswerBatchRef.current).length > 0) {
        const queuedEntries = Object.values(pendingAnswerBatchRef.current);
        pendingAnswerBatchRef.current = {};

        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          setSyncStatus('offline');
          setNetworkToast('offline');
          try {
            const pending = JSON.parse(localStorage.getItem(`qv_pending_answers_${attemptDetail.attempt_id}`) || '{}');
            queuedEntries.forEach((op) => {
              pending[op.quiz_question_id] = op;
            });
            localStorage.setItem(`qv_pending_answers_${attemptDetail.attempt_id}`, JSON.stringify(pending));
            setQueuedAnswersCount(Object.keys(pending).length);
          } catch {}
          allSucceeded = false;
          break;
        }

        try {
          setSyncStatus('syncing');
          await studentExamService.batchSaveAnswers(attemptDetail.attempt_id, sessionToken, queuedEntries);
          setSyncStatus('saved');
          if (networkToast === 'offline' || networkToast === 'syncing') {
            showTimedSyncedToast();
          }
        } catch {
          setSyncStatus('failed');
          setNetworkToast('offline');
          try {
            const pending = JSON.parse(localStorage.getItem(`qv_pending_answers_${attemptDetail.attempt_id}`) || '{}');
            queuedEntries.forEach((op) => {
              pending[op.quiz_question_id] = op;
            });
            localStorage.setItem(`qv_pending_answers_${attemptDetail.attempt_id}`, JSON.stringify(pending));
            setQueuedAnswersCount(Object.keys(pending).length);
          } catch {}
          allSucceeded = false;
          break;
        }
      }
      return allSucceeded;
    };

    const promise = runFlush();
    inFlightFlushRef.current = promise;
    try {
      return await promise;
    } finally {
      if (inFlightFlushRef.current === promise) {
        inFlightFlushRef.current = null;
      }
    }
  }, [attemptDetail, sessionToken, networkToast, showTimedSyncedToast]);

  useEffect(() => {
    return () => {
      if (answerDebounceTimerRef.current) {
        clearTimeout(answerDebounceTimerRef.current);
      }
      if (Object.keys(pendingAnswerBatchRef.current).length > 0) {
        flushAnswerBatch();
      }
    };
  }, [flushAnswerBatch]);

  const handleGoToReview = async () => {
    if (submitActionLockRef.current || navigatingToReview || examConcluded) return;
    submitActionLockRef.current = true;
    setNavigatingToReview(true);

    try {
      if (currentQuestion && attemptDetail && sessionToken) {
        const ans = localAnswers[currentQuestion.id];
        if (
          ans &&
          (ans.selected_option_ids.length > 0 ||
            ans.text_response.trim().length > 0 ||
            ans.is_flagged_for_review ||
            pendingAnswerBatchRef.current[currentQuestion.id])
        ) {
          const timeSpent = Math.max(1, Math.round((Date.now() - questionStartTimeRef.current) / 1000));
          questionStartTimeRef.current = Date.now();
          const prevQueued = pendingAnswerBatchRef.current[currentQuestion.id];
          pendingAnswerBatchRef.current[currentQuestion.id] = {
            quiz_question_id: currentQuestion.id,
            selected_option_ids: ans.selected_option_ids,
            text_response: ans.text_response,
            is_flagged_for_review: ans.is_flagged_for_review,
            time_spent_seconds: prevQueued ? prevQueued.time_spent_seconds + timeSpent : timeSpent,
            idempotency_key: `ans_${attemptDetail.attempt_id}_${currentQuestion.id}_${Date.now()}`,
          };
        }
      }

      const batchOk = await flushAnswerBatch();
      if (attemptDetail && sessionToken) {
        const offlineOk = await flushOfflineQueues(attemptDetail.attempt_id, sessionToken);
        if (!batchOk || !offlineOk) {
          setSyncStatus('failed');
          setNetworkToast('offline');
          submitActionLockRef.current = false;
          setNavigatingToReview(false);
          return;
        }
      }

      router.push(`/exam/${token}/review`);
    } catch {
      submitActionLockRef.current = false;
      setNavigatingToReview(false);
    }
  };

  // Helper to persist answer updates (caches immediately locally, batches server sync over a 1.5s debounce window)
  const persistAnswer = (
    questionId: string,
    selectedOptionIds: string[],
    textResponse: string,
    isFlagged: boolean
  ) => {
    if (!attemptDetail || !sessionToken) return;

    const timeSpent = Math.max(1, Math.round((Date.now() - questionStartTimeRef.current) / 1000));
    questionStartTimeRef.current = Date.now();

    const prevQueued = pendingAnswerBatchRef.current[questionId];
    const ansPayload = {
      quiz_question_id: questionId,
      selected_option_ids: selectedOptionIds,
      text_response: textResponse,
      is_flagged_for_review: isFlagged,
      time_spent_seconds: prevQueued ? prevQueued.time_spent_seconds + timeSpent : timeSpent,
      idempotency_key: `ans_${attemptDetail.attempt_id}_${questionId}_${Date.now()}`,
    };

    // Cache locally immediately in localStorage for crash / accidental reload recovery
    try {
      const cache = JSON.parse(localStorage.getItem(`qv_cached_answers_${attemptDetail.attempt_id}`) || '{}');
      cache[questionId] = { selected_option_ids: selectedOptionIds, text_response: textResponse, is_flagged_for_review: isFlagged };
      localStorage.setItem(`qv_cached_answers_${attemptDetail.attempt_id}`, JSON.stringify(cache));
    } catch {}

    // If offline, buffer in offline queue
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setSyncStatus('offline');
      try {
        const pending = JSON.parse(localStorage.getItem(`qv_pending_answers_${attemptDetail.attempt_id}`) || '{}');
        pending[questionId] = ansPayload;
        localStorage.setItem(`qv_pending_answers_${attemptDetail.attempt_id}`, JSON.stringify(pending));
      } catch {}
      return;
    }

    pendingAnswerBatchRef.current[questionId] = ansPayload;
    setSyncStatus('syncing');
    if (answerDebounceTimerRef.current) {
      clearTimeout(answerDebounceTimerRef.current);
    }
    answerDebounceTimerRef.current = setTimeout(() => {
      flushAnswerBatch();
    }, 1500);
  };

  // Handle Option Selection (Single or Multiple Choice)
  const handleOptionSelect = (optionId: string) => {
    if (!currentQuestion) return;
    if (attemptDetail && !attemptDetail.allow_answer_change) {
      const alreadyHas = localAnswers[currentQuestion.id]?.selected_option_ids?.length > 0;
      if (alreadyHas) return;
    }

    const currentAnswer = localAnswers[currentQuestion.id] || {
      selected_option_ids: [],
      text_response: '',
      is_flagged_for_review: false,
    };

    let updatedOptions: string[] = [];
    if (currentQuestion.question_type === 'multiple_choice') {
      if (currentAnswer.selected_option_ids.includes(optionId)) {
        updatedOptions = currentAnswer.selected_option_ids.filter((id) => id !== optionId);
      } else {
        updatedOptions = [...currentAnswer.selected_option_ids, optionId];
      }
    } else {
      // Single choice, true_false
      updatedOptions = [optionId];
    }

    const updated = {
      ...currentAnswer,
      selected_option_ids: updatedOptions,
    };

    setLocalAnswers((prev) => ({ ...prev, [currentQuestion.id]: updated }));
    persistAnswer(currentQuestion.id, updatedOptions, updated.text_response, updated.is_flagged_for_review);
  };

  // Handle Short Answer input
  const handleTextChange = (text: string) => {
    if (!currentQuestion) return;
    const currentAnswer = localAnswers[currentQuestion.id] || {
      selected_option_ids: [],
      text_response: '',
      is_flagged_for_review: false,
    };

    const updated = {
      ...currentAnswer,
      text_response: text,
    };

    setLocalAnswers((prev) => ({ ...prev, [currentQuestion.id]: updated }));
  };

  const handleTextBlur = () => {
    if (!currentQuestion) return;
    const ans = localAnswers[currentQuestion.id];
    if (ans) {
      persistAnswer(currentQuestion.id, ans.selected_option_ids, ans.text_response, ans.is_flagged_for_review);
    }
  };

  // Handle Clear Answer
  const handleClearAnswer = () => {
    if (!currentQuestion) return;
    if (attemptDetail && !attemptDetail.allow_answer_change) return;

    const currentAnswer = localAnswers[currentQuestion.id] || {
      selected_option_ids: [],
      text_response: '',
      is_flagged_for_review: false,
    };

    const updated = {
      ...currentAnswer,
      selected_option_ids: [],
      text_response: '',
    };

    setLocalAnswers((prev) => ({ ...prev, [currentQuestion.id]: updated }));
    persistAnswer(currentQuestion.id, [], '', updated.is_flagged_for_review);
  };

  // Toggle Mark for Review
  const handleToggleReview = () => {
    if (!currentQuestion) return;
    const currentAnswer = localAnswers[currentQuestion.id] || {
      selected_option_ids: [],
      text_response: '',
      is_flagged_for_review: false,
    };

    const updated = {
      ...currentAnswer,
      is_flagged_for_review: !currentAnswer.is_flagged_for_review,
    };

    setLocalAnswers((prev) => ({ ...prev, [currentQuestion.id]: updated }));
    persistAnswer(currentQuestion.id, updated.selected_option_ids, updated.text_response, updated.is_flagged_for_review);
  };

  // Navigation handlers
  const navigateToQuestion = (secIdx: number, qIdx: number) => {
    setCurrentSectionIndex(secIdx);
    setCurrentQuestionIndex(qIdx);

    const targetSec = sections[secIdx];
    const targetQList = targetSec
      ? allQuestions.filter((q) => q.section_id === targetSec.id)
      : allQuestions;
    const targetQ = targetQList[qIdx];

    if (targetQ) {
      setVisitedQuestionIds((prev) => {
        const next = new Set(prev);
        next.add(targetQ.id);
        return next;
      });
    }
    questionStartTimeRef.current = Date.now();
    setIsMobilePaletteOpen(false);
  };

  const handleNextQuestion = () => {
    if (currentQuestionIndex < sectionQuestions.length - 1) {
      navigateToQuestion(currentSectionIndex, currentQuestionIndex + 1);
    } else if (currentSectionIndex < sections.length - 1) {
      navigateToQuestion(currentSectionIndex + 1, 0);
    }
  };

  const handlePrevQuestion = () => {
    if (currentQuestionIndex > 0) {
      navigateToQuestion(currentSectionIndex, currentQuestionIndex - 1);
    } else if (currentSectionIndex > 0) {
      const prevSec = sections[currentSectionIndex - 1];
      const prevSecQCount = prevSec
        ? allQuestions.filter((q) => q.section_id === prevSec.id).length
        : 0;
      navigateToQuestion(currentSectionIndex - 1, Math.max(0, prevSecQCount - 1));
    }
  };

  // Keep latest handlers in a ref so the desktop keyboard shortcut listener never goes stale
  const shortcutHandlersRef = useRef({
    handleOptionSelect,
    handleNextQuestion,
    handlePrevQuestion,
    handleToggleReview,
    currentQuestion,
    attemptDetail,
    examConcluded,
    isExamPaused,
    interruptionModalOpen,
    isMobilePaletteOpen,
    securityWarning,
  });
  shortcutHandlersRef.current = {
    handleOptionSelect,
    handleNextQuestion,
    handlePrevQuestion,
    handleToggleReview,
    currentQuestion,
    attemptDetail,
    examConcluded,
    isExamPaused,
    interruptionModalOpen,
    isMobilePaletteOpen,
    securityWarning,
  };

  // Desktop Keyboard Shortcuts: 1-4 pick option, N Next, P Previous, F Flag for Review
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;

      const target = e.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) {
          return;
        }
      }

      const state = shortcutHandlersRef.current;
      if (
        !state.currentQuestion ||
        !state.attemptDetail ||
        state.examConcluded ||
        state.isExamPaused ||
        state.interruptionModalOpen ||
        state.isMobilePaletteOpen ||
        Boolean(state.securityWarning)
      ) {
        return;
      }

      const key = e.key;
      if (key >= '1' && key <= '4' && state.currentQuestion.question_type !== 'short_answer') {
        const idx = Number(key) - 1;
        const opt = state.currentQuestion.options?.[idx];
        if (opt) {
          e.preventDefault();
          state.handleOptionSelect(opt.id);
        }
        return;
      }

      const lower = key.toLowerCase();
      if (lower === 'n') {
        e.preventDefault();
        state.handleNextQuestion();
      } else if (lower === 'p' && state.attemptDetail.allow_previous_nav) {
        e.preventDefault();
        state.handlePrevQuestion();
      } else if (lower === 'f' && state.attemptDetail.allow_mark_for_review) {
        e.preventDefault();
        state.handleToggleReview();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Palette Status Counts Derivation
  let answeredCount = 0;
  let flaggedCount = 0;
  let unansweredCount = 0;
  let notVisitedCount = 0;

  allQuestions.forEach((q) => {
    const ans = localAnswers[q.id];
    const isAnswered = ans && (ans.selected_option_ids.length > 0 || ans.text_response.trim().length > 0);
    const isFlagged = ans && ans.is_flagged_for_review;
    const isVisited = visitedQuestionIds.has(q.id);

    if (isAnswered) answeredCount++;
    if (isFlagged) flaggedCount++;
    if (!isAnswered && isVisited) unansweredCount++;
    if (!isVisited) notVisitedCount++;
  });

  // Section answering rule requirements
  const currentSectionAnswered = sectionQuestions.filter((q) => {
    const a = localAnswers[q.id];
    return a && (a.selected_option_ids.length > 0 || a.text_response.trim().length > 0);
  }).length;

  // Format Timer: HH:MM:SS
  const formatTime = (totalSecs: number) => {
    const hours = Math.floor(totalSecs / 3600);
    const minutes = Math.floor((totalSecs % 3600) / 60);
    const seconds = totalSecs % 60;
    if (hours > 0) {
      return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
    }
    return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  };

  // Timer warning levels: 15m, 5m, 1m
  const isUrgentTimer = remainingSeconds <= 300; // < 5 mins
  const isWarningTimer = remainingSeconds <= 900 && remainingSeconds > 300; // < 15 mins

  if (loading) {
    return (
      <div className="min-h-screen bg-surface-base text-foreground flex flex-col items-center justify-center p-4 text-center">
        <div className="w-12 h-12 rounded-2xl border-2 border-primary-500/20 border-t-primary-500 animate-spin mb-4" />
        <h2 className="text-sm font-semibold text-foreground">Entering Secure Examination Room...</h2>
        <p className="text-xs text-muted-foreground mt-1">Preparing question paper and encrypted candidate state</p>
      </div>
    );
  }

  if (error || !attemptDetail || !currentQuestion) {
    return (
      <div className="min-h-screen bg-surface-base text-foreground flex flex-col items-center justify-center p-4">
        <div className="max-w-md w-full glass-card rounded-2xl border border-rose-500/30 p-6 text-center space-y-4 shadow-xl">
          <AlertTriangle className="w-12 h-12 text-rose-500 mx-auto" />
          <h1 className="text-base font-bold text-foreground">Examination Session Interrupted</h1>
          <p className="text-xs text-muted-foreground">{error || 'Unable to load examination questions.'}</p>
          <Link
            href={`/exam/${token}`}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-surface-elevated border border-surface-border text-xs font-medium text-foreground hover:text-primary-500 transition-colors"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> Return to Examination Gateway
          </Link>
        </div>
      </div>
    );
  }

  const currentAnswer = localAnswers[currentQuestion.id] || {
    selected_option_ids: [],
    text_response: '',
    is_flagged_for_review: false,
  };
  const isAnswered = currentAnswer.selected_option_ids.length > 0 || currentAnswer.text_response.trim().length > 0;
  const isLastQuestion =
    currentSectionIndex === sections.length - 1 &&
    currentQuestionIndex === sectionQuestions.length - 1;

  return (
    <FullscreenGate
      enabled={!examConcluded && !interruptionModalOpen}
      mode="in_exam"
      exitCount={fullscreenExitCount}
      isPaused={isExamPaused}
    >
      <div className="min-h-screen bg-surface-base text-foreground flex flex-col justify-between selection:bg-primary-500/30 relative">
      {/* Phase 23: Dynamic Student Watermark Overlay */}
      {attemptDetail?.watermark_text && (
        <DynamicWatermark
          watermarkText={attemptDetail.watermark_text}
          watermarkCode={attemptDetail.security_policy?.watermark_code}
          opacity={attemptDetail.security_policy?.watermark_opacity ?? 0.06}
          fontSize={attemptDetail.security_policy?.watermark_font_size ?? 12}
          rotationDeg={attemptDetail.security_policy?.watermark_rotation_deg ?? -25}
          spacingPx={attemptDetail.security_policy?.watermark_spacing_px ?? 140}
          updateIntervalSec={attemptDetail.security_policy?.watermark_update_interval_sec ?? 30}
          showTimestamp={true}
          className="z-10"
        />
      )}

      {/* Phase 23: Anti-Capture Signals & Shortcut Deterrence */}
      {sessionToken && attemptDetail?.attempt_id && (
        <>
          <CaptureSignalMonitor
            attemptId={attemptDetail.attempt_id}
            sessionToken={sessionToken}
            watermarkCode={attemptDetail.security_policy?.watermark_code}
            enabled={attemptDetail.security_policy?.track_screenshot_signals ?? true}
          />
          <CaptureCapabilityCheck
            attemptId={attemptDetail.attempt_id}
            sessionToken={sessionToken}
          />
        </>
      )}

      {/* 1. Header Toolbar */}
      <header className="sticky top-0 z-40 glass-nav px-3 py-2.5 sm:px-6">
        <div className="max-w-7xl mx-auto flex items-center justify-between gap-2 sm:gap-4">
          {/* Logo & Exam Title */}
          <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1">
            <div className="w-8 h-8 rounded-lg bg-primary-600/20 border border-primary-500/40 text-primary-500 flex items-center justify-center font-bold shrink-0">
              <GraduationCap className="w-4 h-4" />
            </div>
            <div className="min-w-0 flex-1">
              <h1 className="text-xs sm:text-sm font-bold text-foreground truncate">
                {attemptDetail.quiz_title}
              </h1>
              <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground font-mono truncate">
                <span className="truncate">{attemptDetail.student_name}</span>
                {attemptDetail.student_identifier && (
                  <>
                    <span className="shrink-0">&bull;</span>
                    <span className="truncate hidden xs:inline sm:inline">{attemptDetail.student_identifier}</span>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Right Header: Status Pills, Timer, Theme & Fullscreen */}
          <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
            {/* Phase 22 Browser Lockdown Status */}
            <div
              className={`hidden md:flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium border ${
                tabSwitchCount > 0
                  ? 'bg-amber-500/10 text-amber-600 dark:text-amber-300 border-amber-500/30'
                  : 'bg-primary-500/10 text-primary-600 dark:text-primary-400 border-primary-500/30'
              }`}
              title={`Browser Lockdown Active • Focus Switches: ${tabSwitchCount}`}
            >
              <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
              <span>Lockdown Active</span>
              {tabSwitchCount > 0 && (
                <span className="ml-0.5 px-1.5 rounded-full bg-amber-500/20 text-[10px] font-mono">
                  {tabSwitchCount}
                </span>
              )}
            </div>

            {/* Phase 23 Watermark Status Pill */}
            {attemptDetail.security_policy?.watermark_code && (
              <div
                className="hidden xl:flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-mono border bg-indigo-500/10 text-indigo-600 dark:text-indigo-300 border-indigo-500/30"
                title={`Forensic Watermark Active: ${attemptDetail.security_policy.watermark_code}`}
              >
                <Fingerprint className="w-3.5 h-3.5 shrink-0" />
                <span>{attemptDetail.security_policy.watermark_code}</span>
              </div>
            )}

            {/* Connection Status Indicator (icon on xs mobile, pill on sm+) */}
            <div
              className={`flex items-center gap-1.5 px-2 sm:px-2.5 py-1 rounded-full text-[11px] font-medium border ${
                syncStatus === 'saved'
                  ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20'
                  : syncStatus === 'syncing'
                  ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20'
                  : 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/20'
              }`}
              title={
                syncStatus === 'saved'
                  ? 'Answers synchronized with server'
                  : syncStatus === 'syncing'
                  ? 'Syncing answers with server...'
                  : 'Connection interrupted. Retrying...'
              }
            >
              {syncStatus === 'saved' ? (
                <>
                  <Wifi className="w-3.5 h-3.5 shrink-0" />
                  <span className="hidden sm:inline">Connected</span>
                </>
              ) : syncStatus === 'syncing' ? (
                <>
                  <span className="w-2 h-2 rounded-full bg-amber-400 animate-ping shrink-0" />
                  <span className="hidden sm:inline">Syncing...</span>
                </>
              ) : (
                <>
                  <WifiOff className="w-3.5 h-3.5 shrink-0" />
                  <span className="hidden sm:inline">Offline</span>
                </>
              )}
            </div>

            {/* Authoritative Server Countdown Timer */}
            <div
              className={`flex items-center gap-1 sm:gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-xl font-mono text-xs sm:text-sm font-bold border transition-colors ${
                isUrgentTimer
                  ? 'bg-rose-500/20 text-rose-600 dark:text-rose-300 border-rose-500/40 animate-pulse'
                  : isWarningTimer
                  ? 'bg-amber-500/20 text-amber-600 dark:text-amber-300 border-amber-500/40'
                  : 'bg-surface-elevated text-foreground border-surface-border'
              }`}
              title="Official Server Remaining Time"
            >
              <Clock className="w-3.5 h-3.5 shrink-0" />
              <span>{formatTime(remainingSeconds)}</span>
            </div>

            {/* Theme Toggle for reading comfort */}
            <ThemeToggle size="sm" showDropdown />

            {/* Fullscreen Button */}
            <button
              type="button"
              onClick={toggleFullscreen}
              className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-surface-elevated transition-colors hidden sm:inline-flex cursor-pointer"
              title="Toggle Fullscreen Mode"
            >
              {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            </button>
          </div>
        </div>
      </header>

      {/* 2. Main Workspace Layout: Question Panel + Side Palette */}
      <main className="max-w-7xl mx-auto w-full px-3.5 py-4 sm:p-6 pb-24 lg:pb-8 flex-1 grid grid-cols-1 lg:grid-cols-12 gap-5 lg:gap-6 items-start">
        {/* Left Column: Question Workspace */}
        <div className="lg:col-span-8 flex flex-col space-y-4 min-w-0">
          {/* Section Selection Bar */}
          {sections.length > 1 && (
            <div className="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-none -mx-1 px-1">
              {sections.map((sec, idx) => (
                <button
                  key={sec.id}
                  type="button"
                  onClick={() => navigateToQuestion(idx, 0)}
                  className={`px-3.5 py-2 rounded-xl text-xs font-semibold whitespace-nowrap transition-all border shrink-0 cursor-pointer ${
                    currentSectionIndex === idx
                      ? 'bg-primary-600 text-white border-primary-500 shadow-md shadow-primary-500/20'
                      : 'bg-surface-elevated text-muted-foreground border-surface-border hover:text-foreground'
                  }`}
                >
                  {sec.title}
                </button>
              ))}
            </div>
          )}

          {/* Section Answering Rules Strip */}
          {currentSection && (
            <div className="px-3.5 sm:px-4 py-2.5 rounded-xl bg-surface-elevated/70 border border-surface-border flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <span className="font-semibold text-foreground">{currentSection.title}</span>
              <span className="text-[11px]">
                {currentSection.selection_rule === 'all_compulsory' && (
                  <span className="text-emerald-600 dark:text-emerald-400 font-medium">All Compulsory</span>
                )}
                {currentSection.selection_rule === 'answer_n_of_m' && (
                  <span className="text-amber-600 dark:text-amber-400 font-medium">
                    Answer any {currentSection.required_question_count} of {sectionQuestions.length} (Answered: {currentSectionAnswered})
                  </span>
                )}
              </span>
            </div>
          )}

          {/* Question Card Box */}
          <div className="glass-card rounded-2xl border border-surface-border p-4 sm:p-6 lg:p-7 space-y-5 sm:space-y-6">
            {/* Question Header: Number, Marks, Tags */}
            <div className="flex items-center justify-between border-b border-surface-border/60 pb-3.5 flex-wrap gap-2">
              <div className="flex items-center flex-wrap gap-1.5 sm:gap-2">
                <span className="px-2.5 py-1 rounded-lg bg-primary-500/10 text-primary-600 dark:text-primary-400 border border-primary-500/20 font-bold text-xs">
                  Question {currentQuestion.question_order}
                </span>
                <span className="text-[10px] sm:text-[11px] uppercase font-mono px-2 py-0.5 rounded bg-surface-panel text-muted-foreground border border-surface-border">
                  {currentQuestion.question_type.replace('_', ' ')}
                </span>
                {currentQuestion.is_compulsory ? (
                  <span className="text-[10px] uppercase font-semibold px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                    Compulsory
                  </span>
                ) : (
                  <span className="text-[10px] uppercase font-semibold px-2 py-0.5 rounded bg-surface-panel text-muted-foreground border border-surface-border">
                    Optional
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2 text-xs font-semibold">
                <span className="text-emerald-600 dark:text-emerald-400">+{currentQuestion.marks}m</span>
                {currentQuestion.negative_marks > 0 && (
                  <span className="text-rose-600 dark:text-rose-400">(-{currentQuestion.negative_marks}m)</span>
                )}
              </div>
            </div>

            {/* Question Body Text & Equations */}
            <div className="space-y-4">
              <p className="text-sm sm:text-base font-medium text-foreground leading-relaxed whitespace-pre-line break-words select-none">
                {currentQuestion.question_text}
              </p>

              {/* Mathematical Equation Display Notice */}
              {currentQuestion.is_mathematical && (
                <div className="flex items-center gap-1.5 text-xs text-purple-600 dark:text-purple-300 font-mono bg-purple-500/10 p-2.5 rounded-xl border border-purple-500/20">
                  <Sparkles className="w-3.5 h-3.5 text-purple-500 shrink-0" />
                  <span>LaTeX / Mathematical Formulation</span>
                </div>
              )}

              {/* Code Language Snippet */}
              {currentQuestion.code_language && (
                <div className="text-[10px] font-mono text-cyan-700 dark:text-cyan-300 bg-cyan-500/10 p-2 rounded-lg border border-cyan-500/25">
                  Language: {currentQuestion.code_language}
                </div>
              )}
            </div>

            {/* Answer Options Section */}
            <div className="pt-1 space-y-3">
              {currentQuestion.question_type === 'short_answer' ? (
                <div className="space-y-2">
                  <label className="text-xs font-semibold text-muted-foreground block">
                    Type your short answer response:
                  </label>
                  <textarea
                    rows={4}
                    value={currentAnswer.text_response}
                    onChange={(e) => handleTextChange(e.target.value)}
                    onBlur={handleTextBlur}
                    placeholder="Enter your written response here..."
                    className="w-full p-3.5 rounded-xl bg-surface-elevated border border-surface-border text-sm sm:text-xs text-foreground focus:outline-none focus:border-primary-500 resize-y transition-colors"
                  />
                </div>
              ) : (
                <div className="space-y-2.5">
                  {currentQuestion.options?.map((opt, optIdx) => {
                    const isSelected = currentAnswer.selected_option_ids.includes(opt.id);
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => handleOptionSelect(opt.id)}
                        className={`w-full min-h-[48px] text-left p-3.5 sm:p-4 rounded-xl border transition-all flex items-start gap-3 group cursor-pointer ${
                          isSelected
                            ? 'bg-primary-600/15 border-primary-500 text-foreground shadow-md shadow-primary-500/10'
                            : 'bg-surface-elevated/80 border-surface-border text-foreground/90 hover:border-primary-500/50 hover:bg-surface-elevated'
                        }`}
                      >
                        {/* Selector Indicator */}
                        <div
                          className={`w-5 h-5 rounded-lg border flex items-center justify-center shrink-0 mt-0.5 transition-colors ${
                            isSelected
                              ? 'bg-primary-600 border-primary-500 text-white'
                              : 'border-surface-border bg-surface-base group-hover:border-primary-500/60'
                          }`}
                        >
                          {isSelected && <Check className="w-3.5 h-3.5 stroke-[2.5]" />}
                        </div>

                        <div className="flex-1 text-xs sm:text-sm leading-relaxed min-w-0 break-words">
                          <span>{opt.text}</span>
                        </div>

                        {optIdx < 4 && (
                          <kbd
                            className="hidden sm:inline-flex items-center justify-center w-5 h-5 rounded border border-surface-border bg-surface-panel text-[10px] font-mono text-muted-foreground shrink-0 mt-0.5"
                            title={`Press ${optIdx + 1} to select`}
                          >
                            {optIdx + 1}
                          </kbd>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Bottom Actions Row: Clear, Review, Prev, Next, Submit */}
            <div className="pt-4 border-t border-surface-border/60 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
              <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                {/* Clear Answer Button */}
                {isAnswered && (
                  <button
                    type="button"
                    onClick={handleClearAnswer}
                    className="min-h-[38px] px-3 py-2 rounded-xl text-xs text-muted-foreground hover:text-rose-500 hover:bg-rose-500/10 border border-surface-border sm:border-transparent hover:border-rose-500/20 transition-colors cursor-pointer"
                  >
                    Clear Response
                  </button>
                )}

                {/* Mark for Review Toggle */}
                {attemptDetail.allow_mark_for_review && (
                  <button
                    type="button"
                    onClick={handleToggleReview}
                    className={`min-h-[38px] inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium border transition-colors cursor-pointer ${
                      currentAnswer.is_flagged_for_review
                        ? 'bg-amber-500/20 text-amber-600 dark:text-amber-300 border-amber-500/40'
                        : 'bg-surface-elevated text-muted-foreground border-surface-border hover:text-foreground'
                    }`}
                  >
                    <Flag className={`w-3.5 h-3.5 ${currentAnswer.is_flagged_for_review ? 'fill-current' : ''}`} />
                    <span>{currentAnswer.is_flagged_for_review ? 'Marked for Review' : 'Mark for Review'}</span>
                    <kbd className="hidden sm:inline-flex px-1 py-0.2 rounded border border-surface-border bg-surface-panel text-[10px] font-mono text-muted-foreground">
                      F
                    </kbd>
                  </button>
                )}
              </div>

              {/* Prev / Next / Submit Controls */}
              <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto justify-between sm:justify-end">
                {attemptDetail.allow_previous_nav && (
                  <button
                    type="button"
                    onClick={handlePrevQuestion}
                    disabled={currentQuestionIndex === 0 && currentSectionIndex === 0}
                    className="min-h-[40px] flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 px-3.5 sm:px-4 py-2 rounded-xl bg-surface-elevated hover:bg-surface-panel disabled:opacity-35 disabled:cursor-not-allowed border border-surface-border text-xs text-foreground font-medium transition-colors cursor-pointer"
                  >
                    <ChevronLeft className="w-4 h-4 shrink-0" />
                    <span>Previous</span>
                    <kbd className="hidden sm:inline-flex px-1 rounded border border-surface-border bg-surface-panel text-[10px] font-mono text-muted-foreground">
                      P
                    </kbd>
                  </button>
                )}

                {!isLastQuestion ? (
                  <button
                    type="button"
                    onClick={handleNextQuestion}
                    className="min-h-[40px] flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 px-4 sm:px-5 py-2 rounded-xl bg-primary-600 hover:bg-primary-500 text-xs font-semibold text-white shadow-md shadow-primary-500/20 transition-all cursor-pointer"
                  >
                    <span>Next Question</span>
                    <kbd className="hidden sm:inline-flex px-1 rounded bg-white/15 border border-white/25 text-[10px] font-mono text-white">
                      N
                    </kbd>
                    <ChevronRight className="w-4 h-4 shrink-0" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleGoToReview}
                    disabled={navigatingToReview || examConcluded}
                    className="min-h-[40px] flex-1 sm:flex-initial inline-flex items-center justify-center gap-2 px-5 sm:px-6 py-2 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 disabled:opacity-60 disabled:cursor-not-allowed text-xs font-bold text-white shadow-lg shadow-emerald-500/30 ring-2 ring-emerald-500/40 transition-all cursor-pointer"
                  >
                    <Send className="w-4 h-4 shrink-0" />
                    <span>{navigatingToReview ? 'Syncing Answers...' : 'Submit Examination'}</span>
                  </button>
                )}

                {/* Direct submit shortcut visible on desktop inline (mobile already has sticky bottom bar) */}
                {!isLastQuestion && (
                  <button
                    type="button"
                    onClick={handleGoToReview}
                    disabled={navigatingToReview || examConcluded}
                    className="hidden sm:inline-flex min-h-[40px] items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600/15 hover:bg-emerald-600/25 disabled:opacity-60 disabled:cursor-not-allowed text-emerald-600 dark:text-emerald-400 border border-emerald-500/30 text-xs font-semibold transition-colors cursor-pointer"
                    title="Review answers & finalize submission"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>{navigatingToReview ? 'Syncing...' : 'Submit'}</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Right Column: Desktop/Laptop Responsive Question Palette */}
        <aside className="lg:col-span-4 hidden lg:block min-w-0">
          <div className="glass-card rounded-2xl border border-surface-border p-4 xl:p-5 space-y-4 sticky top-[4.5rem] max-h-[calc(100dvh-5.5rem)] flex flex-col">
            <div className="flex items-center justify-between border-b border-surface-border/60 pb-3 shrink-0">
              <h2 className="text-xs font-bold uppercase tracking-wider text-foreground flex items-center gap-2">
                <Layers className="w-4 h-4 text-primary-500" />
                <span>Question Palette</span>
              </h2>

              <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-surface-panel text-muted-foreground border border-surface-border">
                {allQuestions.length} Questions
              </span>
            </div>

            {/* 4-Stat Palette Legend */}
            <div className="grid grid-cols-2 gap-2 text-[11px] shrink-0">
              <div className="flex items-center gap-2 p-2 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 dark:text-emerald-300">
                <Check className="w-3.5 h-3.5 shrink-0 stroke-[2.5]" />
                <span>Answered ({answeredCount})</span>
              </div>
              <div className="flex items-center gap-2 p-2 rounded-lg bg-amber-500/10 border border-amber-500/20 text-amber-600 dark:text-amber-300">
                <Flag className="w-3.5 h-3.5 shrink-0 fill-current" />
                <span>Review ({flaggedCount})</span>
              </div>
              <div className="flex items-center gap-2 p-2 rounded-lg bg-surface-elevated border border-surface-border text-foreground">
                <span className="w-2.5 h-2.5 rounded-full border border-muted-foreground shrink-0" />
                <span>Unanswered ({unansweredCount})</span>
              </div>
              <div className="flex items-center gap-2 p-2 rounded-lg bg-surface-panel border border-surface-border text-muted-foreground">
                <span className="w-2 h-2 rounded-full bg-muted-foreground/50 shrink-0" />
                <span>Not Visited ({notVisitedCount})</span>
              </div>
            </div>

            {/* Question Number Tiles (Scrollable on compact laptops) */}
            <div className="pt-1 space-y-3 overflow-y-auto flex-1 min-h-0 pr-1">
              {sections.map((sec, secIdx) => {
                const qList = allQuestions.filter((q) => q.section_id === sec.id);
                return (
                  <div key={sec.id} className="space-y-1.5">
                    <span className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider block truncate">
                      {sec.title}
                    </span>

                    <div className="grid grid-cols-5 gap-2">
                      {qList.map((q, qIdx) => {
                        const ans = localAnswers[q.id];
                        const isAns = ans && (ans.selected_option_ids.length > 0 || ans.text_response.trim().length > 0);
                        const isFlag = ans && ans.is_flagged_for_review;
                        const isVis = visitedQuestionIds.has(q.id);
                        const isCurr = q.id === currentQuestion.id;

                        return (
                          <button
                            key={q.id}
                            type="button"
                            onClick={() => navigateToQuestion(secIdx, qIdx)}
                            className={`h-9 rounded-xl font-bold text-xs flex items-center justify-center relative transition-all border cursor-pointer ${
                              isCurr
                                ? 'ring-2 ring-primary-500 ring-offset-1 ring-offset-surface-base'
                                : ''
                            } ${
                              isAns
                                ? 'bg-emerald-600 text-white border-emerald-500'
                                : isFlag
                                ? 'bg-amber-500 text-slate-950 border-amber-400'
                                : isVis
                                ? 'bg-surface-elevated text-foreground border-surface-border'
                                : 'bg-surface-panel/70 text-muted-foreground border-surface-border/70'
                            }`}
                            title={`Question ${q.question_order}`}
                          >
                            <span>{q.question_order}</span>
                            {isFlag && (
                              <span className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-amber-400 ring-2 ring-surface-base" />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Finish & Review Action Link */}
            <div className="pt-3 border-t border-surface-border/60 shrink-0 space-y-2.5">
              <div className="text-[10px] text-muted-foreground flex flex-wrap items-center justify-center gap-x-2 gap-y-1 font-mono">
                <span><kbd className="px-1 rounded border border-surface-border bg-surface-panel">1-4</kbd> Select</span>
                <span>&bull;</span>
                <span><kbd className="px-1 rounded border border-surface-border bg-surface-panel">N</kbd>/<kbd className="px-1 rounded border border-surface-border bg-surface-panel">P</kbd> Nav</span>
                <span>&bull;</span>
                <span><kbd className="px-1 rounded border border-surface-border bg-surface-panel">F</kbd> Flag</span>
              </div>
              <button
                type="button"
                onClick={handleGoToReview}
                className="w-full min-h-[42px] flex items-center justify-center gap-2 py-2.5 rounded-xl bg-gradient-to-r from-brand-600 to-cyber-purple hover:opacity-95 text-white text-xs font-bold shadow-lg shadow-purple-500/20 transition-all text-center cursor-pointer"
              >
                <Send className="w-3.5 h-3.5 shrink-0" />
                <span>Review &amp; Finalize Submission</span>
              </button>
            </div>
          </div>
        </aside>
      </main>

      {/* Mobile Sticky Bottom Submission & Navigation Bar */}
      <div className="lg:hidden fixed bottom-0 left-0 right-0 z-30 px-3 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] glass-nav border-t border-surface-border flex items-center justify-between gap-2 shadow-2xl">
        <button
          type="button"
          onClick={() => setIsMobilePaletteOpen(true)}
          className="min-h-[40px] px-2.5 py-2 rounded-xl bg-surface-elevated border border-surface-border text-xs text-foreground font-semibold flex items-center gap-1.5 shrink-0 cursor-pointer"
        >
          <Layers className="w-3.5 h-3.5 text-primary-500 shrink-0" />
          <span>{answeredCount}/{allQuestions.length}</span>
        </button>

        <div className="flex items-center gap-1.5 min-w-0">
          {attemptDetail.allow_previous_nav && (
            <button
              type="button"
              onClick={handlePrevQuestion}
              disabled={currentQuestionIndex === 0 && currentSectionIndex === 0}
              className="min-h-[40px] min-w-[40px] p-2 rounded-xl bg-surface-elevated disabled:opacity-35 border border-surface-border text-xs text-foreground flex items-center justify-center cursor-pointer"
              title="Previous Question"
              aria-label="Previous Question"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
          )}

          {!isLastQuestion && (
            <button
              type="button"
              onClick={handleNextQuestion}
              className="min-h-[40px] px-3 py-2 rounded-xl bg-primary-600 hover:bg-primary-500 text-xs font-semibold text-white shadow-md flex items-center gap-1 cursor-pointer"
            >
              <span>Next</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          )}

          <button
            type="button"
            onClick={handleGoToReview}
            disabled={navigatingToReview || examConcluded}
            className={`min-h-[40px] px-3.5 py-2 rounded-xl text-xs font-bold text-white shadow-lg flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed shrink-0 ${
              isLastQuestion
                ? 'bg-gradient-to-r from-emerald-600 to-teal-600 shadow-emerald-500/30 ring-2 ring-emerald-400/40'
                : 'bg-emerald-600 hover:bg-emerald-500'
            }`}
          >
            <Send className="w-3.5 h-3.5" />
            <span>{navigatingToReview ? 'Syncing...' : isLastQuestion ? 'Submit Exam' : 'Submit'}</span>
          </button>
        </div>
      </div>

      {/* 3. Mobile Question Palette Drawer Modal */}
      {isMobilePaletteOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-md lg:hidden flex justify-end"
          onClick={() => setIsMobilePaletteOpen(false)}
        >
          <div
            className="w-[min(22rem,90vw)] bg-surface-base text-foreground h-[100dvh] p-4 sm:p-5 flex flex-col justify-between border-l border-surface-border shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-4 overflow-y-auto flex-1 min-h-0 pr-1">
              <div className="flex items-center justify-between border-b border-surface-border pb-3">
                <div className="flex items-center gap-2">
                  <Layers className="w-4 h-4 text-primary-500" />
                  <span className="text-xs font-bold text-foreground uppercase tracking-wider">Question Palette</span>
                </div>
                <button
                  type="button"
                  onClick={() => setIsMobilePaletteOpen(false)}
                  className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-surface-elevated cursor-pointer"
                  aria-label="Close palette"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Compact 2x2 Legend */}
              <div className="grid grid-cols-2 gap-2 text-[11px]">
                <div className="flex items-center gap-1.5 p-2 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 dark:text-emerald-300">
                  <Check className="w-3 h-3 shrink-0" />
                  <span>Answered ({answeredCount})</span>
                </div>
                <div className="flex items-center gap-1.5 p-2 rounded-lg bg-amber-500/10 border border-amber-500/20 text-amber-600 dark:text-amber-300">
                  <Flag className="w-3 h-3 shrink-0 fill-current" />
                  <span>Review ({flaggedCount})</span>
                </div>
                <div className="flex items-center gap-1.5 p-2 rounded-lg bg-surface-elevated border border-surface-border text-foreground">
                  <span className="w-2 h-2 rounded-full border border-muted-foreground shrink-0" />
                  <span>Skipped ({unansweredCount})</span>
                </div>
                <div className="flex items-center gap-1.5 p-2 rounded-lg bg-surface-panel border border-surface-border text-muted-foreground">
                  <span className="w-2 h-2 rounded-full bg-muted-foreground/50 shrink-0" />
                  <span>Unvisited ({notVisitedCount})</span>
                </div>
              </div>

              {/* Mobile Palette Tiles */}
              <div className="grid grid-cols-5 gap-2 pb-2">
                {allQuestions.map((q) => {
                  const secIdx = sections.findIndex((s) => s.id === q.section_id);
                  const qIdx = (sections[secIdx] ? allQuestions.filter((item) => item.section_id === sections[secIdx].id) : allQuestions).findIndex((item) => item.id === q.id);
                  const ans = localAnswers[q.id];
                  const isAns = ans && (ans.selected_option_ids.length > 0 || ans.text_response.trim().length > 0);
                  const isFlag = ans && ans.is_flagged_for_review;
                  const isVis = visitedQuestionIds.has(q.id);
                  const isCurr = q.id === currentQuestion.id;

                  return (
                    <button
                      key={q.id}
                      type="button"
                      onClick={() => navigateToQuestion(secIdx >= 0 ? secIdx : 0, qIdx >= 0 ? qIdx : 0)}
                      className={`h-10 rounded-xl font-bold text-xs flex items-center justify-center relative border cursor-pointer ${
                        isCurr ? 'ring-2 ring-primary-500 ring-offset-1 ring-offset-surface-base' : ''
                      } ${
                        isAns
                          ? 'bg-emerald-600 text-white border-emerald-500'
                          : isFlag
                          ? 'bg-amber-500 text-slate-950 border-amber-400'
                          : isVis
                          ? 'bg-surface-elevated text-foreground border-surface-border'
                          : 'bg-surface-panel text-muted-foreground border-surface-border/70'
                      }`}
                    >
                      <span>{q.question_order}</span>
                      {isFlag && (
                        <span className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-amber-400 ring-2 ring-surface-base" />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="pt-4 border-t border-surface-border space-y-2.5 shrink-0">
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>Total Answered:</span>
                <span className="font-bold text-emerald-600 dark:text-emerald-400">{answeredCount} of {allQuestions.length}</span>
              </div>
              <button
                type="button"
                onClick={handleGoToReview}
                disabled={navigatingToReview || examConcluded}
                className="w-full min-h-[44px] flex items-center justify-center gap-2 py-3 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 disabled:opacity-60 disabled:cursor-not-allowed text-white text-xs font-bold shadow-lg shadow-emerald-500/25 transition-all text-center cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                <span>{navigatingToReview ? 'Syncing Answers...' : 'Review & Submit Examination'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Phase 23: Dynamic Student Watermark & Content Traceability */}
      {attemptDetail?.watermark_text && (
        <DynamicWatermark
          watermarkText={attemptDetail.watermark_text}
          watermarkCode={attemptDetail.security_policy?.watermark_code}
          opacity={attemptDetail.security_policy?.watermark_opacity ?? 0.06}
          fontSize={attemptDetail.security_policy?.watermark_font_size ?? 12}
          rotationDeg={attemptDetail.security_policy?.watermark_rotation_deg ?? -25}
          spacingPx={attemptDetail.security_policy?.watermark_spacing_px ?? 140}
          updateIntervalSec={attemptDetail.security_policy?.watermark_update_interval_sec ?? 30}
          showTimestamp={true}
        />
      )}

      {/* Phase 23: Browser Capture Signal Monitor & Deterrence */}
      {attemptDetail?.attempt_id && sessionToken && (
        <>
          <CaptureSignalMonitor
            attemptId={attemptDetail.attempt_id}
            sessionToken={sessionToken}
            watermarkCode={attemptDetail.security_policy?.watermark_code}
            enabled={attemptDetail.security_policy?.track_screenshot_signals ?? true}
          />
          <CaptureCapabilityCheck
            attemptId={attemptDetail.attempt_id}
            sessionToken={sessionToken}
          />
        </>
      )}

      {/* Phase 26 & Phase 32: Advanced AI-Assisted Live Proctoring & Stream Recording */}
      {attemptDetail?.attempt_id && attemptDetail.proctoring_policy && !examConcluded && (
        <LiveProctoringMonitor
          attemptId={attemptDetail.attempt_id}
          quizId={attemptDetail.quiz_id}
          policy={attemptDetail.proctoring_policy as any}
          isAccommodated={Boolean(attemptDetail.proctoring_policy?.is_accommodated_exempt)}
          studentToken={sessionToken || token}
        />
      )}

      {/* Phase 14: Non-Accusatory Security Reminder Modal */}
      {securityWarning && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="max-w-md w-full glass-card rounded-2xl border border-amber-500/40 bg-surface-elevated p-5 sm:p-6 space-y-4 shadow-2xl">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-center text-amber-500 shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-foreground">Examination Focus Notice</h3>
                <p className="text-[11px] text-muted-foreground">Integrity and Focus Safeguard</p>
              </div>
            </div>
            <p className="text-xs text-foreground/90 leading-relaxed">
              {securityWarning}
            </p>
            <p className="text-[11px] text-muted-foreground">
              Please keep this examination tab focused in full view. Remaining focused avoids interruptions during submission.
            </p>
            <button
              type="button"
              onClick={() => setSecurityWarning(null)}
              className="w-full min-h-[42px] py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs transition cursor-pointer"
            >
              I Understand &amp; Continue
            </button>
          </div>
        </div>
      )}

      {/* Phase 22: Print Masking Styles */}
      <style jsx global>{`
        @media print {
          body, html, main, header, aside, div {
            display: none !important;
            visibility: hidden !important;
          }
        }
      `}</style>

      {/* Phase 27: Interruption & Session Recovery Interface */}
      <InterruptionRecoveryModal
        isOpen={interruptionModalOpen}
        type={interruptionType}
        queuedAnswersCount={queuedAnswersCount}
        serverRemainingSeconds={remainingSeconds}
        onSyncAndResume={handleSyncAndResumeFromInterruption}
        onRequestAssistance={() => {
          if (attemptDetail && sessionToken) {
            interruptionService.recordInterruptionEvent(sessionToken, {
              attempt_id: attemptDetail.attempt_id,
              quiz_id: attemptDetail.quiz_id || attemptDetail.attempt_id,
              event_type: 'ASSISTANCE_REQUESTED',
              severity_level: 1,
            }).catch(() => {});
          }
        }}
        customMessage={interruptionMessage}
      />

      <NetworkStatusToast
        mode={networkToast}
        queuedCount={queuedAnswersCount}
        onRetrySync={() => {
          if (attemptDetail && sessionToken) {
            setNetworkToast('syncing');
            flushOfflineQueues(attemptDetail.attempt_id, sessionToken).then(() => {
              setSyncStatus('saved');
              showTimedSyncedToast();
            });
          }
        }}
        onDismiss={() => setNetworkToast('hidden')}
      />
    </div>
    </FullscreenGate>
  );
}
