import { Institution, Subject, Topic, Unit, Chapter, Semester } from './academicService';
import { cachedAdminFetchJson, invalidateAdminCache } from '@/lib/adminFetchCache';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000/api/v1';

export type QuestionType = 'single_choice' | 'multiple_choice' | 'true_false' | 'short_answer' | 'numerical';
export type QuestionDifficulty = 'easy' | 'medium' | 'hard';
export type QuestionStatus = 'draft' | 'pending_review' | 'approved' | 'archived';

export interface QuestionOption {
  id: string;
  option_text: string;
  option_image_path?: string | null;
  option_order: number;
  is_correct?: boolean; // Only present if authorized with answer key
}

export interface QuestionTag {
  id: string;
  tag_name: string;
  description?: string | null;
}

export interface QuestionAttachment {
  id: string;
  question_id: string;
  file_name: string;
  file_path: string;
  file_type: string;
  file_size_bytes: number;
  is_student_visible: boolean;
  created_at: string;
}

export interface QuestionReview {
  id: string;
  question_id: string;
  reviewer_id?: string | null;
  reviewer_name?: string | null;
  action: 'submitted' | 'approved' | 'rejected';
  comments?: string | null;
  created_at: string;
}

export interface QuestionVersion {
  id: string;
  version_number: number;
  question_snapshot: Record<string, any>;
  change_summary?: string | null;
  changed_by?: string | null;
  changed_by_name?: string | null;
  created_at: string;
}

export interface BulkQuestionActionResult {
  total_requested: number;
  successful_count: number;
  failed_count: number;
  action: string;
  successful_ids: string[];
  failed_items: Array<{ id: string; error: string }>;
  message: string;
}

export interface ShortAnswerConfig {
  accepted_answers: string[];
  case_sensitive?: boolean;
  match_mode?: 'exact' | 'trimmed' | 'normalized';
}

export interface QuestionListItem {
  id: string;
  title?: string | null;
  question_text: string;
  question_type: QuestionType;
  difficulty: QuestionDifficulty;
  default_marks: number;
  default_negative_marks: number;
  status: QuestionStatus;
  is_mathematical: boolean;
  code_language?: string | null;
  topic_id: string;
  topic_name?: string | null;
  chapter_id?: string | null;
  chapter_name?: string | null;
  unit_id?: string | null;
  unit_name?: string | null;
  subject_id?: string | null;
  subject_name?: string | null;
  institution_id?: string | null;
  institution_name?: string | null;
  semester_id?: string | null;
  semester_name?: string | null;
  curriculum_id?: string | null;
  created_by?: string | null;
  created_by_name?: string | null;
  created_at: string;
  updated_at: string;
  options_count: number;
  tags: string[];
}

export interface QuestionDetail extends QuestionListItem {
  options: QuestionOption[];
  attachments: QuestionAttachment[];
  explanation?: string | null;
  short_answer_config?: ShortAnswerConfig | null;
  rejection_reason?: string | null;
  approved_by?: string | null;
  approved_by_name?: string | null;
  approved_at?: string | null;
  archived_at?: string | null;
  reviews?: QuestionReview[];
}

export interface QuestionStats {
  total_questions: number;
  draft: number;
  pending_review: number;
  approved: number;
  archived: number;
  by_type: Record<string, number>;
  by_difficulty: Record<string, number>;
}

export interface QuestionFilterParams {
  topic_id?: string;
  subject_id?: string;
  unit_id?: string;
  chapter_id?: string;
  semester_id?: string;
  institution_id?: string;
  status?: string;
  difficulty?: string;
  question_type?: string;
  search?: string;
  tag?: string;
  page?: number;
  limit?: number;
  skip?: number;
}

export interface QuestionPageResult {
  items: QuestionListItem[];
  total: number;
  page: number;
  limit: number;
  pages: number;
}

export interface QuestionCreatePayload {
  title?: string;
  topic_id: string;
  chapter_id?: string;
  unit_id?: string;
  subject_id?: string;
  semester_id?: string;
  institution_id?: string;
  curriculum_id?: string;
  question_text: string;
  question_type: QuestionType;
  difficulty?: QuestionDifficulty;
  default_marks?: number;
  default_negative_marks?: number;
  explanation?: string;
  short_answer_config?: ShortAnswerConfig;
  is_mathematical?: boolean;
  code_language?: string;
  options?: Array<{
    option_text: string;
    option_image_path?: string;
    option_order?: number;
    is_correct: boolean;
  }>;
  tag_names?: string[];
}

export interface QuestionUpdatePayload {
  title?: string;
  topic_id?: string;
  chapter_id?: string;
  unit_id?: string;
  subject_id?: string;
  semester_id?: string;
  institution_id?: string;
  curriculum_id?: string;
  question_text?: string;
  question_type?: QuestionType;
  difficulty?: QuestionDifficulty;
  default_marks?: number;
  default_negative_marks?: number;
  explanation?: string;
  short_answer_config?: ShortAnswerConfig;
  is_mathematical?: boolean;
  code_language?: string;
  options?: Array<{
    option_text: string;
    option_image_path?: string;
    option_order?: number;
    is_correct: boolean;
  }>;
  tag_names?: string[];
  change_summary?: string;
}

async function fetchWithAuth<T>(
  endpoint: string,
  token?: string | null,
  options: RequestInit = {}
): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (!headers.has('Content-Type') && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const method = (options.method || 'GET').toUpperCase();
  const fullUrl = `${API_BASE}${endpoint}`;

  if (method === 'GET' && !options.signal) {
    const isStaticLookup =
      endpoint.startsWith('/questions/stats') || endpoint.startsWith('/questions/tags');
    const isQuestionList =
      endpoint === '/questions' || endpoint.startsWith('/questions?');
    if (isStaticLookup || isQuestionList) {
      return cachedAdminFetchJson<T>(fullUrl, {
        headers,
        ttlMs: isStaticLookup ? 180_000 : 120_000,
      });
    }
  }

  const res = await fetch(fullUrl, {
    ...options,
    headers,
  });

  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    const message = errorData.error?.message || errorData.detail || `Request failed with status ${res.status}`;
    const err: any = new Error(message);
    err.status = res.status;
    err.payload = errorData;
    throw err;
  }

  if (method !== 'GET') {
    invalidateAdminCache('/questions');
    invalidateAdminCache('/dashboard');
    invalidateAdminCache('/analytics');
  }

  if (res.status === 204) {
    return null as unknown as T;
  }

  const text = await res.text();
  return text ? JSON.parse(text) : (null as unknown as T);
}

export const questionBankService = {
  // Query questions
  getQuestionsPage: async (params: QuestionFilterParams = {}, token?: string | null): Promise<QuestionPageResult> => {
    const searchParams = new URLSearchParams();
    const limit = params.limit ?? 20;
    const page = params.page ?? (params.skip !== undefined ? Math.floor(params.skip / limit) + 1 : 1);
    Object.entries(params).forEach(([key, val]) => {
      if (key === 'skip') return;
      if (val !== undefined && val !== null && val !== '') {
        searchParams.append(key, String(val));
      }
    });
    searchParams.set('page', String(page));
    searchParams.set('limit', String(limit));
    const qs = searchParams.toString();
    const res = await fetchWithAuth<any>(`/questions${qs ? `?${qs}` : ''}`, token);
    const payload = res?.data ?? res;
    const items = Array.isArray(payload?.items)
      ? payload.items
      : Array.isArray(payload)
        ? payload
        : Array.isArray(res)
          ? res
          : [];
    const total = Number(payload?.total ?? items.length);
    const currentPage = Number(payload?.page ?? page);
    const currentLimit = Number(payload?.limit ?? limit);
    return {
      items,
      total,
      page: currentPage,
      limit: currentLimit,
      pages: Number(payload?.pages ?? Math.ceil(total / currentLimit)),
    };
  },

  getQuestions: async (params: QuestionFilterParams = {}, token?: string | null): Promise<QuestionListItem[]> => {
    const result = await questionBankService.getQuestionsPage(params, token);
    return result.items;
  },

  // Stats
  getStats: async (token?: string | null): Promise<QuestionStats> => {
    const raw: any = await fetchWithAuth<any>('/questions/stats', token);
    const data = raw?.data || raw || {};
    return {
      total_questions: data.total_questions ?? 0,
      draft: data.draft_questions ?? data.draft ?? 0,
      pending_review: data.pending_review_questions ?? data.pending_review ?? 0,
      approved: data.approved_questions ?? data.approved ?? 0,
      archived: data.archived_questions ?? data.archived ?? 0,
      by_type: {
        single_choice: data.single_choice_count ?? data.by_type?.single_choice ?? 0,
        multiple_choice: data.multiple_choice_count ?? data.by_type?.multiple_choice ?? 0,
        true_false: data.true_false_count ?? data.by_type?.true_false ?? 0,
        short_answer: data.short_answer_count ?? data.by_type?.short_answer ?? 0,
      },
      by_difficulty: {
        easy: data.easy_count ?? data.by_difficulty?.easy ?? 0,
        medium: data.medium_count ?? data.by_difficulty?.medium ?? 0,
        hard: data.hard_count ?? data.by_difficulty?.hard ?? 0,
      },
    };
  },

  // Single Question detail (includes answers if authorized)
  getQuestion: async (id: string, token?: string | null): Promise<QuestionDetail> => {
    const res: any = await fetchWithAuth<any>(`/questions/${id}`, token);
    return res?.data ?? res;
  },

  // Student-safe preview (never leaks answers/explanations)
  getPreview: async (id: string, token?: string | null): Promise<QuestionDetail> => {
    const res: any = await fetchWithAuth<any>(`/questions/${id}/preview`, token);
    return res?.data ?? res;
  },

  // Explicit Administrative Answer Key
  getAnswerKey: async (id: string, token: string) => {
    const res: any = await fetchWithAuth<any>(`/questions/${id}/answer-key`, token);
    const data = res?.data ?? res;
    return {
      question_id: data.question_id,
      question_type: data.question_type,
      explanation: data.explanation,
      options: data.options || data.all_options || data.correct_options || [],
      short_answer_config: data.short_answer_config,
    };
  },

  // Create
  createQuestion: async (payload: QuestionCreatePayload, token: string): Promise<QuestionDetail> => {
    const res: any = await fetchWithAuth<any>('/questions', token, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return res?.data ?? res;
  },

  // Update
  updateQuestion: async (id: string, payload: QuestionUpdatePayload, token: string): Promise<QuestionDetail> => {
    const res: any = await fetchWithAuth<any>(`/questions/${id}`, token, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    return res?.data ?? res;
  },

  // Delete
  deleteQuestion: (id: string, token: string) =>
    fetchWithAuth<void>(`/questions/${id}`, token, {
      method: 'DELETE',
    }),

  // Duplicate
  duplicateQuestion: (id: string, token: string) =>
    fetchWithAuth<{ success: boolean; message: string; data: { id: string; title: string } }>(
      `/questions/${id}/duplicate`,
      token,
      { method: 'POST' }
    ),

  // Archive & Restore
  archiveQuestion: (id: string, token: string) =>
    fetchWithAuth<{ success: boolean; message: string }>(`/questions/${id}/archive`, token, {
      method: 'POST',
    }),

  restoreQuestion: (id: string, token: string) =>
    fetchWithAuth<{ success: boolean; message: string }>(`/questions/${id}/restore`, token, {
      method: 'POST',
    }),

  // Review Workflow
  submitForReview: (id: string, comments?: string, token?: string) =>
    fetchWithAuth<{ success: boolean; message: string; data: { id: string; status: string } }>(
      `/questions/${id}/submit-review`,
      token,
      {
        method: 'POST',
        body: JSON.stringify({ comments }),
      }
    ),

  approveQuestion: (id: string, comments?: string, token?: string) =>
    fetchWithAuth<{ success: boolean; message: string; data: { id: string; status: string } }>(
      `/questions/${id}/approve`,
      token,
      {
        method: 'POST',
        body: JSON.stringify({ comments }),
      }
    ),

  rejectQuestion: (id: string, comments: string, token: string) =>
    fetchWithAuth<{ success: boolean; message: string; data: { id: string; status: string } }>(
      `/questions/${id}/reject`,
      token,
      {
        method: 'POST',
        body: JSON.stringify({ comments }),
      }
    ),

  // Bulk Review Workflow
  bulkWorkflowAction: (
    questionIds: string[],
    action: 'submit' | 'approve' | 'reject' | 'resubmit',
    comments?: string,
    token?: string
  ) =>
    fetchWithAuth<BulkQuestionActionResult>('/questions/bulk-workflow', token, {
      method: 'POST',
      body: JSON.stringify({
        question_ids: questionIds,
        action,
        comments,
      }),
    }),

  bulkSubmitForReview: (questionIds: string[], comments?: string, token?: string) =>
    fetchWithAuth<BulkQuestionActionResult>('/questions/bulk-submit', token, {
      method: 'POST',
      body: JSON.stringify({ question_ids: questionIds, action: 'submit', comments }),
    }),

  bulkApproveQuestions: (questionIds: string[], comments?: string, token?: string) =>
    fetchWithAuth<BulkQuestionActionResult>('/questions/bulk-approve', token, {
      method: 'POST',
      body: JSON.stringify({ question_ids: questionIds, action: 'approve', comments }),
    }),

  bulkRejectQuestions: (questionIds: string[], comments: string, token?: string) =>
    fetchWithAuth<BulkQuestionActionResult>('/questions/bulk-reject', token, {
      method: 'POST',
      body: JSON.stringify({ question_ids: questionIds, action: 'reject', comments }),
    }),

  bulkResubmitQuestions: (questionIds: string[], comments?: string, token?: string) =>
    fetchWithAuth<BulkQuestionActionResult>('/questions/bulk-resubmit', token, {
      method: 'POST',
      body: JSON.stringify({ question_ids: questionIds, action: 'resubmit', comments }),
    }),

  // Version History
  getVersionHistory: async (id: string, token: string): Promise<{ success: boolean; data: QuestionVersion[] }> => {
    const res: any = await fetchWithAuth<any>(`/questions/${id}/history`, token);
    const data = Array.isArray(res?.data) ? res.data : Array.isArray(res) ? res : [];
    return { success: true, data };
  },

  // Tags
  getTags: async (search?: string, token?: string | null): Promise<QuestionTag[]> => {
    const res: any = await fetchWithAuth<any>(`/questions/tags/all${search ? `?search=${encodeURIComponent(search)}` : ''}`, token);
    return Array.isArray(res?.data) ? res.data : Array.isArray(res) ? res : [];
  },

  createTag: async (tag_name: string, description?: string, token?: string): Promise<QuestionTag> => {
    const res: any = await fetchWithAuth<any>('/questions/tags', token, {
      method: 'POST',
      body: JSON.stringify({ tag_name, description }),
    });
    return res?.data ?? res;
  },

  // Attachments
  uploadAttachment: (questionId: string, file: File, isStudentVisible: boolean = true, token: string) => {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('is_student_visible', String(isStudentVisible));
    return fetchWithAuth<QuestionAttachment>(`/questions/${questionId}/attachments`, token, {
      method: 'POST',
      body: formData,
    });
  },

  deleteAttachment: (questionId: string, attachmentId: string, token: string) =>
    fetchWithAuth<{ success: boolean; message: string }>(
      `/questions/${questionId}/attachments/${attachmentId}`,
      token,
      { method: 'DELETE' }
    ),
};
