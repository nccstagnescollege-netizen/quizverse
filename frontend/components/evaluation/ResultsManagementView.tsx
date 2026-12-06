'use client';

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  Award,
  Search,
  Filter,
  CheckCircle2,
  XCircle,
  Eye,
  Send,
  Edit3,
  Clock,
  Layers,
  FileCheck,
  AlertTriangle,
  RotateCcw,
  Check,
  X,
  ChevronDown,
  ChevronRight,
  User,
  BookOpen,
  History,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { analyticsService } from '@/services/analyticsService';
import {
  evaluationService,
  ResultListItem,
  ResultDetail,
  ResultListResponse,
} from '@/services/evaluationService';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';

interface ResultsManagementViewProps {
  isSuperAdmin?: boolean;
}

export default function ResultsManagementView({ isSuperAdmin = false }: ResultsManagementViewProps) {
  const { token: authToken, isLoading: authLoading } = useAuth();
  const [loading, setLoading] = useState(true);
  const [resultsData, setResultsData] = useState<ResultListResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [quizOptions, setQuizOptions] = useState<Array<{ id: string; title: string }>>([]);

  // Filters
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [isStudentDropdownOpen, setIsStudentDropdownOpen] = useState(false);
  const [knownStudents, setKnownStudents] = useState<Array<{ id: string; name: string; email: string; rollNo?: string | null }>>([]);

  const [quizIdFilter, setQuizIdFilter] = useState('');
  const [quizSearchQuery, setQuizSearchQuery] = useState('');
  const [isQuizDropdownOpen, setIsQuizDropdownOpen] = useState(false);

  const studentSearchRef = useRef<HTMLDivElement>(null);
  const quizSearchRef = useRef<HTMLDivElement>(null);

  const [isApprovedFilter, setIsApprovedFilter] = useState<string>('all');
  const [isPublishedFilter, setIsPublishedFilter] = useState<string>('all');
  const [isPassedFilter, setIsPassedFilter] = useState<string>('all');
  const [page, setPage] = useState(1);
  const debouncedDropdownFilters = useDebouncedValue(
    {
      quizId: quizIdFilter,
      isApproved: isApprovedFilter,
      isPublished: isPublishedFilter,
      isPassed: isPassedFilter,
    },
    350
  );

  // Detail Modal & Override Modal & Batch Confirmation states
  const [selectedResult, setSelectedResult] = useState<ResultDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [overrideModalResult, setOverrideModalResult] = useState<ResultListItem | null>(null);
  const [newScoreInput, setNewScoreInput] = useState('');
  const [overrideReasonInput, setOverrideReasonInput] = useState('');
  const [pendingBatchAction, setPendingBatchAction] = useState<'approve' | 'publish' | null>(null);
  const [actionSubmitting, setActionSubmitting] = useState(false);
  const [actionFeedback, setActionFeedback] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const token = useMemo(() => {
    if (authToken) return authToken;
    if (typeof window === 'undefined') return null;
    return (
      localStorage.getItem('quizverse_admin_token') ||
      localStorage.getItem('token') ||
      localStorage.getItem('admin_token') ||
      localStorage.getItem('access_token')
    );
  }, [authToken]);

  // Load quiz selector options
  useEffect(() => {
    if (!token) return;
    analyticsService
      .getFilterOptions(token)
      .then((opts) => {
        if (opts?.quizzes?.length) {
          setQuizOptions(opts.quizzes.map((q) => ({ id: q.id, title: q.title })));
        }
      })
      .catch(() => {
        // Fallback options are derived dynamically from loaded results
      });
  }, [token]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search.trim());
    }, 350);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (studentSearchRef.current && !studentSearchRef.current.contains(event.target as Node)) {
        setIsStudentDropdownOpen(false);
      }
      if (quizSearchRef.current && !quizSearchRef.current.contains(event.target as Node)) {
        setIsQuizDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const mergedQuizOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const q of quizOptions) {
      map.set(q.id, q.title);
    }
    for (const r of resultsData?.items || []) {
      if (r.quiz_id && r.quiz_title && !map.has(r.quiz_id)) {
        map.set(r.quiz_id, r.quiz_title);
      }
    }
    return Array.from(map.entries()).map(([id, title]) => ({ id, title }));
  }, [quizOptions, resultsData]);

  const filteredQuizOptions = useMemo(() => {
    const q = quizSearchQuery.trim().toLowerCase();
    if (!q) return mergedQuizOptions;
    return mergedQuizOptions.filter(
      (item) => item.title.toLowerCase().includes(q) || item.id.toLowerCase().includes(q)
    );
  }, [mergedQuizOptions, quizSearchQuery]);

  const filteredStudentSuggestions = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return knownStudents.slice(0, 10);
    return knownStudents
      .filter(
        (s) =>
          s.name.toLowerCase().includes(q) ||
          s.email.toLowerCase().includes(q) ||
          (s.rollNo && s.rollNo.toLowerCase().includes(q))
      )
      .slice(0, 12);
  }, [knownStudents, search]);

  const loadResults = useCallback(async () => {
    if (!token) {
      if (!authLoading) {
        setLoading(false);
        setError('Authentication session not found. Please log in again.');
      }
      return;
    }
    try {
      setLoading(true);
      setError(null);
      const res = await evaluationService.listResults(token, {
        quiz_id: debouncedDropdownFilters.quizId || undefined,
        search: debouncedSearch || undefined,
        is_approved:
          debouncedDropdownFilters.isApproved === 'all'
            ? undefined
            : debouncedDropdownFilters.isApproved === 'true',
        is_published:
          debouncedDropdownFilters.isPublished === 'all'
            ? undefined
            : debouncedDropdownFilters.isPublished === 'true',
        is_passed:
          debouncedDropdownFilters.isPassed === 'all'
            ? undefined
            : debouncedDropdownFilters.isPassed === 'true',
        page,
        limit: 15,
      });
      setResultsData(res);
      if (res?.items?.length) {
        setKnownStudents((prev) => {
          const map = new Map(prev.map((s) => [s.id, s]));
          for (const item of res.items) {
            if (item.student_id) {
              map.set(item.student_id, {
                id: item.student_id,
                name: item.student_name,
                email: item.student_email,
                rollNo: item.student_roll_no,
              });
            }
          }
          return Array.from(map.values());
        });
      }
    } catch (err: any) {
      setError(err.message || 'Failed to fetch results');
    } finally {
      setLoading(false);
    }
  }, [
    token,
    authLoading,
    debouncedDropdownFilters.quizId,
    debouncedSearch,
    debouncedDropdownFilters.isApproved,
    debouncedDropdownFilters.isPublished,
    debouncedDropdownFilters.isPassed,
    page,
  ]);

  useEffect(() => {
    loadResults();
  }, [loadResults]);

  const handleOpenDetail = async (resultId: string) => {
    if (!token) return;
    try {
      setLoadingDetail(true);
      const detail = await evaluationService.getResultDetail(token, resultId);
      setSelectedResult(detail);
    } catch (err: any) {
      alert(err.message || 'Failed to load result detail');
    } finally {
      setLoadingDetail(false);
    }
  };

  const handleApprove = async (resultId: string) => {
    if (!token) return;
    try {
      setActionSubmitting(true);
      await evaluationService.approveResult(token, resultId, 'Standard administrative approval.');
      setActionFeedback('Result approved successfully!');
      setTimeout(() => setActionFeedback(null), 3000);
      await loadResults();
      if (selectedResult && selectedResult.id === resultId) {
        handleOpenDetail(resultId);
      }
    } catch (err: any) {
      alert(err.message || 'Failed to approve result');
    } finally {
      setActionSubmitting(false);
    }
  };

  const handlePublish = async (resultId: string) => {
    if (!token) return;
    try {
      setActionSubmitting(true);
      await evaluationService.publishResult(token, resultId, true);
      setActionFeedback('Result officially published to candidate!');
      setTimeout(() => setActionFeedback(null), 3000);
      await loadResults();
      if (selectedResult && selectedResult.id === resultId) {
        handleOpenDetail(resultId);
      }
    } catch (err: any) {
      alert(err.message || 'Failed to publish result');
    } finally {
      setActionSubmitting(false);
    }
  };

  const handleExecuteBatchAction = async () => {
    if (!token || !pendingBatchAction) return;
    try {
      setActionSubmitting(true);
      setActionError(null);
      setActionFeedback(null);
      if (pendingBatchAction === 'approve') {
        const res = await evaluationService.batchApproveResults(
          token,
          quizIdFilter || undefined,
          'Batch approved by administrator.'
        );
        setActionFeedback(
          res.approved_count > 0
            ? `Successfully approved ${res.approved_count} result(s).`
            : 'No eligible unapproved results found (ensure manual grading is complete).'
        );
      } else {
        const res = await evaluationService.batchPublishResults(token, quizIdFilter || undefined, true);
        setActionFeedback(
          res.published_count > 0
            ? `Successfully published ${res.published_count} approved result(s) to candidates.`
            : '0 approved unpublished results found — approve pending results first (or click Batch Approve).'
        );
      }
      setPendingBatchAction(null);
      setTimeout(() => setActionFeedback(null), 5000);
      await loadResults();
    } catch (err: any) {
      setActionError(err.message || `Batch ${pendingBatchAction} failed`);
      setPendingBatchAction(null);
    } finally {
      setActionSubmitting(false);
    }
  };

  const handleOpenOverrideModal = (item: ResultListItem) => {
    setOverrideModalResult(item);
    setNewScoreInput(String(item.score));
    setOverrideReasonInput('');
  };

  const handleSubmitOverride = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !overrideModalResult) return;
    const scoreVal = parseFloat(newScoreInput);
    if (isNaN(scoreVal) || scoreVal < 0) {
      alert('Please enter a valid non-negative score.');
      return;
    }
    if (!overrideReasonInput.trim()) {
      alert('A documented justification reason is mandatory for administrative score adjustments.');
      return;
    }

    try {
      setActionSubmitting(true);
      await evaluationService.overrideResult(token, overrideModalResult.id, scoreVal, overrideReasonInput);
      setOverrideModalResult(null);
      setActionFeedback('Administrative mark override recorded with audit history.');
      setTimeout(() => setActionFeedback(null), 3000);
      await loadResults();
      if (selectedResult && selectedResult.id === overrideModalResult.id) {
        handleOpenDetail(overrideModalResult.id);
      }
    } catch (err: any) {
      alert(err.message || 'Failed to override score');
    } finally {
      setActionSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="glass-card rounded-2xl border border-surface-border p-6 shadow-xl relative overflow-hidden">
        <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-cyan-500 via-primary-500 to-emerald-500" />
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 rounded-2xl bg-primary-500/15 border border-primary-500/30 flex items-center justify-center text-primary-400 shrink-0">
              <Award className="w-6 h-6" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-xl font-bold text-white">Results Management & Verification</h1>
                <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
                  {isSuperAdmin ? 'Platform-Wide' : 'Scoped'}
                </span>
              </div>
              <p className="text-xs text-slate-400 mt-1">
                Authoritative evaluation results, score moderation, multi-tier approvals, and immutable publication audit trail.
              </p>
            </div>
          </div>

          {/* Batch Actions */}
          <div className="flex items-center gap-2 self-stretch sm:self-auto">
            <button
              type="button"
              onClick={() => setPendingBatchAction('approve')}
              disabled={actionSubmitting || loading}
              title={quizIdFilter ? 'Batch approve completed attempts for selected quiz' : 'Batch approve completed attempts across authorized quizzes'}
              className="flex-1 sm:flex-none px-3.5 py-2 rounded-xl text-xs font-semibold bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/30 transition-colors disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-1.5"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>Batch Approve</span>
            </button>
            <button
              type="button"
              onClick={() => setPendingBatchAction('publish')}
              disabled={actionSubmitting || loading}
              title={quizIdFilter ? 'Batch publish approved results for selected quiz' : 'Batch publish approved results across authorized quizzes'}
              className="flex-1 sm:flex-none px-3.5 py-2 rounded-xl text-xs font-semibold bg-primary-600 hover:bg-primary-500 text-white transition-colors disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-1.5 shadow-lg shadow-primary-900/20"
            >
              <Send className="w-3.5 h-3.5" />
              <span>Batch Publish</span>
            </button>
          </div>
        </div>
      </div>

      {/* Action Toast Feedback */}
      {actionFeedback && (
        <div className="p-3 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-medium flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{actionFeedback}</span>
          </div>
          <button type="button" onClick={() => setActionFeedback(null)} className="text-emerald-400 hover:text-white">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {actionError && (
        <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs font-medium flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{actionError}</span>
          </div>
          <button type="button" onClick={() => setActionError(null)} className="text-rose-400 hover:text-white">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Filter Toolbar */}
      <div className="glass-card rounded-2xl border border-surface-border p-4 shadow-lg space-y-3 relative z-20">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          {/* Student Searchable Combobox */}
          <div className="relative" ref={studentSearchRef}>
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
            <input
              type="text"
              value={search}
              onFocus={() => setIsStudentDropdownOpen(true)}
              onChange={(e) => {
                setSearch(e.target.value);
                setIsStudentDropdownOpen(true);
                setPage(1);
              }}
              placeholder="Search student name, email, ID..."
              className="w-full bg-slate-900 border border-surface-border rounded-xl pl-9 pr-8 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-primary-500"
            />
            {search && (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setDebouncedSearch('');
                  setIsStudentDropdownOpen(false);
                  setPage(1);
                }}
                title="Clear student search"
                className="absolute right-2.5 top-2 text-slate-400 hover:text-white"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}

            {isStudentDropdownOpen && knownStudents.length > 0 && (
              <div className="absolute left-0 right-0 mt-1.5 z-40 rounded-xl bg-slate-950 border border-slate-700/80 shadow-2xl max-h-60 overflow-y-auto py-1">
                {filteredStudentSuggestions.length > 0 ? (
                  filteredStudentSuggestions.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => {
                        const val = s.name || s.email;
                        setSearch(val);
                        setDebouncedSearch(val);
                        setIsStudentDropdownOpen(false);
                        setPage(1);
                      }}
                      className="w-full text-left px-3 py-2 text-xs hover:bg-slate-800/90 transition-colors flex flex-col gap-0.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-white truncate">{s.name}</span>
                        {s.rollNo && (
                          <span className="text-[10px] font-mono text-cyan-400 shrink-0">{s.rollNo}</span>
                        )}
                      </div>
                      {s.email && (
                        <span className="text-[10px] text-slate-400 truncate">{s.email}</span>
                      )}
                    </button>
                  ))
                ) : (
                  <div className="px-3 py-2 text-xs text-slate-500">
                    No cached students match &quot;{search}&quot; — searching server...
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Quiz Searchable Combobox */}
          <div className="relative" ref={quizSearchRef}>
            <BookOpen className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
            <input
              type="text"
              value={quizSearchQuery}
              onFocus={() => setIsQuizDropdownOpen(true)}
              onChange={(e) => {
                const val = e.target.value;
                setQuizSearchQuery(val);
                setIsQuizDropdownOpen(true);
                if (!val.trim()) {
                  setQuizIdFilter('');
                  setPage(1);
                }
              }}
              placeholder={`Search quiz (${mergedQuizOptions.length} available)...`}
              className="w-full bg-slate-900 border border-surface-border rounded-xl pl-8 pr-8 py-2 text-xs text-white placeholder-slate-400 focus:outline-none focus:border-primary-500"
            />
            {quizSearchQuery || quizIdFilter ? (
              <button
                type="button"
                onClick={() => {
                  setQuizSearchQuery('');
                  setQuizIdFilter('');
                  setIsQuizDropdownOpen(false);
                  setPage(1);
                }}
                title="Clear quiz filter"
                className="absolute right-2.5 top-2 text-slate-400 hover:text-white"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setIsQuizDropdownOpen((o) => !o)}
                title="Show quizzes"
                className="absolute right-2.5 top-2 text-slate-400 hover:text-white"
              >
                <ChevronDown className="w-3.5 h-3.5" />
              </button>
            )}

            {isQuizDropdownOpen && (
              <div className="absolute left-0 right-0 mt-1.5 z-40 rounded-xl bg-slate-950 border border-slate-700/80 shadow-2xl max-h-60 overflow-y-auto py-1">
                <button
                  type="button"
                  onClick={() => {
                    setQuizIdFilter('');
                    setQuizSearchQuery('');
                    setIsQuizDropdownOpen(false);
                    setPage(1);
                  }}
                  className={`w-full text-left px-3 py-2 text-xs hover:bg-slate-800/90 transition-colors flex items-center justify-between ${
                    !quizIdFilter ? 'text-cyan-400 font-semibold bg-slate-900/60' : 'text-slate-300'
                  }`}
                >
                  <span>All Authorized Quizzes ({mergedQuizOptions.length})</span>
                  {!quizIdFilter && <Check className="w-3.5 h-3.5" />}
                </button>
                {filteredQuizOptions.length > 0 ? (
                  filteredQuizOptions.map((q) => (
                    <button
                      key={q.id}
                      type="button"
                      onClick={() => {
                        setQuizIdFilter(q.id);
                        setQuizSearchQuery(q.title);
                        setIsQuizDropdownOpen(false);
                        setPage(1);
                      }}
                      className={`w-full text-left px-3 py-2 text-xs hover:bg-slate-800/90 transition-colors flex items-center justify-between gap-2 ${
                        quizIdFilter === q.id ? 'text-cyan-400 font-semibold bg-slate-900/60' : 'text-slate-200'
                      }`}
                    >
                      <span className="truncate">{q.title}</span>
                      {quizIdFilter === q.id && <Check className="w-3.5 h-3.5 shrink-0" />}
                    </button>
                  ))
                ) : (
                  <div className="px-3 py-2 text-xs text-slate-500">No quizzes matching &quot;{quizSearchQuery}&quot;.</div>
                )}
              </div>
            )}
          </div>

          {/* Approval Filter */}
          <div>
            <select
              value={isApprovedFilter}
              onChange={(e) => setIsApprovedFilter(e.target.value)}
              className="w-full bg-slate-900 border border-surface-border rounded-xl px-3 py-2 text-xs text-slate-300 focus:outline-none focus:border-primary-500"
            >
              <option value="all">Approval: All</option>
              <option value="true">Approved</option>
              <option value="false">Pending Approval</option>
            </select>
          </div>

          {/* Publication Filter */}
          <div>
            <select
              value={isPublishedFilter}
              onChange={(e) => setIsPublishedFilter(e.target.value)}
              className="w-full bg-slate-900 border border-surface-border rounded-xl px-3 py-2 text-xs text-slate-300 focus:outline-none focus:border-primary-500"
            >
              <option value="all">Publication: All</option>
              <option value="true">Published</option>
              <option value="false">Unpublished</option>
            </select>
          </div>

          {/* Pass/Fail Filter */}
          <div>
            <select
              value={isPassedFilter}
              onChange={(e) => setIsPassedFilter(e.target.value)}
              className="w-full bg-slate-900 border border-surface-border rounded-xl px-3 py-2 text-xs text-slate-300 focus:outline-none focus:border-primary-500"
            >
              <option value="all">Outcome: All</option>
              <option value="true">Passed</option>
              <option value="false">Needs Improvement</option>
            </select>
          </div>
        </div>
      </div>

      {/* Results Table */}
      <div className="glass-card rounded-2xl border border-surface-border shadow-xl overflow-hidden">
        {loading ? (
          <div className="p-12 text-center text-slate-400 space-y-3">
            <div className="w-8 h-8 rounded-full border-2 border-primary-500/20 border-t-primary-500 animate-spin mx-auto" />
            <p className="text-xs">Loading examination results from authoritative records...</p>
          </div>
        ) : error ? (
          <div className="p-8 text-center text-rose-400 space-y-2">
            <AlertTriangle className="w-8 h-8 mx-auto" />
            <p className="text-sm font-semibold">{error}</p>
          </div>
        ) : !resultsData?.items || resultsData.items.length === 0 ? (
          <div className="p-12 text-center text-slate-500 space-y-2">
            <FileCheck className="w-10 h-10 mx-auto opacity-30 text-slate-400" />
            <p className="text-sm font-semibold text-slate-400">No results found matching your filters.</p>
            <p className="text-xs text-slate-500">Ensure examination attempts have been submitted and evaluated.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-surface-border bg-slate-900/60 text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
                  <th className="py-3.5 px-4">Candidate</th>
                  <th className="py-3.5 px-4">Examination</th>
                  <th className="py-3.5 px-4 text-center">Score / Max</th>
                  <th className="py-3.5 px-4 text-center">Percentage</th>
                  <th className="py-3.5 px-4 text-center">Outcome</th>
                  <th className="py-3.5 px-4 text-center">Approval</th>
                  <th className="py-3.5 px-4 text-center">Publication</th>
                  <th className="py-3.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-border/50 text-xs">
                {resultsData.items.map((r) => (
                  <tr key={r.id} className="hover:bg-slate-900/30 transition-colors">
                    {/* Candidate */}
                    <td className="py-3 px-4">
                      <div className="font-semibold text-white">{r.student_name}</div>
                      <div className="text-[11px] text-slate-400">{r.student_email}</div>
                      {r.student_roll_no && (
                        <span className="text-[10px] font-mono text-cyan-400">ID: {r.student_roll_no}</span>
                      )}
                    </td>

                    {/* Examination */}
                    <td className="py-3 px-4">
                      <div className="font-medium text-slate-200">{r.quiz_title}</div>
                      {r.subject_name && (
                        <div className="text-[11px] text-slate-400">{r.subject_name}</div>
                      )}
                    </td>

                    {/* Score */}
                    <td className="py-3 px-4 text-center">
                      <span className="text-sm font-bold font-mono text-white">{Number(r.score).toFixed(2)}</span>
                      <span className="text-[11px] font-mono text-slate-500"> / {Number(r.maximum_marks).toFixed(2)}</span>
                    </td>

                    {/* Percentage */}
                    <td className="py-3 px-4 text-center">
                      <span className="font-mono font-semibold text-slate-200">
                        {Number(r.percentage).toFixed(1)}%
                      </span>
                    </td>

                    {/* Outcome */}
                    <td className="py-3 px-4 text-center">
                      <span
                        className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-semibold ${
                          r.is_passed
                            ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                            : 'bg-rose-500/15 text-rose-400 border border-rose-500/30'
                        }`}
                      >
                        {r.is_passed ? <CheckCircle2 className="w-3 h-3" /> : <XCircle className="w-3 h-3" />}
                        <span>{r.is_passed ? 'PASSED' : 'NEEDS IMP.'}</span>
                      </span>
                    </td>

                    {/* Approval */}
                    <td className="py-3 px-4 text-center">
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                          r.is_approved
                            ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                            : 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                        }`}
                      >
                        {r.is_approved ? 'Approved' : 'Pending'}
                      </span>
                    </td>

                    {/* Publication */}
                    <td className="py-3 px-4 text-center">
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                          r.is_published
                            ? 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/30'
                            : 'bg-slate-700/40 text-slate-400 border border-slate-700'
                        }`}
                      >
                        {r.is_published ? 'Published' : 'Hidden'}
                      </span>
                    </td>

                    {/* Actions */}
                    <td className="py-3 px-4 text-right">
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          onClick={() => handleOpenDetail(r.id)}
                          title="View complete breakdown"
                          className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
                        >
                          <Eye className="w-4 h-4" />
                        </button>
                        {!r.is_approved && (
                          <button
                            onClick={() => handleApprove(r.id)}
                            title="Approve result"
                            className="p-1.5 rounded-lg text-emerald-400 hover:bg-emerald-500/15 transition-colors"
                          >
                            <ShieldCheck className="w-4 h-4" />
                          </button>
                        )}
                        {!r.is_published && (
                          <button
                            onClick={() => handlePublish(r.id)}
                            title="Publish result to student"
                            className="p-1.5 rounded-lg text-cyan-400 hover:bg-cyan-500/15 transition-colors"
                          >
                            <Send className="w-4 h-4" />
                          </button>
                        )}
                        <button
                          onClick={() => handleOpenOverrideModal(r)}
                          title="Administrative mark override"
                          className="p-1.5 rounded-lg text-amber-400 hover:bg-amber-500/15 transition-colors"
                        >
                          <Edit3 className="w-4 h-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Pagination Footer */}
        {resultsData && resultsData.pages > 1 && (
          <div className="p-4 border-t border-surface-border flex items-center justify-between text-xs text-slate-400">
            <span>
              Showing Page {resultsData.page} of {resultsData.pages} ({resultsData.total} Total Records)
            </span>
            <div className="flex items-center gap-2">
              <button
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-3 py-1 rounded-lg bg-slate-900 border border-surface-border text-slate-300 disabled:opacity-40"
              >
                Previous
              </button>
              <button
                disabled={page >= resultsData.pages}
                onClick={() => setPage((p) => p + 1)}
                className="px-3 py-1 rounded-lg bg-slate-900 border border-surface-border text-slate-300 disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Result Detail Modal */}
      {selectedResult && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
          <div className="max-w-3xl w-full glass-card rounded-2xl border border-surface-border shadow-2xl p-6 space-y-6 my-8 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-4 border-b border-surface-border">
              <div>
                <span className="text-[10px] font-mono uppercase tracking-widest text-primary-400">
                  Authoritative Record
                </span>
                <h2 className="text-lg font-bold text-white mt-0.5">{selectedResult.student_name}</h2>
                <p className="text-xs text-slate-400">{selectedResult.quiz_title}</p>
              </div>
              <button
                onClick={() => setSelectedResult(null)}
                className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Overall Score Metrics Grid */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="p-3 rounded-xl bg-slate-900 border border-surface-border text-center">
                <span className="text-[11px] text-slate-500 uppercase tracking-wider block">Final Score</span>
                <span className="text-xl font-bold font-mono text-cyan-300">
                  {Number(selectedResult.score).toFixed(2)}
                </span>
                <span className="text-[10px] text-slate-500 block">/ {Number(selectedResult.maximum_marks).toFixed(2)}</span>
              </div>
              <div className="p-3 rounded-xl bg-slate-900 border border-surface-border text-center">
                <span className="text-[11px] text-slate-500 uppercase tracking-wider block">Percentage</span>
                <span className="text-xl font-bold font-mono text-white">
                  {Number(selectedResult.percentage).toFixed(1)}%
                </span>
                <span className="text-[10px] text-slate-500 block">Passing: {selectedResult.passing_marks || 40}%</span>
              </div>
              <div className="p-3 rounded-xl bg-slate-900 border border-surface-border text-center">
                <span className="text-[11px] text-slate-500 uppercase tracking-wider block">Objective Pts</span>
                <span className="text-xl font-bold font-mono text-emerald-400">
                  +{Number(selectedResult.objective_marks).toFixed(2)}
                </span>
                <span className="text-[10px] text-rose-400 block">
                  -{Number(selectedResult.negative_marks).toFixed(2)} Penalty
                </span>
              </div>
              <div className="p-3 rounded-xl bg-slate-900 border border-surface-border text-center">
                <span className="text-[11px] text-slate-500 uppercase tracking-wider block">Manual Marks</span>
                <span className="text-xl font-bold font-mono text-primary-400">
                  +{Number(selectedResult.manual_marks).toFixed(2)}
                </span>
                <span className="text-[10px] text-slate-500 block">Evaluated</span>
              </div>
            </div>

            {/* Section Breakdown Accordion */}
            {(selectedResult.section_scores || selectedResult.section_breakdown) && (
              <div className="space-y-2">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
                  <Layers className="w-3.5 h-3.5 text-primary-400" />
                  <span>Section Breakdown</span>
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {(selectedResult.section_scores || selectedResult.section_breakdown || []).map((sec, idx) => (
                    <div key={idx} className="p-3 rounded-xl bg-slate-900/60 border border-surface-border space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-white">{sec.title}</span>
                        <span className="font-mono text-cyan-300 font-bold">
                          {Number(sec.obtained_marks).toFixed(2)} / {Number(sec.max_marks).toFixed(2)}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 flex justify-between">
                        <span>Attempted: {sec.attempted_count} / {sec.questions_count}</span>
                        {sec.compulsory_count && <span>Required: {sec.compulsory_count}</span>}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Question Evaluations List */}
            <div className="space-y-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
                <BookOpen className="w-3.5 h-3.5 text-cyan-400" />
                <span>Question Evaluations ({selectedResult.evaluations?.length || 0})</span>
              </h3>
              <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                {selectedResult.evaluations.map((ev, i) => (
                  <div key={i} className="p-2.5 rounded-xl bg-slate-900/40 border border-surface-border text-xs flex items-center justify-between">
                    <div>
                      <span className="font-mono font-semibold text-slate-300">Q{i + 1} ({ev.question_type})</span>
                      <p className="text-[11px] text-slate-400 mt-0.5">{ev.scoring_reason || ev.feedback || 'Evaluated'}</p>
                    </div>
                    <div className="text-right">
                      <span className={`font-mono font-bold ${ev.marks_awarded > 0 ? 'text-emerald-400' : 'text-slate-400'}`}>
                        {Number(ev.marks_awarded).toFixed(2)}
                      </span>
                      <span className="text-slate-500 font-mono"> / {Number(ev.max_marks).toFixed(2)}</span>
                      {ev.negative_deduction > 0 && (
                        <div className="text-[10px] text-rose-400 font-mono">-{Number(ev.negative_deduction).toFixed(2)}</div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Correction Audit History */}
            {(selectedResult.corrections || selectedResult.correction_history) &&
              (selectedResult.corrections || selectedResult.correction_history || []).length > 0 && (
                <div className="space-y-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-amber-400 flex items-center gap-1.5">
                    <History className="w-3.5 h-3.5 text-amber-400" />
                    <span>Correction Audit History</span>
                  </h3>
                  <div className="space-y-2 max-h-40 overflow-y-auto pr-1">
                    {(selectedResult.corrections || selectedResult.correction_history || []).map((c, i) => (
                      <div key={i} className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/20 text-xs space-y-1">
                        <div className="flex items-center justify-between text-[11px] text-amber-300 font-semibold">
                          <span>
                            Adjusted from {Number(c.previous_score).toFixed(2)} to {Number(c.new_score).toFixed(2)} marks
                          </span>
                          <span>{new Date(c.corrected_at).toLocaleDateString()}</span>
                        </div>
                        <p className="text-[11px] text-slate-300 italic">"{c.reason}"</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}

            {/* Modal Actions */}
            <div className="pt-4 border-t border-surface-border flex items-center justify-between">
              <div className="text-[11px] text-slate-500">
                Version {selectedResult.result_version} • Calculated {new Date(selectedResult.calculated_at).toLocaleString()}
              </div>
              <div className="flex items-center gap-2">
                {!selectedResult.is_approved && (
                  <button
                    onClick={() => handleApprove(selectedResult.id)}
                    disabled={actionSubmitting}
                    className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/30"
                  >
                    Approve Result
                  </button>
                )}
                {!selectedResult.is_published && (
                  <button
                    onClick={() => handlePublish(selectedResult.id)}
                    disabled={actionSubmitting}
                    className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-cyan-600 hover:bg-cyan-500 text-white"
                  >
                    Publish to Student
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Override Score Dialog */}
      {overrideModalResult && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleSubmitOverride}
            className="max-w-md w-full glass-card rounded-2xl border border-amber-500/30 shadow-2xl p-6 space-y-4"
          >
            <div className="flex items-center justify-between pb-3 border-b border-surface-border">
              <div className="flex items-center gap-2 text-amber-400">
                <Edit3 className="w-5 h-5" />
                <h2 className="text-base font-bold text-white">Administrative Mark Override</h2>
              </div>
              <button
                type="button"
                onClick={() => setOverrideModalResult(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="text-xs text-slate-300 space-y-1">
              <div>Candidate: <strong className="text-white">{overrideModalResult.student_name}</strong></div>
              <div>Current Score: <strong className="text-cyan-300">{Number(overrideModalResult.score).toFixed(2)}</strong> / {overrideModalResult.maximum_marks}</div>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-semibold text-slate-300">New Overall Score</label>
              <input
                type="number"
                step="0.01"
                min="0"
                max={overrideModalResult.maximum_marks}
                value={newScoreInput}
                onChange={(e) => setNewScoreInput(e.target.value)}
                required
                className="w-full bg-slate-900 border border-surface-border rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-amber-500 font-mono"
              />
            </div>

            <div className="space-y-1">
              <label className="text-xs font-semibold text-slate-300">
                Documented Justification Reason <span className="text-rose-400">*</span>
              </label>
              <textarea
                rows={3}
                value={overrideReasonInput}
                onChange={(e) => setOverrideReasonInput(e.target.value)}
                required
                placeholder="Reason for mark change (e.g. Head Examiner moderation, ambiguity in question statement)..."
                className="w-full bg-slate-900 border border-surface-border rounded-xl p-3 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-amber-500"
              />
              <span className="text-[10px] text-slate-500">
                This reason will be permanently archived in the official institutional audit history.
              </span>
            </div>

            <div className="pt-3 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setOverrideModalResult(null)}
                className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-400 hover:text-white"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={actionSubmitting}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-amber-600 hover:bg-amber-500 text-slate-950 font-bold disabled:opacity-40"
              >
                Confirm Override
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Batch Action Confirmation Modal */}
      {pendingBatchAction && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="max-w-md w-full glass-card rounded-2xl border border-surface-border shadow-2xl p-6 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-surface-border">
              <h2 className="text-base font-bold text-white flex items-center gap-2">
                {pendingBatchAction === 'approve' ? (
                  <>
                    <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                    <span>Confirm Batch Approval</span>
                  </>
                ) : (
                  <>
                    <Send className="w-4 h-4 text-primary-400" />
                    <span>Confirm Batch Publication</span>
                  </>
                )}
              </h2>
              <button
                type="button"
                onClick={() => setPendingBatchAction(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2 text-xs text-slate-300">
              <p>
                Target scope:{' '}
                <strong className="text-white">
                  {quizIdFilter
                    ? mergedQuizOptions.find((q) => q.id === quizIdFilter)?.title || quizIdFilter
                    : 'All Authorized Quizzes'}
                </strong>
              </p>
              <p className="text-slate-400">
                {pendingBatchAction === 'approve'
                  ? 'This will approve all completed evaluations that do not have pending manual grading.'
                  : 'This will publish all approved examination results so students can view them.'}
              </p>
            </div>

            <div className="pt-2 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingBatchAction(null)}
                disabled={actionSubmitting}
                className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-400 hover:text-white"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleExecuteBatchAction}
                disabled={actionSubmitting}
                className={`px-4 py-2 rounded-xl text-xs font-bold text-white disabled:opacity-40 ${
                  pendingBatchAction === 'approve'
                    ? 'bg-emerald-600 hover:bg-emerald-500'
                    : 'bg-primary-600 hover:bg-primary-500'
                }`}
              >
                {actionSubmitting
                  ? 'Processing...'
                  : pendingBatchAction === 'approve'
                  ? 'Confirm Batch Approve'
                  : 'Confirm Batch Publish'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
