'use client';

import React, { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import {
  GenerationSession,
  GeneratedQuestionItem,
  GeneratorSectionConfig,
  quizGeneratorService,
} from '@/services/quizGeneratorService';
import { QuestionReplacementModal } from './QuestionReplacementModal';
import {
  Lock,
  Unlock,
  RefreshCw,
  ArrowUp,
  ArrowDown,
  FileCheck2,
  Layers,
  AlertCircle,
  CheckCircle2,
  Plus,
  Trash2,
  Tag,
  Save,
} from 'lucide-react';

const QUIZ_CATEGORY_OPTIONS = [
  { value: 'examination', label: 'Formal Examination' },
  { value: 'midterm', label: 'Midterm Assessment' },
  { value: 'quiz', label: 'Weekly Quiz / Test' },
  { value: 'practice', label: 'Practice Assessment' },
  { value: 'placement', label: 'Placement Assessment' },
];

function createSectionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `sec_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

interface GeneratedPaperEditorProps {
  session: GenerationSession;
  onSessionUpdated: (updated: GenerationSession) => void;
  basePath: string; // e.g. "/super-admin" or "/admin"
}

export function GeneratedPaperEditor({
  session,
  onSessionUpdated,
  basePath,
}: GeneratedPaperEditorProps) {
  const router = useRouter();
  const [replacingQuestion, setReplacingQuestion] = useState<GeneratedQuestionItem | null>(null);
  const [regenerating, setRegenerating] = useState<boolean>(false);
  const [savingDraft, setSavingDraft] = useState<boolean>(false);
  const [savingDetails, setSavingDetails] = useState<boolean>(false);
  const [notification, setNotification] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const [quizTitle, setQuizTitle] = useState<string>(
    session.exam_settings?.title || session.session_title || 'Generated Examination Paper'
  );
  const [quizCategory, setQuizCategory] = useState<string>(
    session.exam_settings?.category || 'examination'
  );
  const [sections, setSections] = useState<GeneratorSectionConfig[]>(
    (session.exam_settings?.sections as GeneratorSectionConfig[]) || []
  );
  const [newSectionTitle, setNewSectionTitle] = useState<string>('');
  const [activeSectionFilter, setActiveSectionFilter] = useState<string>('all');

  useEffect(() => {
    setQuizTitle(session.exam_settings?.title || session.session_title || 'Generated Examination Paper');
    setQuizCategory(session.exam_settings?.category || 'examination');
    setSections((session.exam_settings?.sections as GeneratorSectionConfig[]) || []);
  }, [session.id, session.session_title, session.exam_settings]);

  const questions = session.questions || [];
  const lockedCount = questions.filter((q) => q.is_locked).length;

  const persistSessionDetails = async (
    nextSections: GeneratorSectionConfig[] = sections,
    questionSectionMap?: Record<string, string | null>,
    successMessage?: string
  ) => {
    if (quizTitle.trim().length < 3) {
      setNotification({ type: 'error', message: 'Quiz title must be at least 3 characters.' });
      return null;
    }
    setSavingDetails(true);
    try {
      const updated = await quizGeneratorService.updateSessionDetails(session.id, {
        title: quizTitle.trim(),
        category: quizCategory,
        sections: nextSections.map((s, idx) => ({ ...s, section_order: idx })),
        question_section_map: questionSectionMap,
      });
      onSessionUpdated(updated);
      if (successMessage) {
        setNotification({ type: 'success', message: successMessage });
      }
      return updated;
    } catch (err: any) {
      setNotification({ type: 'error', message: err.message || 'Failed to update quiz metadata/sections.' });
      return null;
    } finally {
      setSavingDetails(false);
    }
  };

  const handleAddSection = async () => {
    const trimmed = newSectionTitle.trim() || `Section ${String.fromCharCode(65 + (sections.length % 26))}`;
    const created: GeneratorSectionConfig = {
      id: createSectionId(),
      title: trimmed,
      description: '',
      section_order: sections.length,
      selection_rule: 'all_compulsory',
    };
    const nextSections = [...sections, created];
    setSections(nextSections);
    setNewSectionTitle('');
    await persistSessionDetails(nextSections, undefined, `Added section "${trimmed}".`);
  };

  const handleRenameSection = (id: string, title: string) => {
    setSections((prev) => prev.map((s) => (s.id === id ? { ...s, title } : s)));
  };

  const handleRemoveSection = async (id: string) => {
    const nextSections = sections
      .filter((s) => s.id !== id)
      .map((s, idx) => ({ ...s, section_order: idx }));
    setSections(nextSections);
    if (activeSectionFilter === id) {
      setActiveSectionFilter('all');
    }
    await persistSessionDetails(nextSections, undefined, 'Section removed; its questions are now unassigned.');
  };

  const handleAssignQuestionSection = async (q: GeneratedQuestionItem, sectionId: string) => {
    try {
      const updated = await quizGeneratorService.updateQuestionSettings(session.id, q.question_id, {
        section_id: sectionId || null,
        clear_section: !sectionId,
      });
      onSessionUpdated(updated);
    } catch (err: any) {
      setNotification({ type: 'error', message: err.message || 'Failed to allocate question to section.' });
    }
  };

  const handleAutoDistributeSections = async () => {
    if (sections.length === 0 || questions.length === 0) return;
    const allocationMap: Record<string, string | null> = {};
    questions.forEach((q, idx) => {
      const secIdx = Math.min(Math.floor((idx * sections.length) / questions.length), sections.length - 1);
      allocationMap[q.question_id] = sections[secIdx].id;
    });
    await persistSessionDetails(sections, allocationMap, 'Distributed all questions evenly across sections.');
  };

  const visibleQuestions =
    activeSectionFilter === 'all'
      ? questions
      : activeSectionFilter === 'unassigned'
      ? questions.filter((q) => !q.section_id)
      : questions.filter((q) => q.section_id === activeSectionFilter);

  // Toggle Lock
  const handleToggleLock = async (q: GeneratedQuestionItem) => {
    try {
      const updated = await quizGeneratorService.updateQuestionSettings(session.id, q.question_id, {
        is_locked: !q.is_locked,
      });
      onSessionUpdated(updated);
    } catch (err: any) {
      setNotification({ type: 'error', message: err.message || 'Failed to update lock status.' });
    }
  };

  // Move Question Up/Down
  const handleMoveQuestion = async (index: number, direction: 'up' | 'down') => {
    if (direction === 'up' && index === 0) return;
    if (direction === 'down' && index === questions.length - 1) return;

    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    const newQuestions = [...questions];
    const temp = newQuestions[index];
    newQuestions[index] = newQuestions[targetIndex];
    newQuestions[targetIndex] = temp;

    const orderedIds = newQuestions.map((q) => q.question_id);
    try {
      const updated = await quizGeneratorService.reorderQuestions(session.id, orderedIds);
      onSessionUpdated(updated);
    } catch (err: any) {
      setNotification({ type: 'error', message: err.message || 'Failed to reorder questions.' });
    }
  };

  // Inline Marks Change
  const handleMarksChange = async (q: GeneratedQuestionItem, newMarks: number) => {
    try {
      const updated = await quizGeneratorService.updateQuestionSettings(session.id, q.question_id, {
        marks: newMarks,
      });
      onSessionUpdated(updated);
    } catch (err: any) {
      setNotification({ type: 'error', message: err.message || 'Failed to update marks.' });
    }
  };

  // Regenerate Unlocked Questions
  const handleRegenerate = async () => {
    setRegenerating(true);
    setNotification(null);
    try {
      const updated = await quizGeneratorService.regeneratePaper(session.id, true);
      onSessionUpdated(updated);
      setNotification({
        type: 'success',
        message: `Regenerated ${questions.length - lockedCount} unlocked questions while preserving ${lockedCount} locked questions.`,
      });
    } catch (err: any) {
      setNotification({ type: 'error', message: err.message || 'Failed to regenerate questions.' });
    } finally {
      setRegenerating(false);
    }
  };

  // Save as Draft
  const handleSaveDraft = async () => {
    if (quizTitle.trim().length < 3) {
      setNotification({ type: 'error', message: 'Quiz title must be at least 3 characters before saving draft.' });
      return;
    }
    setSavingDraft(true);
    setNotification(null);
    try {
      const res = await quizGeneratorService.saveAsDraft(session.id, {
        exam_title: quizTitle.trim(),
        category: quizCategory,
        sections: sections.map((s, idx) => ({ ...s, section_order: idx })),
      });
      setNotification({
        type: 'success',
        message: `Paper draft successfully saved! Redirecting to Quiz console...`,
      });
      setTimeout(() => {
        router.push(res.redirect_url);
      }, 1200);
    } catch (err: any) {
      setNotification({ type: 'error', message: err.message || 'Failed to save paper as draft.' });
      setSavingDraft(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Toast Notification */}
      {notification && (
        <div
          className={`p-3.5 rounded-xl border flex items-center justify-between text-xs animate-fade-in ${
            notification.type === 'success'
              ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-300'
              : 'bg-rose-950/40 border-rose-500/40 text-rose-300'
          }`}
        >
          <div className="flex items-center gap-2">
            {notification.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
            )}
            <span>{notification.message}</span>
          </div>
          <button
            onClick={() => setNotification(null)}
            className="text-xs hover:opacity-80 ml-2"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Examination Paper Header Summary */}
      <div className="p-6 rounded-2xl glass-card border border-surface-border space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex-1 min-w-[240px]">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-500/15 text-amber-400 border border-amber-500/30 uppercase tracking-wider">
                {session.status.replace('_', ' ')}
              </span>
              <span className="text-xs text-slate-400">
                Subject: <strong className="text-primary-300">{session.subject_name || 'N/A'}</strong>
              </span>
            </div>

            <div className="mt-2.5 grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div className="sm:col-span-2">
                <label className="text-[10px] font-mono uppercase text-slate-400 block mb-1">
                  Quiz Title
                </label>
                <input
                  type="text"
                  value={quizTitle}
                  onChange={(e) => setQuizTitle(e.target.value)}
                  onBlur={() => {
                    if (quizTitle.trim() !== (session.exam_settings?.title || session.session_title || '').trim()) {
                      persistSessionDetails(sections);
                    }
                  }}
                  placeholder="Enter quiz title..."
                  className="w-full px-3 py-1.5 rounded-lg bg-slate-900 border border-surface-border text-sm font-bold text-white focus:outline-none focus:border-primary-500"
                />
              </div>
              <div>
                <label className="text-[10px] font-mono uppercase text-slate-400 flex items-center gap-1 mb-1">
                  <Tag className="w-3 h-3 text-primary-400" />
                  <span>Category</span>
                </label>
                <select
                  value={quizCategory}
                  onChange={async (e) => {
                    const nextCat = e.target.value;
                    setQuizCategory(nextCat);
                    setSavingDetails(true);
                    try {
                      const updated = await quizGeneratorService.updateSessionDetails(session.id, {
                        title: quizTitle.trim() || undefined,
                        category: nextCat,
                        sections: sections.map((s, idx) => ({ ...s, section_order: idx })),
                      });
                      onSessionUpdated(updated);
                    } catch (err: any) {
                      setNotification({ type: 'error', message: err.message || 'Failed to update category.' });
                    } finally {
                      setSavingDetails(false);
                    }
                  }}
                  className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-surface-border text-xs font-semibold text-white focus:outline-none focus:border-primary-500"
                >
                  {QUIZ_CATEGORY_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {/* Quick Metrics Bar */}
          <div className="flex items-center gap-3 flex-wrap">
            <div className="px-3.5 py-1.5 rounded-xl bg-slate-900 border border-surface-border text-center">
              <span className="text-[10px] text-slate-400 uppercase font-mono block">Questions</span>
              <span className="text-sm font-bold text-white font-mono">{questions.length}</span>
            </div>

            <div className="px-3.5 py-1.5 rounded-xl bg-slate-900 border border-surface-border text-center">
              <span className="text-[10px] text-slate-400 uppercase font-mono block">Total Marks</span>
              <span className="text-sm font-bold text-emerald-400 font-mono">
                {Number(session.total_marks).toFixed(2)}m
              </span>
            </div>

            <div className="px-3.5 py-1.5 rounded-xl bg-slate-900 border border-surface-border text-center">
              <span className="text-[10px] text-slate-400 uppercase font-mono block">Duration</span>
              <span className="text-sm font-bold text-white font-mono">
                {session.exam_settings?.duration_minutes || 60}m
              </span>
            </div>

            <div className="px-3.5 py-1.5 rounded-xl bg-slate-900 border border-surface-border text-center">
              <span className="text-[10px] text-slate-400 uppercase font-mono block">Locked</span>
              <span className="text-sm font-bold text-amber-400 font-mono">{lockedCount}</span>
            </div>
          </div>
        </div>

        {/* Action Controls Bar */}
        <div className="pt-3 border-t border-surface-border/60 flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2">
            <button
              onClick={handleRegenerate}
              disabled={regenerating || savingDraft}
              className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-surface-border text-xs text-slate-200 font-semibold flex items-center gap-2 transition-all"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${regenerating ? 'animate-spin' : ''}`} />
              <span>Regenerate Unlocked ({questions.length - lockedCount})</span>
            </button>
            <span className="text-[11px] text-slate-500 hidden sm:inline">
              Lock questions you want to keep before regenerating.
            </span>
          </div>

          <button
            onClick={handleSaveDraft}
            disabled={savingDraft || regenerating}
            className="px-6 py-2.5 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white text-xs font-semibold shadow-lg shadow-emerald-500/20 flex items-center gap-2 transition-all"
          >
            {savingDraft ? (
              <>
                <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                <span>Saving Draft...</span>
              </>
            ) : (
              <>
                <FileCheck2 className="w-4 h-4 text-white" />
                <span>Save Paper as Draft</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Sections & Question Allocation Panel */}
      <div className="p-5 rounded-2xl glass-card border border-surface-border space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-white flex items-center gap-2">
              <Layers className="w-4 h-4 text-amber-400" />
              <span>Sections &amp; Question Allocation</span>
            </h3>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Create or rename sections and allot each generated question to a section using the dropdown on every question card.
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {sections.length > 0 && (
              <button
                type="button"
                onClick={handleAutoDistributeSections}
                disabled={savingDetails}
                className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-surface-border text-xs font-semibold text-slate-200 transition-colors"
              >
                Auto-Distribute Questions
              </button>
            )}
            <button
              type="button"
              onClick={() => persistSessionDetails(sections, undefined, 'Quiz title, category, and sections saved.')}
              disabled={savingDetails}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/40 text-xs font-semibold text-emerald-300 transition-colors"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{savingDetails ? 'Saving...' : 'Save Changes'}</span>
            </button>
          </div>
        </div>

        {/* Add Section Row */}
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={newSectionTitle}
            onChange={(e) => setNewSectionTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleAddSection();
              }
            }}
            placeholder={`New section title (e.g. Section ${String.fromCharCode(65 + (sections.length % 26))})`}
            className="flex-1 px-3 py-2 rounded-xl bg-slate-900 border border-surface-border text-xs text-white placeholder-slate-500 focus:outline-none focus:border-primary-500"
          />
          <button
            type="button"
            onClick={handleAddSection}
            disabled={savingDetails}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-primary-600 hover:bg-primary-500 text-xs font-semibold text-white transition-colors shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Section</span>
          </button>
        </div>

        {/* Existing Sections List & Filter Chips */}
        {sections.length > 0 && (
          <div className="space-y-2.5">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              {sections.map((sec, idx) => {
                const secQuestions = questions.filter((q) => q.section_id === sec.id);
                const secMarks = secQuestions.reduce((acc, q) => acc + Number(q.marks || 0), 0);
                return (
                  <div
                    key={sec.id}
                    className="p-2.5 rounded-xl bg-slate-900/70 border border-surface-border flex items-center gap-2"
                  >
                    <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[10px] font-mono font-bold shrink-0">
                      S{idx + 1}
                    </span>
                    <input
                      type="text"
                      value={sec.title}
                      onChange={(e) => handleRenameSection(sec.id, e.target.value)}
                      onBlur={() => persistSessionDetails(sections)}
                      className="flex-1 min-w-0 px-2 py-1 rounded bg-slate-950 border border-surface-border/70 text-xs text-white focus:outline-none focus:border-primary-500"
                    />
                    <span className="text-[11px] font-mono text-slate-400 shrink-0">
                      {secQuestions.length}Q · {secMarks.toFixed(1)}m
                    </span>
                    <button
                      type="button"
                      onClick={() => handleRemoveSection(sec.id)}
                      title="Delete section"
                      className="p-1 rounded bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>

            <div className="flex items-center gap-1.5 flex-wrap pt-1">
              <button
                type="button"
                onClick={() => setActiveSectionFilter('all')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors ${
                  activeSectionFilter === 'all'
                    ? 'bg-primary-600 text-white border-primary-500'
                    : 'bg-slate-900 text-slate-300 border-surface-border hover:text-white'
                }`}
              >
                All ({questions.length})
              </button>
              {sections.map((sec) => {
                const count = questions.filter((q) => q.section_id === sec.id).length;
                return (
                  <button
                    key={sec.id}
                    type="button"
                    onClick={() => setActiveSectionFilter(sec.id)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors ${
                      activeSectionFilter === sec.id
                        ? 'bg-amber-600 text-white border-amber-500'
                        : 'bg-slate-900 text-slate-300 border-surface-border hover:text-white'
                    }`}
                  >
                    {sec.title} ({count})
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => setActiveSectionFilter('unassigned')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors ${
                  activeSectionFilter === 'unassigned'
                    ? 'bg-slate-700 text-white border-slate-500'
                    : 'bg-slate-900 text-slate-400 border-surface-border hover:text-white'
                }`}
              >
                Unassigned ({questions.filter((q) => !q.section_id).length})
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Generated Questions List */}
      <div className="space-y-3.5">
        {visibleQuestions.map((q) => {
          const idx = questions.findIndex((item) => item.question_id === q.question_id);
          return (
          <div
            key={q.question_id}
            className={`p-5 rounded-2xl border transition-all ${
              q.is_locked
                ? 'bg-amber-950/15 border-amber-500/40 shadow-sm'
                : 'glass-card border-surface-border hover:border-slate-600'
            }`}
          >
            {/* Header: Order, Badges & Top Actions */}
            <div className="flex items-start justify-between gap-3 flex-wrap">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="w-6 h-6 rounded-lg bg-primary-600/20 border border-primary-500/40 text-primary-300 text-xs font-mono font-bold flex items-center justify-center shrink-0">
                  {idx + 1}
                </span>

                <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-slate-800 text-slate-300 border border-slate-700 uppercase">
                  {q.question_type.replace('_', ' ')}
                </span>

                <span
                  className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase border ${
                    q.difficulty === 'easy'
                      ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
                      : q.difficulty === 'medium'
                      ? 'bg-amber-500/10 text-amber-400 border-amber-500/20'
                      : 'bg-rose-500/10 text-rose-400 border-rose-500/20'
                  }`}
                >
                  {q.difficulty}
                </span>

                {q.is_locked && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/40 flex items-center gap-1">
                    <Lock className="w-3 h-3" />
                    <span>Locked</span>
                  </span>
                )}
              </div>

              {/* Action Buttons: Lock, Replace, Reorder Up/Down */}
              <div className="flex items-center gap-1.5 shrink-0">
                {/* Lock Toggle */}
                <button
                  onClick={() => handleToggleLock(q)}
                  title={q.is_locked ? 'Unlock question' : 'Lock question to preserve during regeneration'}
                  className={`p-1.5 rounded-lg border transition-colors ${
                    q.is_locked
                      ? 'bg-amber-500/20 border-amber-500/40 text-amber-300 hover:bg-amber-500/30'
                      : 'bg-slate-900 border-surface-border text-slate-400 hover:text-white'
                  }`}
                >
                  {q.is_locked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
                </button>

                {/* Replace Question */}
                <button
                  onClick={() => setReplacingQuestion(q)}
                  disabled={q.is_locked}
                  title={q.is_locked ? 'Unlock question to replace' : 'Replace with alternative from Question Bank'}
                  className={`p-1.5 rounded-lg border transition-colors ${
                    q.is_locked
                      ? 'opacity-40 cursor-not-allowed bg-slate-900 border-surface-border text-slate-500'
                      : 'bg-slate-900 border-surface-border text-primary-400 hover:text-primary-300 hover:border-primary-500/50'
                  }`}
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                </button>

                {/* Reorder Up */}
                <button
                  onClick={() => handleMoveQuestion(idx, 'up')}
                  disabled={idx === 0}
                  title="Move question up"
                  className="p-1.5 rounded-lg bg-slate-900 border border-surface-border text-slate-400 hover:text-white disabled:opacity-30 disabled:cursor-not-allowed"
                >
                  <ArrowUp className="w-3.5 h-3.5" />
                </button>

                {/* Reorder Down */}
                <button
                  onClick={() => handleMoveQuestion(idx, 'down')}
                  disabled={idx === questions.length - 1}
                  title="Move question down"
                  className="p-1.5 rounded-lg bg-slate-900 border border-surface-border text-slate-400 hover:text-white disabled:opacity-30 disabled:cursor-not-allowed"
                >
                  <ArrowDown className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Question Text */}
            <div className="mt-3 space-y-1">
              {q.title && <h4 className="text-xs font-semibold text-white">{q.title}</h4>}
              <p className="text-xs text-slate-200 leading-relaxed break-words">{q.question_text}</p>
            </div>

            {/* MCQ Options Display */}
            {q.options && q.options.length > 0 && (
              <div className="mt-3 space-y-1.5 pl-2 border-l-2 border-surface-border">
                {q.options.map((opt, oIdx) => (
                  <div
                    key={oIdx}
                    className={`text-xs px-2.5 py-1 rounded-md flex items-center justify-between ${
                      opt.is_correct
                        ? 'bg-emerald-950/30 text-emerald-300 font-semibold border border-emerald-500/20'
                        : 'text-slate-400'
                    }`}
                  >
                    <span>
                      {String.fromCharCode(65 + oIdx)}. {opt.option_text}
                    </span>
                    {opt.is_correct && (
                      <span className="text-[10px] text-emerald-400 font-mono uppercase">Correct Answer</span>
                    )}
                  </div>
                ))}
              </div>
            )}

            {/* Explanation Preview for Admins */}
            {q.explanation && (
              <div className="mt-2.5 p-2 rounded-lg bg-slate-950/60 border border-surface-border/40 text-[11px] text-slate-400">
                <strong className="text-slate-300">Explanation: </strong>
                {q.explanation}
              </div>
            )}

            {/* Footer: Path & Marks Configuration */}
            <div className="mt-4 pt-2.5 border-t border-surface-border/50 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-slate-400">
              <div className="flex items-center gap-1.5 truncate max-w-sm">
                <span className="text-slate-500">Scope:</span>
                <span className="text-slate-300 font-medium truncate">{q.unit_name || 'Unit'}</span>
                {q.topic_name && (
                  <>
                    <span className="text-slate-600">&rsaquo;</span>
                    <span className="text-primary-400 truncate">{q.topic_name}</span>
                  </>
                )}
              </div>

              {/* Inline Section Allot, Marks & Negatives */}
              <div className="flex items-center gap-3 flex-wrap shrink-0">
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] text-slate-400">Section:</span>
                  <select
                    value={q.section_id || ''}
                    onChange={(e) => handleAssignQuestionSection(q, e.target.value)}
                    className="max-w-[180px] px-2 py-0.5 rounded bg-slate-950 border border-surface-border text-xs text-amber-300 font-medium focus:outline-none focus:border-primary-500"
                  >
                    <option value="">Unassigned</option>
                    {sections.map((sec) => (
                      <option key={sec.id} value={sec.id}>
                        {sec.title}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] text-slate-400">Marks:</span>
                  <input
                    type="number"
                    min={0.25}
                    step={0.25}
                    value={q.marks}
                    onChange={(e) => handleMarksChange(q, parseFloat(e.target.value) || 1)}
                    className="w-16 px-2 py-0.5 rounded bg-slate-950 border border-surface-border text-xs text-white font-mono font-bold"
                  />
                </div>

                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] text-slate-400">Neg:</span>
                  <span className="text-xs font-mono text-rose-400 font-semibold">
                    -{Number(q.negative_marks).toFixed(2)}m
                  </span>
                </div>
              </div>
            </div>
          </div>
          );
        })}
      </div>

      {/* Replacement Modal */}
      {replacingQuestion && (
        <QuestionReplacementModal
          generationId={session.id}
          targetQuestionId={replacingQuestion.question_id}
          targetQuestionText={replacingQuestion.question_text}
          isOpen={Boolean(replacingQuestion)}
          onClose={() => setReplacingQuestion(null)}
          onQuestionReplaced={async () => {
            const updated = await quizGeneratorService.getSession(session.id);
            onSessionUpdated(updated);
            setNotification({ type: 'success', message: 'Question replaced successfully!' });
          }}
        />
      )}
    </div>
  );
}
