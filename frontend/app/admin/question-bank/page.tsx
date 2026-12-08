'use client';

import React, { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  HelpCircle,
  Plus,
  RefreshCw,
  Search,
  Filter,
  FileText,
  CheckCircle2,
  Clock,
  Archive,
  Layers,
  LayoutGrid,
  Table as TableIcon,
  Shield,
  Upload,
  Download,
  History,
  AlertTriangle,
  X,
  XCircle,
  Send,
  RotateCcw,
} from 'lucide-react';

import { useAuth } from '@/contexts/AuthContext';
import { StatCard } from '@/components/ui/StatCard';
import { ResponsiveTable, TableColumn } from '@/components/ui/ResponsiveTable';
import { LoadingSkeleton } from '@/components/ui/LoadingSkeleton';
import { ErrorState } from '@/components/ui/ErrorState';
import { ConfirmationDialog } from '@/components/ui/ConfirmationDialog';
import { PaginationControls } from '@/components/ui/PaginationControls';

import {
  QuestionListItem,
  QuestionStats,
  QuestionFilterParams,
  questionBankService,
} from '@/services/questionBankService';
import { QuestionCard } from '@/components/question-bank/QuestionCard';
import { QuestionPreviewModal } from '@/components/question-bank/QuestionPreviewModal';
import { QuestionReviewModal } from '@/components/question-bank/QuestionReviewModal';
import { BulkQuestionReviewModal } from '@/components/question-bank/BulkQuestionReviewModal';
import { QuestionVersionHistoryModal } from '@/components/question-bank/QuestionVersionHistoryModal';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { invalidateAdminCache } from '@/lib/adminFetchCache';

export default function UserAdminQuestionBankPage() {
  const { user, token, isAuthenticated, hasPermission, isLoading: authLoading } = useAuth();
  const router = useRouter();

  // Permissions
  const canCreate = hasPermission('question.create');
  const canEdit = hasPermission('question.edit');
  const canDelete = hasPermission('question.delete');
  const canArchive = hasPermission('question.archive');
  const canReview = hasPermission('question.review') || hasPermission('question.approve');
  const canApprove = hasPermission('question.approve');
  const canViewAnswer = hasPermission('question.answer.view');

  // Data States
  const [questions, setQuestions] = useState<QuestionListItem[]>([]);
  const [totalQuestions, setTotalQuestions] = useState(0);
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(20);
  const [stats, setStats] = useState<QuestionStats | null>(null);
  const [initialLoading, setInitialLoading] = useState(true);
  const [isSyncing, setIsSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Filters State
  const [searchInput, setSearchInput] = useState('');
  const [selectedStatus, setSelectedStatus] = useState<string>('all');
  const [selectedDifficulty, setSelectedDifficulty] = useState<string>('all');
  const [selectedType, setSelectedType] = useState<string>('all');
  const [viewMode, setViewMode] = useState<'grid' | 'table'>('grid');
  const debouncedFilters = useDebouncedValue(
    {
      search: searchInput,
      status: selectedStatus,
      difficulty: selectedDifficulty,
      type: selectedType,
    },
    350
  );

  // Auto-dismiss toast
  useEffect(() => {
    if (toastMessage) {
      const timer = setTimeout(() => setToastMessage(null), 4000);
      return () => clearTimeout(timer);
    }
  }, [toastMessage]);

  // Modals & Bulk Selection State
  const [selectedQuestionIds, setSelectedQuestionIds] = useState<Set<string>>(new Set());
  const [bulkModalAction, setBulkModalAction] = useState<'submit' | 'approve' | 'reject' | 'resubmit' | null>(null);
  const [previewQuestionId, setPreviewQuestionId] = useState<string | null>(null);
  const [reviewQuestion, setReviewQuestion] = useState<QuestionListItem | null>(null);
  const [historyQuestionId, setHistoryQuestionId] = useState<string | null>(null);
  const [questionToDelete, setQuestionToDelete] = useState<QuestionListItem | null>(null);
  const [deleteLoading, setDeleteLoading] = useState(false);

  const toggleSelectQuestion = (q: QuestionListItem) => {
    setSelectedQuestionIds((prev) => {
      const next = new Set(prev);
      if (next.has(q.id)) {
        next.delete(q.id);
      } else {
        next.add(q.id);
      }
      return next;
    });
  };

  const selectAllVisible = () => {
    const visibleIds = (Array.isArray(questions) ? questions : []).map((q) => q.id);
    setSelectedQuestionIds(new Set(visibleIds));
  };

  const deselectAll = () => {
    setSelectedQuestionIds(new Set());
  };

  // Asynchronous Question & Stats Fetcher (non-blocking)
  const fetchData = useCallback(
    async (isInitial = false) => {
      if (!token) return;
      if (isInitial) {
        setInitialLoading(true);
      } else {
        setIsSyncing(true);
      }
      setError(null);
      try {
        const filterParams: QuestionFilterParams = {};
        if (debouncedFilters.search.trim()) filterParams.search = debouncedFilters.search.trim();
        if (debouncedFilters.status !== 'all') filterParams.status = debouncedFilters.status;
        if (debouncedFilters.difficulty !== 'all') filterParams.difficulty = debouncedFilters.difficulty;
        if (debouncedFilters.type !== 'all') filterParams.question_type = debouncedFilters.type;
        filterParams.page = page;
        filterParams.limit = limit;

        const [questionPage, sData] = await Promise.all([
          questionBankService.getQuestionsPage(filterParams, token),
          questionBankService.getStats(token),
        ]);

        setQuestions(questionPage.items);
        setTotalQuestions(questionPage.total);
        setStats(sData);
      } catch (err: any) {
        setError(err.message || 'Failed to load question bank data.');
      } finally {
        if (isInitial) setInitialLoading(false);
        setIsSyncing(false);
      }
    },
    [token, debouncedFilters.search, debouncedFilters.status, debouncedFilters.difficulty, debouncedFilters.type, page, limit]
  );

  useEffect(() => {
    if (!authLoading && !isAuthenticated) {
      router.push('/login');
      return;
    }
    if (token) {
      fetchData(questions.length === 0);
    }
  }, [authLoading, isAuthenticated, token, fetchData, router]);

  useEffect(() => {
    const lastPage = Math.max(1, Math.ceil(totalQuestions / limit));
    if (page > lastPage) setPage(lastPage);
  }, [page, limit, totalQuestions]);

  // Optimistic & Non-blocking Handlers
  async function handleDuplicate(q: QuestionListItem) {
    if (!token || !canCreate) return;
    setIsSyncing(true);
    try {
      await questionBankService.duplicateQuestion(q.id, token);
      setToastMessage({ type: 'success', text: `Question "${q.title || 'Untitled'}" duplicated successfully.` });
      await fetchData(false);
    } catch (err: any) {
      setToastMessage({ type: 'error', text: `Duplicate failed: ${err.message}` });
      setIsSyncing(false);
    }
  }

  async function handleArchive(q: QuestionListItem) {
    if (!token || !canArchive) return;
    const prev = [...questions];
    // Optimistic status update
    setQuestions((current) =>
      current.map((item) => (item.id === q.id ? { ...item, status: 'archived' } : item))
    );
    try {
      await questionBankService.archiveQuestion(q.id, token);
      setToastMessage({ type: 'success', text: 'Question moved to archive.' });
      questionBankService.getStats(token).then(setStats).catch(() => {});
    } catch (err: any) {
      setQuestions(prev); // Revert on failure
      setToastMessage({ type: 'error', text: `Archive failed: ${err.message}` });
    }
  }

  async function handleRestore(q: QuestionListItem) {
    if (!token || !canArchive) return;
    const prev = [...questions];
    // Optimistic status update
    setQuestions((current) =>
      current.map((item) => (item.id === q.id ? { ...item, status: 'draft' } : item))
    );
    try {
      await questionBankService.restoreQuestion(q.id, token);
      setToastMessage({ type: 'success', text: 'Question restored to drafts.' });
      questionBankService.getStats(token).then(setStats).catch(() => {});
    } catch (err: any) {
      setQuestions(prev); // Revert on failure
      setToastMessage({ type: 'error', text: `Restore failed: ${err.message}` });
    }
  }

  async function handleConfirmDelete() {
    if (!token || !questionToDelete || !canDelete) return;
    setDeleteLoading(true);
    const targetId = questionToDelete.id;
    const prev = [...questions];
    // Optimistic removal
    setQuestions((current) => current.filter((item) => item.id !== targetId));
    setQuestionToDelete(null);

    try {
      await questionBankService.deleteQuestion(targetId, token);
      setTotalQuestions((current) => Math.max(0, current - 1));
      setToastMessage({ type: 'success', text: 'Question permanently deleted.' });
      questionBankService.getStats(token).then(setStats).catch(() => {});
    } catch (err: any) {
      if (err.status === 404 || err.message?.includes('not found') || err.message?.includes('404')) {
        setTotalQuestions((current) => Math.max(0, current - 1));
        setToastMessage({ type: 'success', text: 'Question was already removed.' });
        questionBankService.getStats(token).then(setStats).catch(() => {});
      } else {
        setQuestions(prev); // Revert on failure
        setToastMessage({ type: 'error', text: `Delete rejected: ${err.message}` });
      }
    } finally {
      setDeleteLoading(false);
    }
  }

  const tableColumns: TableColumn<QuestionListItem>[] = [
    {
      key: 'select',
      header: (
        <div className="flex items-center justify-center">
          <input
            type="checkbox"
            checked={
              questions.length > 0 &&
              questions.every((q) => selectedQuestionIds.has(q.id))
            }
            ref={(el) => {
              if (el) {
                const someSelected = questions.some((q) => selectedQuestionIds.has(q.id));
                const allSelected = questions.length > 0 && questions.every((q) => selectedQuestionIds.has(q.id));
                el.indeterminate = someSelected && !allSelected;
              }
            }}
            onChange={(e) => {
              if (e.target.checked) {
                selectAllVisible();
              } else {
                deselectAll();
              }
            }}
            className="w-4 h-4 rounded border-slate-700 bg-slate-900/80 text-primary-600 focus:ring-primary-500/30 cursor-pointer"
            title="Select All Visible Questions"
          />
        </div>
      ),
      className: 'w-10 text-center',
      render: (q) => (
        <div className="flex items-center justify-center">
          <input
            type="checkbox"
            checked={selectedQuestionIds.has(q.id)}
            onChange={() => toggleSelectQuestion(q)}
            className="w-4 h-4 rounded border-slate-700 bg-slate-900/80 text-primary-600 focus:ring-primary-500/30 cursor-pointer"
            title={`Select ${q.title || 'Question'}`}
          />
        </div>
      ),
    },
    {
      key: 'title',
      header: 'Question',
      render: (q) => (
        <div className="space-y-1 max-w-md">
          <div className="font-semibold text-slate-100 line-clamp-1">{q.title || 'Untitled'}</div>
          <div className="text-xs text-slate-400 line-clamp-2">{q.question_text}</div>
          <div className="text-[11px] text-slate-500 flex items-center gap-1.5 pt-0.5">
            <span>{q.subject_name || 'Subject'}</span>
            <span>&rsaquo;</span>
            <span className="text-primary-400">{q.topic_name || 'Topic'}</span>
          </div>
        </div>
      ),
    },
    {
      key: 'type',
      header: 'Type & Difficulty',
      render: (q) => (
        <div className="space-y-1">
          <span className="inline-block px-2 py-0.5 rounded text-[10px] font-semibold bg-slate-800 text-slate-200 border border-slate-700 uppercase">
            {q.question_type.replace('_', ' ')}
          </span>
          <div>
            <span
              className={`inline-block px-2 py-0.5 rounded text-[10px] font-medium border ${
                q.difficulty === 'easy'
                  ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
                  : q.difficulty === 'medium'
                  ? 'bg-amber-500/10 text-amber-400 border-amber-500/20'
                  : 'bg-rose-500/10 text-rose-400 border-rose-500/20'
              }`}
            >
              {q.difficulty.toUpperCase()}
            </span>
          </div>
        </div>
      ),
    },
    {
      key: 'marks',
      header: 'Marks',
      render: (q) => (
        <div className="text-xs font-semibold text-slate-200">
          +{q.default_marks} <span className="text-slate-500">(-{q.default_negative_marks})</span>
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (q) => (
        <span
          className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase tracking-wider border ${
            q.status === 'approved'
              ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
              : q.status === 'pending_review'
              ? 'bg-amber-500/15 text-amber-400 border-amber-500/30'
              : q.status === 'archived'
              ? 'bg-purple-500/15 text-purple-400 border-purple-500/30'
              : 'bg-slate-700/40 text-slate-300 border-slate-600'
          }`}
        >
          {q.status.replace('_', ' ')}
        </span>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      render: (q) => (
        <div className="flex items-center gap-1.5">
          <button
            onClick={() => setPreviewQuestionId(q.id)}
            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 hover:text-white"
          >
            Preview
          </button>
          {canReview && (
            <button
              onClick={() => setReviewQuestion(q)}
              className="p-1.5 rounded-lg bg-amber-500/10 hover:bg-amber-500/20 text-xs text-amber-400"
            >
              Review
            </button>
          )}
          <button
            onClick={() => setHistoryQuestionId(q.id)}
            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 hover:text-white"
          >
            History
          </button>
          {canEdit && q.status !== 'archived' && (
            <Link
              href={`/admin/question-bank/${q.id}/edit`}
              className="p-1.5 rounded-lg bg-blue-500/10 hover:bg-blue-500/20 text-xs text-blue-400"
            >
              Edit
            </Link>
          )}
          {canDelete && (
            <button
              onClick={() => setQuestionToDelete(q)}
              className="p-1.5 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 text-xs text-rose-400"
            >
              Delete
            </button>
          )}
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-6 max-w-7xl mx-auto w-full pb-16">
      {/* Notifications Toast */}
      {toastMessage && (
        <div
          className={`fixed bottom-5 right-5 z-50 flex items-center gap-2.5 px-4 py-3 rounded-xl border text-xs font-medium shadow-xl backdrop-blur-md transition-all animate-in fade-in slide-in-from-bottom-2 ${
            toastMessage.type === 'success'
              ? 'bg-emerald-950/90 border-emerald-500/40 text-emerald-200'
              : 'bg-rose-950/90 border-rose-500/40 text-rose-200'
          }`}
        >
          {toastMessage.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
          )}
          <span>{toastMessage.text}</span>
          <button
            onClick={() => setToastMessage(null)}
            className="p-1 text-slate-400 hover:text-white transition-colors"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-blue-500/20 text-blue-300 border border-blue-500/30">
              User Admin
            </span>
            <span className="text-xs text-slate-400">Scoped Academic Question Bank</span>
          </div>
          <h1 className="text-2xl font-black text-white tracking-tight mt-1 flex items-center gap-2.5">
            <span>Question Bank Management</span>
            {isSyncing && (
              <span className="flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-mono bg-brand-500/10 text-brand-400 border border-brand-500/20 animate-pulse font-normal">
                <RefreshCw className="w-3 h-3 animate-spin" />
                <span>Syncing</span>
              </span>
            )}
          </h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Manage examination questions within your authorized academic curriculum and subject assignments.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Link
            href="/admin/question-bank/bulk-import"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-semibold transition"
          >
            <Upload className="w-3.5 h-3.5 text-brand-400" />
            <span>Import</span>
          </Link>
          <Link
            href="/admin/question-bank/bulk-export"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-semibold transition"
          >
            <Download className="w-3.5 h-3.5 text-indigo-400" />
            <span>Export</span>
          </Link>
          <Link
            href="/admin/question-bank/import-history"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-400 hover:text-slate-200 text-xs font-semibold transition"
            title="Import History"
          >
            <History className="w-3.5 h-3.5 text-purple-400" />
          </Link>
          <button
            onClick={() => {
              invalidateAdminCache('/questions');
              fetchData(false);
            }}
            disabled={isSyncing}
            className="p-2 rounded-xl bg-surface-elevated border border-surface-border text-slate-300 hover:text-white transition-colors disabled:opacity-60"
            title="Refresh Questions Asynchronously"
          >
            <RefreshCw className={`w-4 h-4 ${isSyncing ? 'animate-spin text-brand-400' : ''}`} />
          </button>
          {canCreate && (
            <Link
              href="/admin/question-bank/create"
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-primary-600 hover:bg-primary-500 text-white text-xs font-semibold transition-all shadow-md shadow-primary-500/20"
            >
              <Plus className="w-4 h-4" />
              <span>Create Question</span>
            </Link>
          )}
        </div>
      </div>

      {/* Stats Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <StatCard
          title="Total Questions"
          value={stats?.total_questions ?? 0}
          icon={HelpCircle}
          subtitle="In your authorized scope"
        />
        <StatCard
          title="Drafts"
          value={stats?.draft ?? 0}
          icon={FileText}
          subtitle="Authored by you"
        />
        <StatCard
          title="Pending Review"
          value={stats?.pending_review ?? 0}
          icon={Clock}
          subtitle="In review"
        />
        <StatCard
          title="Approved"
          value={stats?.approved ?? 0}
          icon={CheckCircle2}
          subtitle="Ready for inclusion"
        />
        <StatCard
          title="Archived"
          value={stats?.archived ?? 0}
          icon={Archive}
          subtitle="Archived items"
        />
      </div>

      {/* Filter and Control Toolbar */}
      <div className="p-4 rounded-2xl bg-surface-elevated border border-surface-border space-y-3">
        <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => {
                setSearchInput(e.target.value);
                setPage(1);
              }}
              placeholder="Search by title, prompt text, or tag (async live search)..."
              className="w-full pl-10 pr-4 py-2 rounded-xl bg-slate-900 border border-surface-border text-xs text-white placeholder-slate-500 focus:outline-none focus:border-primary-500"
            />
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <select
              value={selectedStatus}
              onChange={(e) => {
                setSelectedStatus(e.target.value);
                setPage(1);
              }}
              className="px-3 py-2 rounded-xl bg-slate-900 border border-surface-border text-xs text-slate-300 focus:outline-none focus:border-primary-500"
            >
              <option value="all">All Statuses</option>
              <option value="draft">Draft</option>
              <option value="pending_review">Pending Review</option>
              <option value="approved">Approved</option>
              <option value="archived">Archived</option>
            </select>

            <select
              value={selectedDifficulty}
              onChange={(e) => {
                setSelectedDifficulty(e.target.value);
                setPage(1);
              }}
              className="px-3 py-2 rounded-xl bg-slate-900 border border-surface-border text-xs text-slate-300 focus:outline-none focus:border-primary-500"
            >
              <option value="all">All Difficulties</option>
              <option value="easy">Easy</option>
              <option value="medium">Medium</option>
              <option value="hard">Hard</option>
            </select>

            <select
              value={selectedType}
              onChange={(e) => {
                setSelectedType(e.target.value);
                setPage(1);
              }}
              className="px-3 py-2 rounded-xl bg-slate-900 border border-surface-border text-xs text-slate-300 focus:outline-none focus:border-primary-500"
            >
              <option value="all">All Types</option>
              <option value="single_choice">Single Choice</option>
              <option value="multiple_choice">Multiple Choice</option>
              <option value="true_false">True / False</option>
              <option value="short_answer">Short Answer</option>
            </select>

            <div className="flex items-center rounded-xl bg-slate-900 p-1 border border-surface-border">
              <button
                type="button"
                onClick={() => setViewMode('grid')}
                className={`p-1.5 rounded-lg transition-colors ${
                  viewMode === 'grid' ? 'bg-primary-600 text-white' : 'text-slate-400 hover:text-white'
                }`}
                title="Grid Cards"
              >
                <LayoutGrid className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setViewMode('table')}
                className={`p-1.5 rounded-lg transition-colors ${
                  viewMode === 'table' ? 'bg-primary-600 text-white' : 'text-slate-400 hover:text-white'
                }`}
                title="Table View"
              >
                <TableIcon className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Main List - Asynchronous with Non-Blocking Revalidation */}
      {initialLoading && questions.length === 0 ? (
        <LoadingSkeleton />
      ) : error && questions.length === 0 ? (
        <ErrorState message={error} onRetry={() => fetchData(true)} />
      ) : !Array.isArray(questions) || questions.length === 0 ? (
        <div className="text-center py-16 p-8 rounded-2xl bg-surface-elevated border border-surface-border space-y-3">
          <HelpCircle className="w-12 h-12 text-slate-600 mx-auto" />
          <h3 className="text-base font-semibold text-slate-200">No Questions Found</h3>
          <p className="text-xs text-slate-400 max-w-sm mx-auto">
            No questions found in your academic scope matching the current filters.
          </p>
          {canCreate && (
            <Link
              href="/admin/question-bank/create"
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-primary-600 hover:bg-primary-500 text-white text-xs font-semibold"
            >
              <Plus className="w-4 h-4" />
              <span>Create Question</span>
            </Link>
          )}
        </div>
      ) : viewMode === 'table' ? (
        <ResponsiveTable
          columns={tableColumns}
          data={Array.isArray(questions) ? questions : []}
          keyExtractor={(q) => q.id}
          mobileCardRender={(q) => (
            <QuestionCard
              question={q}
              basePath="/admin/question-bank"
              onPreview={(item) => setPreviewQuestionId(item.id)}
              onReview={(item) => setReviewQuestion(item)}
              onHistory={(item) => setHistoryQuestionId(item.id)}
              onDuplicate={handleDuplicate}
              onArchive={handleArchive}
              onRestore={handleRestore}
              onDelete={(item) => setQuestionToDelete(item)}
              canEdit={canEdit}
              canDelete={canDelete}
              canReview={canReview}
              isSelected={selectedQuestionIds.has(q.id)}
              onToggleSelect={toggleSelectQuestion}
            />
          )}
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {(Array.isArray(questions) ? questions : []).map((q) => (
            <QuestionCard
              key={q.id}
              question={q}
              basePath="/admin/question-bank"
              onPreview={(item) => setPreviewQuestionId(item.id)}
              onReview={(item) => setReviewQuestion(item)}
              onHistory={(item) => setHistoryQuestionId(item.id)}
              onDuplicate={handleDuplicate}
              onArchive={handleArchive}
              onRestore={handleRestore}
              onDelete={(item) => setQuestionToDelete(item)}
              canEdit={canEdit}
              canDelete={canDelete}
              canReview={canReview}
              isSelected={selectedQuestionIds.has(q.id)}
              onToggleSelect={toggleSelectQuestion}
            />
          ))}
        </div>
      )}

      {totalQuestions > 0 && (
        <PaginationControls
          page={page}
          limit={limit}
          total={totalQuestions}
          onPageChange={setPage}
          onLimitChange={(newLimit) => {
            setLimit(newLimit);
            setPage(1);
          }}
        />
      )}

      {/* Floating Bulk Action Bar */}
      {selectedQuestionIds.size > 0 && (
        <div className="fixed bottom-6 inset-x-0 z-40 flex justify-center px-4 animate-in slide-in-from-bottom-5 duration-200">
          <div className="flex flex-wrap items-center gap-3 px-5 py-3 rounded-2xl bg-surface-base/95 backdrop-blur-md border border-primary-500/40 shadow-2xl shadow-black/60 max-w-4xl text-xs">
            <div className="flex items-center gap-2 pr-3 border-r border-surface-border">
              <span className="flex items-center justify-center w-6 h-6 rounded-full bg-primary-500/20 text-primary-300 font-bold text-xs">
                {selectedQuestionIds.size}
              </span>
              <span className="font-semibold text-white">Selected</span>
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              {canReview && (
                <button
                  type="button"
                  onClick={() => setBulkModalAction('submit')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-primary-600 hover:bg-primary-500 text-white font-medium shadow-sm transition-all"
                  title="Submit selected questions for review"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>Submit</span>
                </button>
              )}
              {canReview && (
                <button
                  type="button"
                  onClick={() => setBulkModalAction('resubmit')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-500 text-white font-medium shadow-sm transition-all"
                  title="Re-Submit selected questions for evaluation"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Re-Submit</span>
                </button>
              )}
              {canApprove && (
                <button
                  type="button"
                  onClick={() => setBulkModalAction('approve')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-medium shadow-sm transition-all"
                  title="Approve selected questions"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Approve</span>
                </button>
              )}
              {canReview && (
                <button
                  type="button"
                  onClick={() => setBulkModalAction('reject')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-medium shadow-sm transition-all"
                  title="Reject selected questions back to draft"
                >
                  <XCircle className="w-3.5 h-3.5" />
                  <span>Reject</span>
                </button>
              )}
            </div>

            <div className="flex items-center gap-2 ml-auto pl-2">
              <button
                type="button"
                onClick={selectAllVisible}
                className="text-slate-400 hover:text-slate-200 transition-colors"
              >
                Select All ({questions.length})
              </button>
              <span className="text-slate-600">•</span>
              <button
                type="button"
                onClick={deselectAll}
                className="text-slate-400 hover:text-rose-400 transition-colors"
              >
                Deselect
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bulk Review Workflow Modal */}
      {bulkModalAction && (
        <BulkQuestionReviewModal
          questionIds={Array.from(selectedQuestionIds)}
          questions={questions}
          initialAction={bulkModalAction}
          isOpen={!!bulkModalAction}
          onClose={() => setBulkModalAction(null)}
          onSuccess={(res) => {
            fetchData(false);
            setSelectedQuestionIds((current) => {
              const remaining = new Set(current);
              res.successful_ids.forEach((id) => remaining.delete(id));
              return remaining;
            });
          }}
          token={token || ''}
          canApprove={canApprove}
          canReview={canReview}
        />
      )}

      {/* Preview Modal */}
      {previewQuestionId && (
        <QuestionPreviewModal
          questionId={previewQuestionId}
          isOpen={!!previewQuestionId}
          onClose={() => setPreviewQuestionId(null)}
          token={token}
          canViewAnswerKey={canViewAnswer}
        />
      )}

      {/* Review Modal */}
      {reviewQuestion && (
        <QuestionReviewModal
          question={reviewQuestion}
          isOpen={!!reviewQuestion}
          onClose={() => setReviewQuestion(null)}
          onSuccess={() => fetchData(false)}
          token={token || ''}
          isSuperAdmin={false}
        />
      )}

      {/* Version History Modal */}
      {historyQuestionId && (
        <QuestionVersionHistoryModal
          questionId={historyQuestionId}
          isOpen={!!historyQuestionId}
          onClose={() => setHistoryQuestionId(null)}
          token={token || ''}
        />
      )}

      {/* Delete Confirmation Dialog */}
      <ConfirmationDialog
        isOpen={!!questionToDelete}
        title="Delete Question"
        message={`Are you sure you want to permanently delete "${questionToDelete?.title || 'this question'}"? This action cannot be undone.`}
        confirmLabel={deleteLoading ? 'Deleting...' : 'Delete Permanently'}
        onConfirm={handleConfirmDelete}
        onCancel={() => setQuestionToDelete(null)}
        variant="danger"
      />
    </div>
  );
}
