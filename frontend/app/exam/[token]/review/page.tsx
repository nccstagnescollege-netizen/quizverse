'use client';

import React, { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import {
  FileText,
  Clock,
  Layers,
  HelpCircle,
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Send,
  Flag,
  Check,
  X,
  AlertCircle,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import {
  studentExamService,
  StudentReviewSummary,
} from '@/services/studentExamService';
import { ThemeToggle } from '@/components/ui/ThemeToggle';
import { FullscreenGate } from '@/components/exam/FullscreenGate';
import { stopPersistentExamMedia } from '@/components/exam/PersistentExamProctoringHost';

export default function ExamReviewPage() {
  const params = useParams();
  const router = useRouter();
  const token = (params?.token as string) || '';

  const [loading, setLoading] = useState(true);
  const [summary, setSummary] = useState<StudentReviewSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [syncingPending, setSyncingPending] = useState(false);
  const submitLockRef = useRef(false);

  const syncCachedPendingAnswers = async (attemptId: string, sessionToken: string) => {
    if (typeof window === 'undefined') return;
    const raw = localStorage.getItem(`qv_pending_answers_${attemptId}`);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    const entries = Object.entries(parsed || {});
    if (entries.length === 0) {
      localStorage.removeItem(`qv_pending_answers_${attemptId}`);
      return;
    }

    const operations = entries.map(([qid, ansData]: [string, any]) => ({
      quiz_question_id: qid,
      selected_option_ids: ansData?.selected_option_ids || [],
      text_response: ansData?.text_response || '',
      is_flagged_for_review: Boolean(ansData?.is_flagged_for_review),
      time_spent_seconds: ansData?.time_spent_seconds || 5,
      idempotency_key: ansData?.idempotency_key || `ans_${attemptId}_${qid}_${Date.now()}`,
    }));

    await studentExamService.batchSaveAnswers(attemptId, sessionToken, operations);
    localStorage.removeItem(`qv_pending_answers_${attemptId}`);
  };

  // 0. Guard against accessing concluded examinations (scoped by attempt/candidate)
  useEffect(() => {
    if (typeof window !== 'undefined' && token) {
      studentExamService.clearLegacyConcluded(token);
      const sess = studentExamService.getSession(token);
      const keyId = sess.attemptId || sess.registrationCode;
      if (keyId && studentExamService.isConcluded(token, keyId)) {
        stopPersistentExamMedia(token);
        router.replace(`/exam/${token}/result`);
      }
    }
  }, [token, router]);

  useEffect(() => {
    async function loadSummary() {
      if (!token) return;
      try {
        setLoading(true);
        setError(null);
        const session = studentExamService.getSession(token);
        if (!session.sessionToken || !session.attemptId) {
          router.replace(`/exam/${token}`);
          return;
        }

        try {
          await syncCachedPendingAnswers(session.attemptId, session.sessionToken);
        } catch {
          // Will retry during final submit if pending answers remain
        }

        const data = await studentExamService.getAttemptReviewSummary(session.attemptId, session.sessionToken);
        setSummary(data);
      } catch (err: any) {
        const msg = (err.message || '').toLowerCase();
        if (msg.includes('submitted') || msg.includes('concluded') || msg.includes('finalized') || msg.includes('403')) {
          const sess = studentExamService.getSession(token);
          stopPersistentExamMedia(token);
          studentExamService.markConcluded(token, sess.attemptId || sess.registrationCode);
          router.replace(`/exam/${token}/result`);
          return;
        }
        setError(err.message || 'Failed to generate review summary.');
      } finally {
        setLoading(false);
      }
    }
    loadSummary();
  }, [token, router]);

  const handleFinalSubmit = async () => {
    if (!token || submitLockRef.current || submitting) return;
    submitLockRef.current = true;
    try {
      setSubmitting(true);
      setError(null);
      const session = studentExamService.getSession(token);
      if (!session.sessionToken || !session.attemptId) {
        throw new Error('Active session missing');
      }

      setSyncingPending(true);
      await syncCachedPendingAnswers(session.attemptId, session.sessionToken);
      setSyncingPending(false);

      await studentExamService.submitAttempt(session.attemptId, session.sessionToken);
      stopPersistentExamMedia(token);
      studentExamService.markConcluded(token, session.attemptId || session.registrationCode);
      router.replace(`/exam/${token}/result`);
    } catch (err: any) {
      submitLockRef.current = false;
      setSyncingPending(false);
      setError(err.message || 'Submission failed. Please verify your connection.');
      setSubmitting(false);
      setShowConfirmModal(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-surface-base text-foreground flex flex-col items-center justify-center p-4 text-center">
        <div className="w-12 h-12 rounded-2xl border-2 border-primary-500/20 border-t-primary-500 animate-spin mb-4" />
        <h2 className="text-sm font-semibold text-foreground">Compiling Answer Review Summary...</h2>
      </div>
    );
  }

  if (error && !summary) {
    return (
      <div className="min-h-screen bg-surface-base text-foreground flex flex-col items-center justify-center p-4">
        <div className="max-w-md w-full glass-card rounded-2xl border border-rose-500/30 p-6 text-center space-y-4 shadow-xl">
          <AlertTriangle className="w-12 h-12 text-rose-500 mx-auto" />
          <h1 className="text-base font-bold text-foreground">Review Summary Unavailable</h1>
          <p className="text-xs text-muted-foreground">{error}</p>
          <Link
            href={`/exam/${token}/attempt`}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-surface-elevated border border-surface-border text-xs font-medium text-foreground hover:text-primary-500 transition-colors"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> Return to Active Exam
          </Link>
        </div>
      </div>
    );
  }

  if (!summary) return null;

  return (
    <FullscreenGate mode="in_exam">
      <div className="min-h-screen bg-surface-base text-foreground py-5 sm:py-10 px-3.5 sm:px-6 pb-24 sm:pb-12 overflow-x-hidden">
      <div className="max-w-4xl mx-auto space-y-5 sm:space-y-6">
        {/* Top Header */}
        <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-surface-border pb-4">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[10px] uppercase font-mono tracking-wider text-primary-500 font-semibold">
                Pre-Submission Verification
              </span>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-[10px] font-semibold text-emerald-500">
                <ShieldCheck className="w-3 h-3" />
                <span>Camera, Mic &amp; Screen Monitoring Active Until Submit</span>
              </span>
            </div>
            <h1 className="text-lg sm:text-2xl font-bold text-foreground">
              Examination Answer Summary
            </h1>
          </div>

          <div className="flex items-center justify-between sm:justify-end gap-2 sm:gap-3 shrink-0">
            <Link
              href={`/exam/${token}/attempt`}
              className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-surface-elevated hover:bg-surface-panel border border-surface-border text-xs font-medium text-foreground transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Return to Questions</span>
              <span className="sm:hidden">Edit Answers</span>
            </Link>

            <button
              type="button"
              onClick={() => setShowConfirmModal(true)}
              disabled={submitting || showConfirmModal}
              className="hidden sm:inline-flex min-h-[38px] items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 disabled:opacity-60 disabled:cursor-not-allowed text-white text-xs font-bold shadow-md shadow-emerald-500/25 active:scale-95 transition-all cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{submitting ? 'Submitting...' : 'Submit'}</span>
            </button>

            <ThemeToggle size="sm" showDropdown />
          </div>
        </header>

        {error && (
          <div className="p-3.5 sm:p-4 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-600 dark:text-rose-300 text-xs flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span className="break-words">{error}</span>
          </div>
        )}

        {/* 4-Stat Primary Metric Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 sm:gap-3">
          <div className="glass-card rounded-2xl border border-surface-border p-3.5 sm:p-4 text-center space-y-1">
            <CheckCircle2 className="w-4 h-4 text-emerald-500 mx-auto" />
            <span className="text-[10px] text-muted-foreground font-semibold uppercase block">Answered</span>
            <span className="text-xl font-bold text-emerald-600 dark:text-emerald-400">{summary.answered_count}</span>
          </div>

          <div className="glass-card rounded-2xl border border-surface-border p-3.5 sm:p-4 text-center space-y-1">
            <Flag className="w-4 h-4 text-amber-500 mx-auto fill-current" />
            <span className="text-[10px] text-muted-foreground font-semibold uppercase block">Review Flags</span>
            <span className="text-xl font-bold text-amber-600 dark:text-amber-400">{summary.marked_for_review_count}</span>
          </div>

          <div className="glass-card rounded-2xl border border-surface-border p-3.5 sm:p-4 text-center space-y-1">
            <HelpCircle className="w-4 h-4 text-rose-500 mx-auto" />
            <span className="text-[10px] text-muted-foreground font-semibold uppercase block">Unanswered</span>
            <span className="text-xl font-bold text-foreground">{summary.unanswered_count}</span>
          </div>

          <div className="glass-card rounded-2xl border border-surface-border p-3.5 sm:p-4 text-center space-y-1">
            <Layers className="w-4 h-4 text-primary-500 mx-auto" />
            <span className="text-[10px] text-muted-foreground font-semibold uppercase block">Total Items</span>
            <span className="text-xl font-bold text-foreground">{summary.total_questions}</span>
          </div>
        </div>

        {/* Mandatory Unanswered Alert */}
        {summary.mandatory_unanswered && summary.mandatory_unanswered.length > 0 && (
          <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-amber-700 dark:text-amber-200 text-xs space-y-2">
            <div className="flex items-center gap-2 font-bold text-amber-600 dark:text-amber-300">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>You have unanswered compulsory questions!</span>
            </div>
            <p className="text-[11px] leading-relaxed opacity-90">
              Unanswered compulsory questions will receive zero marks or negative deductions. You may click to return and answer them:
            </p>
            <div className="flex items-center gap-2 flex-wrap pt-1">
              {summary.mandatory_unanswered.map((u, i) => (
                <Link
                  key={i}
                  href={`/exam/${token}/attempt`}
                  className="px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-700 dark:text-amber-300 text-xs font-mono font-bold"
                >
                  Q{u.order} ({u.section_title})
                </Link>
              ))}
            </div>
          </div>
        )}

        {/* Section Breakdown Cards */}
        <div className="glass-card rounded-2xl border border-surface-border p-4 sm:p-5 space-y-4">
          <h2 className="text-xs font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-2">
            <Layers className="w-4 h-4 text-primary-500 shrink-0" />
            <span>Section-by-Section Completion</span>
          </h2>

          <div className="space-y-3">
            {summary.sections?.map((sec) => (
              <div
                key={sec.section_id}
                className="p-3.5 sm:p-4 rounded-xl bg-surface-elevated/80 border border-surface-border flex flex-col md:flex-row md:items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <h3 className="text-xs sm:text-sm font-bold text-foreground break-words">{sec.title}</h3>
                  <p className="text-[11px] text-muted-foreground mt-0.5">
                    {sec.selection_rule === 'all_compulsory' && 'All questions compulsory'}
                    {sec.selection_rule === 'answer_n_of_m' && `Answer required: ${sec.required_question_count} of ${sec.total}`}
                    {sec.selection_rule === 'all_optional' && 'All optional'}
                  </p>
                </div>

                <div className="flex flex-wrap items-center justify-between sm:justify-end gap-3 sm:gap-4 text-xs font-mono pt-2 md:pt-0 border-t md:border-t-0 border-surface-border/60">
                  <div className="text-center min-w-[44px]">
                    <span className="text-[10px] text-muted-foreground block">Total</span>
                    <span className="font-bold text-foreground">{sec.total}</span>
                  </div>
                  <div className="text-center min-w-[54px]">
                    <span className="text-[10px] text-emerald-600 dark:text-emerald-400 block">Answered</span>
                    <span className="font-bold text-emerald-600 dark:text-emerald-400">{sec.answered}</span>
                  </div>
                  <div className="text-center min-w-[54px]">
                    <span className="text-[10px] text-muted-foreground block">Skipped</span>
                    <span className="font-bold text-foreground">{sec.unanswered}</span>
                  </div>
                  <div className="text-center min-w-[44px]">
                    <span className="text-[10px] text-amber-600 dark:text-amber-400 block">Review</span>
                    <span className="font-bold text-amber-600 dark:text-amber-400">{sec.marked}</span>
                  </div>

                  <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider border shrink-0 ${
                    sec.is_satisfied
                      ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30'
                      : 'bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30'
                  }`}>
                    {sec.is_satisfied ? 'Satisfied' : 'Incomplete'}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Final Submission Confirmation Trigger (Desktop & Inline) */}
        <div className="glass-card rounded-2xl border border-surface-border p-4 sm:p-6 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-4">
          <div>
            <h3 className="text-xs sm:text-sm font-bold text-foreground">Ready to Finalize Examination?</h3>
            <p className="text-[11px] text-muted-foreground mt-0.5">
              Once submitted, you will not be able to return or change any responses.
            </p>
          </div>

          <button
            type="button"
            onClick={() => setShowConfirmModal(true)}
            disabled={submitting || showConfirmModal}
            className="w-full sm:w-auto min-h-[44px] px-7 py-3 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 disabled:opacity-60 disabled:cursor-not-allowed text-white text-xs sm:text-sm font-bold shadow-lg shadow-emerald-500/20 transition-all flex items-center justify-center gap-2 shrink-0 cursor-pointer"
          >
            <Send className="w-4 h-4 shrink-0" />
            <span>{submitting ? 'Submitting...' : 'Submit Examination Now'}</span>
          </button>
        </div>
      </div>

      {/* Confirmation Modal */}
      {showConfirmModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-md flex items-center justify-center p-4">
          <div className="max-w-md w-full glass-card rounded-3xl border border-primary-500/30 bg-surface-elevated p-5 sm:p-7 space-y-5 text-center shadow-2xl">
            <div className="w-14 h-14 rounded-2xl bg-amber-500/15 border border-amber-500/30 text-amber-500 flex items-center justify-center mx-auto">
              <ShieldAlert className="w-7 h-7" />
            </div>

            <div className="space-y-1.5">
              <h2 className="text-lg font-bold text-foreground">Confirm Final Submission</h2>
              <p className="text-xs text-muted-foreground leading-relaxed">
                You are about to submit your examination. You have answered{' '}
                <strong className="text-emerald-600 dark:text-emerald-400">{summary.answered_count}</strong> out of{' '}
                <strong className="text-foreground">{summary.total_questions}</strong> questions.
              </p>
            </div>

            {summary.unanswered_count > 0 && (
              <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-600 dark:text-rose-300 text-xs">
                Warning: {summary.unanswered_count} questions will be submitted unanswered.
              </div>
            )}

            <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center gap-2.5 sm:gap-3 pt-2">
              <button
                type="button"
                onClick={() => setShowConfirmModal(false)}
                disabled={submitting}
                className="w-full sm:w-1/2 min-h-[42px] py-2.5 rounded-xl bg-surface-panel hover:bg-surface-border border border-surface-border text-xs text-foreground font-medium transition-colors cursor-pointer"
              >
                Continue Reviewing
              </button>

              <button
                type="button"
                onClick={handleFinalSubmit}
                disabled={submitting}
                className="w-full sm:w-1/2 min-h-[42px] py-2.5 rounded-xl bg-primary-600 hover:bg-primary-500 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-semibold shadow-lg shadow-primary-500/20 transition-all flex items-center justify-center gap-1.5 cursor-pointer"
              >
                {syncingPending ? 'Syncing Answers...' : submitting ? 'Submitting...' : 'Yes, Submit Exam'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Mobile Sticky Bottom Submit Bar */}
      <div className="sm:hidden fixed bottom-0 left-0 right-0 z-40 px-3.5 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] glass-nav border-t border-surface-border shadow-2xl flex items-center justify-between gap-2.5">
        <Link
          href={`/exam/${token}/attempt`}
          className="min-h-[42px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-surface-elevated border border-surface-border text-xs font-medium text-foreground shrink-0"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Edit</span>
        </Link>

        <button
          type="button"
          onClick={() => setShowConfirmModal(true)}
          disabled={submitting || showConfirmModal}
          className="flex-1 min-h-[42px] inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 disabled:opacity-60 disabled:cursor-not-allowed text-white text-xs font-bold shadow-lg shadow-emerald-500/25 active:scale-95 transition-all cursor-pointer"
        >
          <Send className="w-3.5 h-3.5" />
          <span>{submitting ? 'Submitting...' : 'Submit Examination Now'}</span>
        </button>
      </div>
    </div>
    </FullscreenGate>
  );
}
