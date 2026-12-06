'use client';

import React, { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import dynamic from 'next/dynamic';
import {
  Users,
  ShieldCheck,
  ShieldAlert,
  Layers,
  HelpCircle,
  BookOpen,
  ClipboardList,
  GraduationCap,
  Award,
  BarChart3,
  Activity,
  FileText,
  PlusCircle,
  RefreshCw,
  CheckCircle2,
  Clock,
  AlertTriangle,
  ArrowRight,
  Sparkles,
} from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { StatCard } from '@/components/ui/StatCard';
import { DashboardCard } from '@/components/ui/DashboardCard';
import { LoadingSkeleton } from '@/components/ui/LoadingSkeleton';
import { ErrorState } from '@/components/ui/ErrorState';
import { EmptyState } from '@/components/ui/EmptyState';
import { cachedAdminFetchJson, cachedAdminFetchLikeResponse, invalidateAdminCache } from '@/lib/adminFetchCache';

const SuperAdminChartsSection = dynamic(
  () => import('@/components/dashboard/SuperAdminChartsSection'),
  {
    ssr: false,
    loading: () => (
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 pt-2">
        <LoadingSkeleton className="h-72 rounded-2xl" />
        <LoadingSkeleton className="h-72 rounded-2xl" />
      </div>
    ),
  }
);

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000/api/v1';

interface OverviewStats {
  total_user_admins: number;
  active_user_admins: number;
  disabled_user_admins: number;
  total_students: number;
  total_questions: number;
  total_quizzes: number;
  draft_quizzes: number;
  published_quizzes: number;
  scheduled_quizzes: number;
  active_examinations: number;
  completed_examinations: number;
  total_examination_attempts: number;
}

export default function SuperAdminDashboardPage() {
  const { user, token, isSuperAdmin, isLoading: authLoading } = useAuth();
  const router = useRouter();

  const [stats, setStats] = useState<OverviewStats | null>(null);
  const [loadingStats, setLoadingStats] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [statsError, setStatsError] = useState<string | null>(null);

  // Filters for trends
  const [quizPeriod, setQuizPeriod] = useState<'daily' | 'weekly' | 'monthly'>('daily');
  const [studentPeriod, setStudentPeriod] = useState<'daily' | 'weekly' | 'monthly'>('daily');
  const [examPeriod, setExamPeriod] = useState<'daily' | 'weekly' | 'monthly'>('daily');

  // Chart datasets
  const [quizTrends, setQuizTrends] = useState<any[]>([]);
  const [studentTrends, setStudentTrends] = useState<any[]>([]);
  const [examTrends, setExamTrends] = useState<any[]>([]);
  const [completionData, setCompletionData] = useState<any[]>([]);
  const [scoreData, setScoreData] = useState<any[]>([]);
  const [questionData, setQuestionData] = useState<any[]>([]);
  const [quizStatusData, setQuizStatusData] = useState<any[]>([]);
  const [adminActivity, setAdminActivity] = useState<any[]>([]);
  const [recentActivity, setRecentActivity] = useState<any[]>([]);

  // Guard access: Reject non-super admins
  useEffect(() => {
    if (!authLoading) {
      if (!user) {
        router.push('/login');
      } else if (!isSuperAdmin) {
        router.push('/admin/dashboard');
      }
    }
  }, [user, isSuperAdmin, authLoading, router]);

  const authHeaders = useCallback(() => {
    return {
      Authorization: `Bearer ${token || localStorage.getItem('quizverse_admin_token')}`,
    };
  }, [token]);

  // Fetch Statistics (Cached for 60s on normal navigation; bypassed on manual Refresh)
  const fetchOverviewStats = useCallback(async (isInitial = false, forceRefresh = false) => {
    if (isInitial) {
      setLoadingStats(true);
    } else {
      setIsRefreshing(true);
    }
    setStatsError(null);
    try {
      const data = await cachedAdminFetchJson<OverviewStats>(`${API_BASE}/super-admin/dashboard/overview`, {
        headers: authHeaders(),
        ttlMs: 60_000,
        forceRefresh,
        errorMessage: 'Failed to retrieve overview statistics',
      });
      setStats(data);
    } catch (err: any) {
      setStatsError(err.message || 'Unable to connect to database');
    } finally {
      if (isInitial) setLoadingStats(false);
      setIsRefreshing(false);
    }
  }, [authHeaders]);

  // Fetch Charts in Parallel Asynchronously via Promise.allSettled
  const fetchChartData = useCallback(async (forceRefresh = false) => {
    try {
      const headers = authHeaders();

      const [
        quizRes,
        studentRes,
        examRes,
        compRes,
        scoresRes,
        qRes,
        statusRes,
        actRes,
        recentRes,
      ] = await Promise.allSettled([
        cachedAdminFetchLikeResponse(`${API_BASE}/super-admin/dashboard/quiz-trends?period=${quizPeriod}`, { headers, ttlMs: 60_000, forceRefresh }),
        cachedAdminFetchLikeResponse(`${API_BASE}/super-admin/dashboard/student-trends?period=${studentPeriod}`, { headers, ttlMs: 60_000, forceRefresh }),
        cachedAdminFetchLikeResponse(`${API_BASE}/super-admin/dashboard/examination-statistics?period=${examPeriod}`, { headers, ttlMs: 60_000, forceRefresh }),
        cachedAdminFetchLikeResponse(`${API_BASE}/super-admin/dashboard/examination-completion`, { headers, ttlMs: 60_000, forceRefresh }),
        cachedAdminFetchLikeResponse(`${API_BASE}/super-admin/dashboard/score-distribution`, { headers, ttlMs: 60_000, forceRefresh }),
        cachedAdminFetchLikeResponse(`${API_BASE}/super-admin/dashboard/question-distribution`, { headers, ttlMs: 120_000, forceRefresh }),
        cachedAdminFetchLikeResponse(`${API_BASE}/super-admin/dashboard/quiz-status-distribution`, { headers, ttlMs: 60_000, forceRefresh }),
        cachedAdminFetchLikeResponse(`${API_BASE}/super-admin/dashboard/admin-activity`, { headers, ttlMs: 60_000, forceRefresh }),
        cachedAdminFetchLikeResponse(`${API_BASE}/super-admin/dashboard/recent-activity`, { headers, ttlMs: 30_000, forceRefresh }),
      ]);

      if (quizRes.status === 'fulfilled' && quizRes.value.ok) setQuizTrends(await quizRes.value.json());
      if (studentRes.status === 'fulfilled' && studentRes.value.ok) setStudentTrends(await studentRes.value.json());
      if (examRes.status === 'fulfilled' && examRes.value.ok) setExamTrends(await examRes.value.json());
      if (compRes.status === 'fulfilled' && compRes.value.ok) {
        const d = await compRes.value.json();
        setCompletionData([
          { name: 'Submitted', value: d.submitted, color: '#10b981' },
          { name: 'Timed Out', value: d.timed_out, color: '#f59e0b' },
          { name: 'Abandoned', value: d.abandoned, color: '#ef4444' },
          { name: 'In Progress', value: d.in_progress, color: '#06b6d4' },
          { name: 'Disqualified', value: d.disqualified, color: '#6b7280' },
        ].filter((x) => x.value > 0));
      }
      if (scoresRes.status === 'fulfilled' && scoresRes.value.ok) setScoreData(await scoresRes.value.json());
      if (qRes.status === 'fulfilled' && qRes.value.ok) setQuestionData(await qRes.value.json());
      if (statusRes.status === 'fulfilled' && statusRes.value.ok) {
        const s = await statusRes.value.json();
        setQuizStatusData([
          { name: 'Published', count: s.published, color: '#10b981' },
          { name: 'Draft', count: s.draft, color: '#8b5cf6' },
          { name: 'Scheduled', count: s.scheduled, color: '#06b6d4' },
          { name: 'Archived', count: s.archived, color: '#6b7280' },
        ]);
      }
      if (actRes.status === 'fulfilled' && actRes.value.ok) setAdminActivity(await actRes.value.json());
      if (recentRes.status === 'fulfilled' && recentRes.value.ok) setRecentActivity(await recentRes.value.json());
    } catch {
      // Handled gracefully in individual chart states
    }
  }, [authHeaders, quizPeriod, studentPeriod, examPeriod]);

  useEffect(() => {
    if (isSuperAdmin) {
      fetchOverviewStats(true);
      fetchChartData();
    }
  }, [isSuperAdmin, fetchOverviewStats, fetchChartData]);

  if (authLoading) {
    return (
      <div className="space-y-6 max-w-7xl mx-auto w-full">
        <LoadingSkeleton className="w-64 h-8" />
      </div>
    );
  }

  if (!isSuperAdmin) {
    return null;
  }

  return (
    <div className="space-y-6 max-w-7xl mx-auto w-full">
      {/* Header Banner & Quick Actions */}
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 p-5 rounded-2xl bg-gradient-to-r from-purple-950/40 via-surface-elevated/80 to-surface-base border border-purple-500/20 shadow-xl backdrop-blur-xl">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <span className="text-[10px] px-2.5 py-0.5 rounded-full font-mono uppercase tracking-wider bg-purple-500/20 text-purple-300 border border-purple-500/30">
                  Global System Owner
                </span>
                <span className="text-xs text-slate-400 font-mono">
                  {user?.email}
                </span>
              </div>
              <h1 className="text-xl sm:text-2xl font-display font-bold text-white tracking-tight">
                Platform-Wide Real-Time Intelligence
              </h1>
              <p className="text-xs text-slate-400">
                Live metrics aggregated across all User Administrators, academic units, and examination sessions.
              </p>
            </div>

            {/* Quick Actions (Functional, not decorative) */}
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <Link href="/super-admin/admins">
                <button className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-xl bg-purple-600 hover:bg-purple-500 text-white shadow-glow-purple transition-all">
                  <Users className="w-3.5 h-3.5" />
                  Manage Admins
                </button>
              </Link>

              <Link href="/super-admin/admins?tab=roles">
                <button className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-xl bg-surface-elevated hover:bg-surface-elevated/80 text-slate-200 border border-surface-border transition-all">
                  <ShieldCheck className="w-3.5 h-3.5 text-cyan-400" />
                  Permissions
                </button>
              </Link>

              <Link href="/admin/quiz">
                <button className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-xl bg-surface-elevated hover:bg-surface-elevated/80 text-slate-200 border border-surface-border transition-all">
                  <BookOpen className="w-3.5 h-3.5 text-brand-400" />
                  All Quizzes
                </button>
              </Link>

              <button
                onClick={() => {
                  invalidateAdminCache('/super-admin/dashboard');
                  fetchOverviewStats(false, true);
                  fetchChartData(true);
                }}
                disabled={isRefreshing}
                className="p-2 rounded-xl bg-surface-elevated border border-surface-border text-slate-400 hover:text-white transition-all disabled:opacity-60"
                title="Refresh Metrics Asynchronously"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin text-brand-400' : ''}`} />
              </button>
            </div>
          </div>

          {/* 12 Real Database Statistics Cards */}
          {statsError ? (
            <ErrorState
              title="Database Aggregation Error"
              message={statsError}
              onRetry={fetchOverviewStats}
            />
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-4">
              <StatCard
                label="Total User Admins"
                value={loadingStats ? '...' : (stats?.total_user_admins ?? 0)}
                subtitle={`${stats?.active_user_admins ?? 0} active, ${stats?.disabled_user_admins ?? 0} disabled`}
                icon={Users}
                variant="purple"
              />
              <StatCard
                label="Total Candidates"
                value={loadingStats ? '...' : (stats?.total_students ?? 0)}
                subtitle="Enrolled student accounts"
                icon={GraduationCap}
                variant="cyan"
              />
              <StatCard
                label="Total Questions"
                value={loadingStats ? '...' : (stats?.total_questions ?? 0)}
                subtitle="Authoring repository"
                icon={HelpCircle}
                variant="brand"
              />
              <StatCard
                label="Total Quizzes"
                value={loadingStats ? '...' : (stats?.total_quizzes ?? 0)}
                subtitle={`${stats?.published_quizzes ?? 0} published, ${stats?.draft_quizzes ?? 0} draft`}
                icon={BookOpen}
                variant="purple"
              />

              <StatCard
                label="Published Quizzes"
                value={loadingStats ? '...' : (stats?.published_quizzes ?? 0)}
                subtitle="Active examination papers"
                icon={CheckCircle2}
              />
              <StatCard
                label="Draft Quizzes"
                value={loadingStats ? '...' : (stats?.draft_quizzes ?? 0)}
                subtitle="In composition state"
                icon={FileText}
              />
              <StatCard
                label="Scheduled Quizzes"
                value={loadingStats ? '...' : (stats?.scheduled_quizzes ?? 0)}
                subtitle="Pending start window"
                icon={Clock}
              />
              <StatCard
                label="Active Exams"
                value={loadingStats ? '...' : (stats?.active_examinations ?? 0)}
                subtitle="Real-time live attempts"
                icon={Activity}
                variant="brand"
              />

              <StatCard
                label="Completed Exams"
                value={loadingStats ? '...' : (stats?.completed_examinations ?? 0)}
                subtitle="Submitted attempts"
                icon={Award}
              />
              <StatCard
                label="Total Attempts"
                value={loadingStats ? '...' : (stats?.total_examination_attempts ?? 0)}
                subtitle="All attempt records"
                icon={ClipboardList}
              />
              <StatCard
                label="Active User Admins"
                value={loadingStats ? '...' : (stats?.active_user_admins ?? 0)}
                subtitle="Authorized operators"
                icon={ShieldCheck}
              />
              <StatCard
                label="Disabled Admins"
                value={loadingStats ? '...' : (stats?.disabled_user_admins ?? 0)}
                subtitle="Sessions terminated"
                icon={ShieldAlert}
              />
            </div>
          )}

          {/* Section: Lazy-Loaded 8 Interactive Visualizations */}
          <SuperAdminChartsSection
            quizPeriod={quizPeriod}
            setQuizPeriod={setQuizPeriod}
            studentPeriod={studentPeriod}
            setStudentPeriod={setStudentPeriod}
            examPeriod={examPeriod}
            setExamPeriod={setExamPeriod}
            quizTrends={quizTrends}
            studentTrends={studentTrends}
            examTrends={examTrends}
            completionData={completionData}
            scoreData={scoreData}
            questionData={questionData}
            quizStatusData={quizStatusData}
            adminActivity={adminActivity}
          />

          {/* Real Live Recent Activity Feed */}
          <div className="space-y-4 pt-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base sm:text-lg font-display font-bold text-white tracking-tight flex items-center gap-2">
                <FileText className="w-5 h-5 text-cyan-400" />
                Live Administrative Audit Stream
              </h2>
              <Link href="/super-admin/admins?tab=audit">
                <span className="text-xs text-brand-400 hover:text-brand-300 flex items-center gap-1 cursor-pointer">
                  View Full Audit Logs <ArrowRight className="w-3.5 h-3.5" />
                </span>
              </Link>
            </div>

            <DashboardCard className="p-0 overflow-hidden">
              {recentActivity.length === 0 ? (
                <div className="p-8 text-center text-slate-400 text-xs">
                  Zero administrative security events or audit entries recorded.
                </div>
              ) : (
                <div className="divide-y divide-surface-border">
                  {recentActivity.map((act) => (
                    <div key={act.id} className="p-3.5 sm:px-5 flex items-center justify-between text-xs hover:bg-surface-elevated/40 transition-colors">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-8 h-8 rounded-lg bg-surface-elevated flex items-center justify-center shrink-0 border border-surface-border">
                          <Activity className="w-4 h-4 text-purple-400" />
                        </div>
                        <div className="min-w-0">
                          <p className="font-medium text-white truncate">{act.description}</p>
                          <p className="text-[11px] text-slate-400 truncate">
                            Actor: <span className="font-mono text-slate-300">{act.actor_email}</span> • Entity: {act.entity_type}
                          </p>
                        </div>
                      </div>
                      <div className="text-right shrink-0 ml-4">
                        <span className="text-[10px] text-slate-400 font-mono block">
                          {new Date(act.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </span>
                        <span className="text-[10px] text-slate-500 font-mono block">
                          {new Date(act.timestamp).toLocaleDateString()}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </DashboardCard>
          </div>
    </div>
  );
}
