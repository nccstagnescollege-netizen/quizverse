/**
 * Phase 16: Admin Analytics Dashboard & Examination Reports Service
 */

import { cachedAdminFetchJson, invalidateAdminCache } from '@/lib/adminFetchCache';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000/api/v1';

export interface AnalyticsFilterParams {
  start_date?: string;
  end_date?: string;
  quiz_id?: string;
  programme_id?: string;
  subject_id?: string;
  semester_id?: string;
  academic_year?: string;
  category?: string;
  status?: string;
}

export interface PeriodComparisonMetric {
  metric_name: string;
  current_value: number;
  previous_value?: number | null;
  percentage_change?: number | null;
  trend: 'up' | 'down' | 'neutral';
  note?: string | null;
}

export interface AnalyticsOverviewResponse {
  freshness_timestamp: string;
  period_label: string;
  total_quizzes: number;
  published_quizzes: number;
  active_examinations: number;
  completed_examinations: number;
  total_registered_participants: number;
  total_attempts: number;
  submitted_attempts: number;
  pending_evaluations: number;
  published_results: number;
  average_score_percentage: number;
  overall_pass_percentage: number;
  comparison?: Record<string, PeriodComparisonMetric>;
}

export interface ExaminationStatsResponse {
  total_quizzes: number;
  quizzes_by_status: Record<string, number>;
  active_examinations: number;
  completed_examinations: number;
  avg_duration_minutes: number;
  total_questions_configured: number;
  quizzes_by_category: Record<string, number>;
}

export interface ParticipationAnalyticsResponse {
  registered_participants: number;
  eligible_participants: number;
  started_attempts: number;
  submitted_attempts: number;
  completed_participants: number;
  expired_attempts: number;
  cancelled_attempts: number;
  unstarted_participants: number;
  completion_rate: number;
  conversion_rate: number;
  college_distribution: Array<{ college?: string; name?: string; count: number }>;
  academic_year_distribution: Array<{ academic_year?: string; name?: string; count: number }>;
}

export interface PerformanceAnalyticsResponse {
  total_evaluated_students: number;
  passed_students: number;
  failed_students: number;
  average_marks: number;
  highest_marks: number;
  lowest_marks: number;
  median_marks: number;
  average_percentage: number;
  pass_percentage: number;
  failure_percentage: number;
  evaluation_completion_rate: number;
  provisional_results_count: number;
}

export interface PassFailSubjectItem {
  subject?: string;
  name?: string;
  total?: number;
  passed: number;
  failed?: number;
  pass_percentage: number;
}

export interface PassFailProgrammeItem {
  programme?: string;
  name?: string;
  total?: number;
  passed: number;
  failed?: number;
  pass_percentage: number;
}

export interface PassFailSemesterItem {
  semester?: string;
  name?: string;
  total?: number;
  passed: number;
  failed?: number;
  pass_percentage: number;
}

export interface PassFailAnalyticsResponse {
  overall_pass_count: number;
  overall_fail_count: number;
  overall_pass_percentage: number;
  overall_fail_percentage: number;
  subject_wise: PassFailSubjectItem[];
  programme_wise: PassFailProgrammeItem[];
  semester_wise: PassFailSemesterItem[];
  trend_over_time: Array<{ date: string; passed: number; failed: number; pass_percentage?: number }>;
}

export interface ScoreBandItem {
  band: string;
  min_pct: number;
  max_pct: number;
  count: number;
  percentage: number;
}

export interface ScoreDistributionResponse {
  score_bands: ScoreBandItem[];
  average_percentage: number;
  median_percentage: number;
  highest_percentage: number;
  lowest_percentage: number;
  total_results: number;
}

export interface AcademicPerformanceItem {
  id?: string;
  programme?: string;
  subject?: string;
  semester?: string;
  name?: string;
  total_students?: number;
  students?: number;
  passed?: number;
  failed?: number;
  average_percentage: number;
  pass_rate: number;
}

export interface AcademicPerformanceResponse {
  by_programme: AcademicPerformanceItem[];
  by_subject: AcademicPerformanceItem[];
  by_semester: AcademicPerformanceItem[];
}

export interface ExaminationTrendsResponse {
  interval: string;
  data_points: Array<{
    date?: string;
    timestamp?: string;
    label?: string;
    quizzes_created?: number;
    total_quizzes?: number;
    registrations?: number;
    participants?: number;
    attempts_started?: number;
    attempts?: number;
    attempts_submitted?: number;
    completed?: number;
    results_published?: number;
    average_score?: number;
  }>;
}

export interface EvaluationAnalyticsResponse {
  auto_evaluations_completed: number;
  manual_evaluations_pending: number;
  manual_evaluations_completed: number;
  awaiting_moderation: number;
  awaiting_approval: number;
  published_results: number;
  evaluator_workload: Array<{
    evaluator_id: string;
    evaluator_name?: string;
    completed?: number;
    pending?: number;
    evaluated_count?: number;
    pending_count?: number;
  }>;
  result_corrections_count: number;
}

export interface QuestionBankAnalyticsResponse {
  total_questions: number;
  approved_questions: number;
  draft_questions: number;
  archived_questions: number;
  by_difficulty: Record<string, number>;
  by_type: Record<string, number>;
  by_subject: Array<{ subject_name: string; question_count: number }>;
  used_in_examinations_count: number;
  most_used_questions: Array<{ id: string; title: string; count: number }>;
}

export interface QuestionEffectivenessItem {
  question_id: string;
  question_text: string;
  subject_name?: string | null;
  question_type: string;
  times_presented: number;
  valid_responses: number;
  correct_percentage: number;
  incorrect_percentage: number;
  unanswered_percentage: number;
  average_awarded_percentage: number;
  assigned_difficulty: string;
  observed_difficulty: string;
  sample_warning: boolean;
  warning_message?: string | null;
}

export interface QuestionEffectivenessResponse {
  items: QuestionEffectivenessItem[];
  total_evaluated_questions: number;
}

export interface FilterOptionsResponse {
  programmes: Array<{ id: string; name: string; code: string }>;
  subjects: Array<{ id: string; name: string; code: string }>;
  semesters: Array<{ id: string; name: string; number: number }>;
  academic_years: string[];
  quizzes: Array<{ id: string; title: string; code: string }>;
}

export interface ReportGenerateRequest {
  report_type: 'examination_summary' | 'student_performance' | 'academic_performance' | 'evaluation_summary' | 'question_bank' | 'examination_activity';
  export_format: 'csv' | 'xlsx' | 'pdf';
  filters?: Record<string, any>;
  include_columns?: string[];
}

export interface ReportExportItem {
  id: string;
  report_type: string;
  export_format: string;
  status: string;
  file_name: string;
  file_size: number;
  download_url?: string | null;
  row_count: number;
  created_at: string;
  expires_at?: string | null;
  error_message?: string | null;
}

export interface ReportExportListResponse {
  items: ReportExportItem[];
  total: number;
}

function buildQueryString(params?: Record<string, any>): string {
  if (!params) return '';
  const searchParams = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '' && value !== 'all') {
      searchParams.set(key, String(value));
    }
  }
  const str = searchParams.toString();
  return str ? `?${str}` : '';
}

function analyticsGet<T>(
  path: string,
  token: string,
  errorMessage: string,
  ttlMs: number = 180_000
): Promise<T> {
  return cachedAdminFetchJson<T>(`${API_BASE_URL}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
    ttlMs,
    errorMessage,
  });
}

export const analyticsService = {
  getOverview(token: string, filters?: AnalyticsFilterParams): Promise<AnalyticsOverviewResponse> {
    return analyticsGet(`/analytics/overview${buildQueryString(filters)}`, token, 'Failed to load analytics overview');
  },

  getExaminationStats(token: string, filters?: AnalyticsFilterParams): Promise<ExaminationStatsResponse> {
    return analyticsGet(`/analytics/examinations${buildQueryString(filters)}`, token, 'Failed to load examination statistics');
  },

  getParticipation(token: string, filters?: AnalyticsFilterParams): Promise<ParticipationAnalyticsResponse> {
    return analyticsGet(`/analytics/participation${buildQueryString(filters)}`, token, 'Failed to load participation analytics');
  },

  getPerformance(token: string, filters?: AnalyticsFilterParams): Promise<PerformanceAnalyticsResponse> {
    return analyticsGet(`/analytics/performance${buildQueryString(filters)}`, token, 'Failed to load performance analytics');
  },

  getPassFail(token: string, filters?: AnalyticsFilterParams): Promise<PassFailAnalyticsResponse> {
    return analyticsGet(`/analytics/pass-rates${buildQueryString(filters)}`, token, 'Failed to load pass/fail analytics');
  },

  getScoreDistribution(token: string, filters?: AnalyticsFilterParams): Promise<ScoreDistributionResponse> {
    return analyticsGet(`/analytics/score-distribution${buildQueryString(filters)}`, token, 'Failed to load score distribution');
  },

  getAcademicPerformance(token: string, filters?: AnalyticsFilterParams): Promise<AcademicPerformanceResponse> {
    return analyticsGet(`/analytics/academic-performance${buildQueryString(filters)}`, token, 'Failed to load academic performance');
  },

  getExaminationTrends(token: string, filters?: AnalyticsFilterParams, interval: string = 'day'): Promise<ExaminationTrendsResponse> {
    const params = { ...(filters || {}), interval };
    return analyticsGet(`/analytics/trends${buildQueryString(params)}`, token, 'Failed to load examination trends');
  },

  getEvaluations(token: string, filters?: AnalyticsFilterParams): Promise<EvaluationAnalyticsResponse> {
    return analyticsGet(`/analytics/evaluation${buildQueryString(filters)}`, token, 'Failed to load evaluation analytics');
  },

  getQuestionBankAnalytics(token: string, filters?: AnalyticsFilterParams): Promise<QuestionBankAnalyticsResponse> {
    return analyticsGet(`/analytics/question-bank${buildQueryString(filters)}`, token, 'Failed to load question bank analytics');
  },

  getQuestionEffectiveness(token: string, filters?: AnalyticsFilterParams): Promise<QuestionEffectivenessResponse> {
    return analyticsGet(`/analytics/question-effectiveness${buildQueryString(filters)}`, token, 'Failed to load question effectiveness');
  },

  getFilterOptions(token: string): Promise<FilterOptionsResponse> {
    return analyticsGet('/analytics/filter-options', token, 'Failed to load filter options', 300_000);
  },

  listReports(token: string, limit: number = 50): Promise<ReportExportListResponse> {
    return analyticsGet(`/analytics/reports?limit=${limit}`, token, 'Failed to load reports', 20_000);
  },

  async generateReport(token: string, payload: ReportGenerateRequest): Promise<ReportExportItem> {
    const res = await fetch(`${API_BASE_URL}/analytics/reports/generate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || err.detail || 'Failed to generate report');
    }
    invalidateAdminCache('/analytics/reports');
    return res.json();
  },

  async downloadReport(token: string, exportId: string, fileName: string): Promise<void> {
    const res = await fetch(`${API_BASE_URL}/analytics/reports/${exportId}/download`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || err.detail || 'Failed to download report');
    }
    const blob = await res.blob();
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    window.URL.revokeObjectURL(url);
    a.remove();
  },
};
