'use client';

import React from 'react';
import { BarChart3 } from 'lucide-react';
import {
  AreaChart,
  Area,
  BarChart,
  Bar,
  PieChart,
  Pie,
  Cell,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Legend,
} from 'recharts';

import { useTheme } from '@/contexts/ThemeContext';
import { ChartContainer } from '@/components/ui/ChartContainer';
import { EmptyState } from '@/components/ui/EmptyState';

const CHART_COLORS = ['#8b5cf6', '#06b6d4', '#10b981', '#f59e0b', '#ec4899', '#3b82f6'];

export interface SuperAdminChartsProps {
  quizPeriod: 'daily' | 'weekly' | 'monthly';
  setQuizPeriod: (p: 'daily' | 'weekly' | 'monthly') => void;
  studentPeriod: 'daily' | 'weekly' | 'monthly';
  setStudentPeriod: (p: 'daily' | 'weekly' | 'monthly') => void;
  examPeriod: 'daily' | 'weekly' | 'monthly';
  setExamPeriod: (p: 'daily' | 'weekly' | 'monthly') => void;
  quizTrends: any[];
  studentTrends: any[];
  examTrends: any[];
  completionData: any[];
  scoreData: any[];
  questionData: any[];
  quizStatusData: any[];
  adminActivity: any[];
}

export default function SuperAdminChartsSection({
  quizPeriod,
  setQuizPeriod,
  studentPeriod,
  setStudentPeriod,
  examPeriod,
  setExamPeriod,
  quizTrends,
  studentTrends,
  examTrends,
  completionData,
  scoreData,
  questionData,
  quizStatusData,
  adminActivity,
}: SuperAdminChartsProps) {
  const { chartColors } = useTheme();

  return (
    <div className="space-y-6 pt-2">
      <div className="flex items-center justify-between">
        <h2 className="text-base sm:text-lg font-display font-bold text-white tracking-tight flex items-center gap-2">
          <BarChart3 className="w-5 h-5 text-purple-400" />
          Platform Visualizations &amp; Psychometrics
        </h2>
        <span className="text-xs text-slate-400 font-mono hidden sm:inline">
          Zero fake data • Real SQL Aggregations
        </span>
      </div>

      {/* Row 1: Quiz Trends & Student Trends */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Chart 1: Quiz Creation Trends */}
        <ChartContainer
          title="Chart 1: Quiz Creation Trends"
          subtitle="Volume of quizzes created across periods"
          actions={
            <div className="flex items-center bg-surface-base p-1 rounded-lg border border-surface-border text-[11px]">
              {(['daily', 'weekly', 'monthly'] as const).map((p) => (
                <button
                  key={p}
                  onClick={() => setQuizPeriod(p)}
                  className={`px-2 py-0.5 rounded capitalize transition-colors ${
                    quizPeriod === p
                      ? 'bg-purple-600 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {p}
                </button>
              ))}
            </div>
          }
        >
          {quizTrends.length === 0 ? (
            <EmptyState title="No Quiz Trends" message="No quizzes created in this time window." />
          ) : (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={quizTrends} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                  <defs>
                    <linearGradient id="purpleGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#8b5cf6" stopOpacity={0.6} />
                      <stop offset="95%" stopColor="#8b5cf6" stopOpacity={0.0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke={chartColors.grid} opacity={0.5} />
                  <XAxis dataKey="date" stroke={chartColors.text} fontSize={10} tickLine={false} />
                  <YAxis stroke={chartColors.text} fontSize={10} tickLine={false} allowDecimals={false} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: chartColors.tooltipBg,
                      borderColor: chartColors.tooltipBorder,
                      color: chartColors.tooltipText,
                      borderRadius: '0.75rem',
                      fontSize: '12px',
                    }}
                    itemStyle={{ color: chartColors.tooltipText }}
                  />
                  <Area
                    type="monotone"
                    dataKey="count"
                    name="Quizzes Created"
                    stroke="#8b5cf6"
                    strokeWidth={2}
                    fillOpacity={1}
                    fill="url(#purpleGrad)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </ChartContainer>

        {/* Chart 2: Student Registration Trends */}
        <ChartContainer
          title="Chart 2: Student Registration Trends"
          subtitle="Candidate intake and onboarding over time"
          actions={
            <div className="flex items-center bg-surface-base p-1 rounded-lg border border-surface-border text-[11px]">
              {(['daily', 'weekly', 'monthly'] as const).map((p) => (
                <button
                  key={p}
                  onClick={() => setStudentPeriod(p)}
                  className={`px-2 py-0.5 rounded capitalize transition-colors ${
                    studentPeriod === p
                      ? 'bg-cyan-600 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {p}
                </button>
              ))}
            </div>
          }
        >
          {studentTrends.length === 0 ? (
            <EmptyState title="No Student Records" message="No candidates registered in this time period." />
          ) : (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={studentTrends} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                  <defs>
                    <linearGradient id="cyanGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#06b6d4" stopOpacity={0.6} />
                      <stop offset="95%" stopColor="#06b6d4" stopOpacity={0.0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke={chartColors.grid} opacity={0.5} />
                  <XAxis dataKey="date" stroke={chartColors.text} fontSize={10} tickLine={false} />
                  <YAxis stroke={chartColors.text} fontSize={10} tickLine={false} allowDecimals={false} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: chartColors.tooltipBg,
                      borderColor: chartColors.tooltipBorder,
                      color: chartColors.tooltipText,
                      borderRadius: '0.75rem',
                      fontSize: '12px',
                    }}
                    itemStyle={{ color: chartColors.tooltipText }}
                  />
                  <Area
                    type="monotone"
                    dataKey="count"
                    name="Students Registered"
                    stroke="#06b6d4"
                    strokeWidth={2}
                    fillOpacity={1}
                    fill="url(#cyanGrad)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </ChartContainer>
      </div>

      {/* Row 2: Examination Participation & Completion Status */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Chart 3: Examination Participation */}
        <ChartContainer
          title="Chart 3: Examination Participation Trends"
          subtitle="Total attempts vs unique student candidates"
          actions={
            <div className="flex items-center bg-surface-base p-1 rounded-lg border border-surface-border text-[11px]">
              {(['daily', 'weekly', 'monthly'] as const).map((p) => (
                <button
                  key={p}
                  onClick={() => setExamPeriod(p)}
                  className={`px-2 py-0.5 rounded capitalize transition-colors ${
                    examPeriod === p
                      ? 'bg-purple-600 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {p}
                </button>
              ))}
            </div>
          }
        >
          {examTrends.length === 0 ? (
            <EmptyState title="No Examination Attempts" message="No examinations conducted in this range." />
          ) : (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={examTrends} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={chartColors.grid} opacity={0.5} />
                  <XAxis dataKey="date" stroke={chartColors.text} fontSize={10} tickLine={false} />
                  <YAxis stroke={chartColors.text} fontSize={10} tickLine={false} allowDecimals={false} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: chartColors.tooltipBg,
                      borderColor: chartColors.tooltipBorder,
                      color: chartColors.tooltipText,
                      borderRadius: '0.75rem',
                      fontSize: '12px',
                    }}
                    itemStyle={{ color: chartColors.tooltipText }}
                  />
                  <Legend wrapperStyle={{ fontSize: '11px', paddingTop: '8px' }} />
                  <Bar dataKey="attempts" name="Total Attempts" fill="#8b5cf6" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="unique_students" name="Unique Candidates" fill="#10b981" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </ChartContainer>

        {/* Chart 4: Examination Completion Breakdown */}
        <ChartContainer
          title="Chart 4: Examination Completion Comparison"
          subtitle="Status breakdown: submitted, timed out, abandoned, in progress"
        >
          {completionData.length === 0 ? (
            <EmptyState title="No Attempts Recorded" message="Zero examination attempts have been logged." />
          ) : (
            <div className="h-64 w-full flex items-center justify-center">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={completionData}
                    dataKey="value"
                    nameKey="name"
                    cx="50%"
                    cy="50%"
                    outerRadius={80}
                    innerRadius={45}
                    paddingAngle={3}
                    label={({ name, percent }) => `${name} ${(percent * 100).toFixed(0)}%`}
                    labelLine={false}
                  >
                    {completionData.map((entry, index) => (
                      <Cell key={`cell-${index}`} fill={entry.color || CHART_COLORS[index % CHART_COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0f172a',
                      borderColor: '#334155',
                      borderRadius: '0.75rem',
                      fontSize: '12px',
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: '11px' }} />
                </PieChart>
              </ResponsiveContainer>
            </div>
          )}
        </ChartContainer>
      </div>

      {/* Row 3: Score Distribution & Question Bank Distribution */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Chart 5: Score Distribution */}
        <ChartContainer
          title="Chart 5: Examination Score Distribution"
          subtitle="Cohort performance across 20% score intervals"
        >
          {scoreData.every((s) => s.count === 0) ? (
            <EmptyState title="No Graded Examinations" message="Evaluation results will populate this histogram." />
          ) : (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={scoreData} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={chartColors.grid} opacity={0.5} />
                  <XAxis dataKey="range" stroke={chartColors.text} fontSize={10} tickLine={false} />
                  <YAxis stroke={chartColors.text} fontSize={10} tickLine={false} allowDecimals={false} />
                  <Tooltip
                    formatter={(val: any, _name: any, item: any) => [
                      `${val} candidates (${item.payload.percentage}%)`,
                      'Count',
                    ]}
                    contentStyle={{
                      backgroundColor: chartColors.tooltipBg,
                      borderColor: chartColors.tooltipBorder,
                      color: chartColors.tooltipText,
                      borderRadius: '0.75rem',
                      fontSize: '12px',
                    }}
                    itemStyle={{ color: chartColors.tooltipText }}
                  />
                  <Bar dataKey="count" fill={chartColors.cyan} radius={[6, 6, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </ChartContainer>

        {/* Chart 6: Question Bank Academic Distribution */}
        <ChartContainer
          title="Chart 6: Question Bank by Academic Unit"
          subtitle="Authoring distribution across curriculum units"
        >
          {questionData.length === 0 ? (
            <EmptyState title="No Academic Units" message="Configure units and topics in Academic Structure." />
          ) : (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={questionData} layout="vertical" margin={{ top: 10, right: 20, left: 20, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={chartColors.grid} opacity={0.5} />
                  <XAxis type="number" stroke={chartColors.text} fontSize={10} tickLine={false} allowDecimals={false} />
                  <YAxis
                    type="category"
                    dataKey="unit_code"
                    stroke={chartColors.text}
                    fontSize={10}
                    tickLine={false}
                    width={60}
                  />
                  <Tooltip
                    formatter={(val: any, _name: any, item: any) => [
                      `${val} questions (${item.payload.unit_name})`,
                      'Questions',
                    ]}
                    contentStyle={{
                      backgroundColor: chartColors.tooltipBg,
                      borderColor: chartColors.tooltipBorder,
                      color: chartColors.tooltipText,
                      borderRadius: '0.75rem',
                      fontSize: '12px',
                    }}
                    itemStyle={{ color: chartColors.tooltipText }}
                  />
                  <Bar dataKey="question_count" fill={chartColors.purple} radius={[0, 4, 4, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </ChartContainer>
      </div>

      {/* Row 4: Quiz Status Distribution & User Admin Activity */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Chart 7: Quiz Status Distribution */}
        <ChartContainer
          title="Chart 7: Quiz Status Distribution"
          subtitle="Draft, published, scheduled, and archived configurations"
        >
          {quizStatusData.every((s) => s.count === 0) ? (
            <EmptyState title="No Quizzes Configured" message="Quizzes created across the system appear here." />
          ) : (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={quizStatusData} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={chartColors.grid} opacity={0.5} />
                  <XAxis dataKey="name" stroke={chartColors.text} fontSize={10} tickLine={false} />
                  <YAxis stroke={chartColors.text} fontSize={10} tickLine={false} allowDecimals={false} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: chartColors.tooltipBg,
                      borderColor: chartColors.tooltipBorder,
                      color: chartColors.tooltipText,
                      borderRadius: '0.75rem',
                      fontSize: '12px',
                    }}
                    itemStyle={{ color: chartColors.tooltipText }}
                  />
                  <Bar dataKey="count" fill={chartColors.emerald} radius={[6, 6, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </ChartContainer>

        {/* Chart 8: User Admin Activity */}
        <ChartContainer
          title="Chart 8: User Admin Operational Activity"
          subtitle="Quizzes authored and question bank contributions by admin"
        >
          {adminActivity.length === 0 ? (
            <EmptyState title="No User Admins" message="Provision User Admins in Administrator Management." />
          ) : (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={adminActivity} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={chartColors.grid} opacity={0.5} />
                  <XAxis dataKey="full_name" stroke={chartColors.text} fontSize={10} tickLine={false} />
                  <YAxis stroke={chartColors.text} fontSize={10} tickLine={false} allowDecimals={false} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: chartColors.tooltipBg,
                      borderColor: chartColors.tooltipBorder,
                      color: chartColors.tooltipText,
                      borderRadius: '0.75rem',
                      fontSize: '12px',
                    }}
                    itemStyle={{ color: chartColors.tooltipText }}
                  />
                  <Legend wrapperStyle={{ fontSize: '11px', paddingTop: '8px' }} />
                  <Bar dataKey="quizzes_created" name="Quizzes Created" fill="#8b5cf6" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="questions_created" name="Questions Authored" fill="#06b6d4" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </ChartContainer>
      </div>
    </div>
  );
}
