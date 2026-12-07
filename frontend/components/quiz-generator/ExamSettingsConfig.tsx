'use client';

import React from 'react';
import {
  ExamSettingsPayload,
  GeneratorSectionConfig,
  SectionAllocationMode,
} from '@/services/quizGeneratorService';
import { FileText, Clock, Award, Shuffle, Layers, Plus, Trash2, Tag } from 'lucide-react';

const QUIZ_CATEGORY_OPTIONS = [
  { value: 'examination', label: 'Formal Examination' },
  { value: 'midterm', label: 'Midterm Assessment' },
  { value: 'quiz', label: 'Weekly Quiz / Test' },
  { value: 'practice', label: 'Practice Assessment' },
  { value: 'placement', label: 'Placement Assessment' },
];

const SELECTION_RULE_OPTIONS = [
  { value: 'all_compulsory', label: 'All Compulsory' },
  { value: 'all_optional', label: 'All Optional' },
  { value: 'answer_n_of_m', label: 'Answer N of M' },
  { value: 'custom', label: 'Custom Rule' },
] as const;

function makeSectionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `sec_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

interface ExamSettingsConfigProps {
  settings: ExamSettingsPayload;
  onChange: (val: ExamSettingsPayload) => void;
  onBack: () => void;
  onNext: () => void;
}

export function ExamSettingsConfig({
  settings,
  onChange,
  onBack,
  onNext,
}: ExamSettingsConfigProps) {
  const sections = settings.sections || [];
  const hasBlankSectionTitle = sections.some((s) => s.title.trim().length === 0);
  const isComplete = settings.title.trim().length >= 3 && !hasBlankSectionTitle;

  const handleAddSection = () => {
    const nextIdx = sections.length;
    const labelChar = String.fromCharCode(65 + (nextIdx % 26));
    const nextSection: GeneratorSectionConfig = {
      id: makeSectionId(),
      title: `Section ${labelChar}`,
      description: '',
      section_order: nextIdx,
      selection_rule: 'all_compulsory',
    };
    onChange({
      ...settings,
      sections: [...sections, nextSection],
    });
  };

  const handleUpdateSection = (id: string, patch: Partial<GeneratorSectionConfig>) => {
    onChange({
      ...settings,
      sections: sections.map((s) => (s.id === id ? { ...s, ...patch } : s)),
    });
  };

  const handleRemoveSection = (id: string) => {
    const remaining = sections
      .filter((s) => s.id !== id)
      .map((s, idx) => ({ ...s, section_order: idx }));
    onChange({
      ...settings,
      sections: remaining,
    });
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="p-5 rounded-2xl glass-card border border-surface-border">
        <h3 className="text-base font-semibold text-white flex items-center gap-2">
          <FileText className="w-5 h-5 text-primary-400" />
          <span>Step 4: Quiz Metadata, Sections &amp; Exam Parameters</span>
        </h3>
        <p className="text-xs text-slate-400 mt-1">
          Specify quiz title, category, optional sections &amp; question allocation rules, time limits, and candidate instructions. You can also fine-tune section allocation per question right after generation.
        </p>
      </div>

      <div className="space-y-4">
        {/* Title & Category */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="md:col-span-2 space-y-1.5">
            <label className="text-xs font-semibold text-white flex items-center gap-1.5">
              <span>Quiz Title *</span>
            </label>
            <input
              type="text"
              required
              value={settings.title}
              onChange={(e) => onChange({ ...settings, title: e.target.value })}
              placeholder="e.g. Semester End Examination - Artificial Intelligence"
              className="w-full px-4 py-2.5 rounded-xl bg-slate-900 border border-surface-border text-xs text-white placeholder-slate-500 focus:outline-none focus:border-primary-500"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-white flex items-center gap-1.5">
              <Tag className="w-3.5 h-3.5 text-primary-400" />
              <span>Quiz Category</span>
            </label>
            <select
              value={settings.category || 'examination'}
              onChange={(e) => onChange({ ...settings, category: e.target.value })}
              className="w-full px-3.5 py-2.5 rounded-xl bg-slate-900 border border-surface-border text-xs text-white focus:outline-none focus:border-primary-500"
            >
              {QUIZ_CATEGORY_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Description */}
        <div className="space-y-1.5">
          <label className="text-xs font-semibold text-slate-300">Examination Description (Optional)</label>
          <textarea
            rows={2}
            value={settings.description || ''}
            onChange={(e) => onChange({ ...settings, description: e.target.value })}
            placeholder="Brief overview of examination scope or intended candidate cohort..."
            className="w-full px-4 py-2.5 rounded-xl bg-slate-900 border border-surface-border text-xs text-white placeholder-slate-500 focus:outline-none focus:border-primary-500"
          />
        </div>

        {/* Candidate Instructions */}
        <div className="space-y-1.5">
          <label className="text-xs font-semibold text-slate-300">Candidate Instructions</label>
          <textarea
            rows={3}
            value={settings.instructions || ''}
            onChange={(e) => onChange({ ...settings, instructions: e.target.value })}
            placeholder="1. All questions are compulsory.&#10;2. Calculators are permitted where specified.&#10;3. Do not switch tabs during examination."
            className="w-full px-4 py-2.5 rounded-xl bg-slate-900 border border-surface-border text-xs text-white placeholder-slate-500 focus:outline-none focus:border-primary-500"
          />
        </div>

        {/* Numerical Settings: Duration & Passing */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="p-4 rounded-xl bg-slate-900/60 border border-surface-border space-y-2">
            <label className="text-xs font-semibold text-white flex items-center gap-1.5">
              <Clock className="w-4 h-4 text-primary-400" />
              <span>Examination Duration</span>
            </label>
            <div className="flex items-center gap-3">
              <input
                type="number"
                min={5}
                max={480}
                value={settings.duration_minutes}
                onChange={(e) =>
                  onChange({ ...settings, duration_minutes: Math.max(5, parseInt(e.target.value) || 60) })
                }
                className="w-28 px-3 py-1.5 rounded-lg bg-slate-950 border border-surface-border text-xs font-mono font-bold text-white"
              />
              <span className="text-xs text-slate-400">minutes</span>
            </div>
          </div>

          <div className="p-4 rounded-xl bg-slate-900/60 border border-surface-border space-y-2">
            <label className="text-xs font-semibold text-white flex items-center gap-1.5">
              <Award className="w-4 h-4 text-emerald-400" />
              <span>Passing Percentage</span>
            </label>
            <div className="flex items-center gap-3">
              <input
                type="number"
                min={0}
                max={100}
                value={settings.passing_percentage}
                onChange={(e) =>
                  onChange({ ...settings, passing_percentage: Math.max(0, Math.min(100, parseFloat(e.target.value) || 40)) })
                }
                className="w-28 px-3 py-1.5 rounded-lg bg-slate-950 border border-surface-border text-xs font-mono font-bold text-white"
              />
              <span className="text-xs text-slate-400">% minimum required to pass</span>
            </div>
          </div>
        </div>

        {/* Randomization Policies */}
        <div className="p-4 rounded-xl bg-slate-900/60 border border-surface-border space-y-3">
          <label className="text-xs font-semibold text-white flex items-center gap-1.5">
            <Shuffle className="w-4 h-4 text-primary-400" />
            <span>Randomization & Presentation Controls</span>
          </label>
          <div className="flex items-center gap-6 flex-wrap">
            <label className="flex items-center gap-2 cursor-pointer text-xs text-slate-300">
              <input
                type="checkbox"
                checked={settings.shuffle_questions}
                onChange={(e) => onChange({ ...settings, shuffle_questions: e.target.checked })}
                className="w-4 h-4 rounded text-primary-500 bg-slate-950 border-surface-border"
              />
              <span>Shuffle question order for candidates</span>
            </label>

            <label className="flex items-center gap-2 cursor-pointer text-xs text-slate-300">
              <input
                type="checkbox"
                checked={settings.shuffle_options}
                onChange={(e) => onChange({ ...settings, shuffle_options: e.target.checked })}
                className="w-4 h-4 rounded text-primary-500 bg-slate-950 border-surface-border"
              />
              <span>Shuffle options order (MCQ)</span>
            </label>
          </div>
        </div>

        {/* Sections Creation & Allocation Strategy */}
        <div className="p-4 rounded-xl bg-slate-900/60 border border-surface-border space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <label className="text-xs font-semibold text-white flex items-center gap-1.5">
                <Layers className="w-4 h-4 text-amber-400" />
                <span>Quiz Sections &amp; Question Allocation (Optional)</span>
              </label>
              <p className="text-[11px] text-slate-400 mt-0.5">
                Create sections (e.g. Section A, Section B) and choose how generated questions are initially distributed. You can adjust per-question sections after generation.
              </p>
            </div>

            <button
              type="button"
              onClick={handleAddSection}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary-600/20 hover:bg-primary-600/30 border border-primary-500/40 text-xs font-semibold text-primary-300 transition-colors shrink-0 self-start sm:self-auto"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Section</span>
            </button>
          </div>

          {sections.length > 0 && (
            <div className="space-y-3">
              {/* Auto-allocation rule */}
              <div className="p-3 rounded-lg bg-slate-950/70 border border-surface-border/70 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <span className="text-xs font-medium text-slate-300">Initial Question-to-Section Allocation:</span>
                <select
                  value={settings.section_allocation_mode || 'sequential'}
                  onChange={(e) =>
                    onChange({
                      ...settings,
                      section_allocation_mode: e.target.value as SectionAllocationMode,
                    })
                  }
                  className="px-3 py-1.5 rounded-lg bg-slate-900 border border-surface-border text-xs text-white focus:outline-none focus:border-primary-500"
                >
                  <option value="sequential">Sequential Blocks (split evenly in order)</option>
                  <option value="round_robin">Round Robin (alternate across sections)</option>
                  <option value="by_difficulty">Group by Difficulty (Easy / Medium / Hard)</option>
                  <option value="by_question_type">Group by Question Type</option>
                  <option value="none">Leave Unassigned (allot manually after generation)</option>
                </select>
              </div>

              {/* Section cards */}
              <div className="space-y-2.5">
                {sections.map((sec, idx) => (
                  <div
                    key={sec.id}
                    className="p-3 rounded-xl bg-slate-950/80 border border-surface-border/80 space-y-2.5"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
                      <span className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[10px] font-mono font-bold shrink-0 self-start sm:self-center">
                        #{idx + 1}
                      </span>
                      <input
                        type="text"
                        value={sec.title}
                        onChange={(e) => handleUpdateSection(sec.id, { title: e.target.value })}
                        placeholder="Section Title (e.g. Section A - Objective)"
                        className="flex-1 px-3 py-1.5 rounded-lg bg-slate-900 border border-surface-border text-xs text-white placeholder-slate-500 focus:outline-none focus:border-primary-500"
                      />
                      <select
                        value={sec.selection_rule || 'all_compulsory'}
                        onChange={(e) =>
                          handleUpdateSection(sec.id, {
                            selection_rule: e.target.value as GeneratorSectionConfig['selection_rule'],
                          })
                        }
                        className="px-2.5 py-1.5 rounded-lg bg-slate-900 border border-surface-border text-xs text-slate-200 focus:outline-none focus:border-primary-500"
                      >
                        {SELECTION_RULE_OPTIONS.map((r) => (
                          <option key={r.value} value={r.value}>
                            {r.label}
                          </option>
                        ))}
                      </select>
                      {sec.selection_rule === 'answer_n_of_m' && (
                        <input
                          type="number"
                          min={1}
                          value={sec.required_question_count || ''}
                          onChange={(e) =>
                            handleUpdateSection(sec.id, {
                              required_question_count: Math.max(1, parseInt(e.target.value, 10) || 1),
                            })
                          }
                          placeholder="Req N"
                          title="Required questions to answer"
                          className="w-20 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-surface-border text-xs text-white font-mono"
                        />
                      )}
                      <button
                        type="button"
                        onClick={() => handleRemoveSection(sec.id)}
                        title="Remove section"
                        className="p-1.5 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 text-rose-400 self-end sm:self-center"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <input
                      type="text"
                      value={sec.description || ''}
                      onChange={(e) => handleUpdateSection(sec.id, { description: e.target.value })}
                      placeholder="Optional section description or candidate note..."
                      className="w-full px-3 py-1.5 rounded-lg bg-slate-900/70 border border-surface-border/60 text-[11px] text-slate-300 placeholder-slate-500 focus:outline-none focus:border-primary-500"
                    />
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Navigation Footer */}
      <div className="flex items-center justify-between pt-4 border-t border-surface-border">
        <button
          onClick={onBack}
          className="px-4 py-2.5 rounded-xl border border-surface-border bg-slate-900 hover:bg-slate-800 text-xs text-slate-300 font-semibold"
        >
          &larr; Back to Scoring Rules
        </button>

        <button
          onClick={onNext}
          disabled={!isComplete}
          className={`px-5 py-2.5 rounded-xl text-xs font-semibold flex items-center gap-2 transition-all ${
            isComplete
              ? 'bg-primary-600 hover:bg-primary-500 text-white shadow-lg shadow-primary-500/20'
              : 'bg-slate-800 text-slate-500 cursor-not-allowed'
          }`}
        >
          <span>Review & Verify Availability</span>
          <span>&rarr;</span>
        </button>
      </div>
    </div>
  );
}
