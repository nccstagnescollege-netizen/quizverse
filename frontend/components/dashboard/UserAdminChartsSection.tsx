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
import { DashboardCard } from '@/components/ui/DashboardCard';
import { ChartContainer } from '@/components/ui/ChartContainer';
import { EmptyState } from '@/components/ui/EmptyState';
import { ResponsiveTable, TableColumn } from '@/components/ui/ResponsiveTable';

const CHART_COLORS = ['#06b6d4', '#10b981', '#8b5cf6', '#f59e0b', '#ec4899'];

export interface UserAdminChartsProps {
  quizPeriod: 'daily' | 'weekly' | 'monthly';
  setQuizPeriod: (p: 'daily' | 'weekly' | 'monthly') => void;
  studentPeriod: 'daily' | 'weekly' | 'monthly';
  setStudentPeriod: (p: 'daily' | 'weekly' | 'monthly') => void;
  quizTrends: any[];
  studentTrends: any[];
  completionData: any[];
  scoreData: any[];
  performanceData: any[];
  performanceColumns: TableColumn<any>[];
  difficultyData: any[];
}

export default function UserAdminChartsSection({
  quizPeriod,
  setQuizPeriod,
  studentPeriod,
  setStudentPeriod,
  quizTrends,
  studentTrends,
  completionData,
  scoreData,
  performanceData,
  performanceColumns,
  difficultyData,
}: UserAdminChartsProps) {
  const { chartColors } = useTheme();

  return (
    <div className="space-y-6 pt-2">
      <div className="flex items-center justify-between">
        <h2 className="text-base sm:text-lg font-display font-bold text-white tracking-tight flex items-center gap-2">
          <BarChart3 className="w-5 h-5 text-cyan-400" />
          Scoped Visualizations &amp; Candidate Metrics
        </h2>
        <span className="text-xs text-slate-400 font-mono hidden sm:inline">
          Data strictly isolated to your authorized quizzes
        </span>
      </div>

      {/* Row 1: My Quiz Creation Trends & Student Participation Trends */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Chart 1: My Quiz Creation Trends */}
        <ChartContainer
          title="Chart 1: My Quiz Creation Trends"
          subtitle="Quizzes authored over time"
          actions={
            <div className="flex items-center bg-surface-base p-1 rounded-lg border border-surface-border text-[11px]">
              {(['daily', 'weekly', 'monthly'] as const).map((p) => (
                <button
                  key={p}
                  onClick={() => setQuizPeriod(p)}
                  className={`px-2 py-0.5 rounded capitalize transition-colors ${
                    quizPeriod === p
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
          {quizTrends.every((t) => t.count === 0) ? (
            <EmptyState title="No Quizzes Authored" message="Author your first quiz to generate trend records." />
          ) : (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={quizTrends} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                  <defs>
                    <linearGradient id="cyanArea" x1="0" y1="0" x2="0" y2="1">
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
                    name="Quizzes Created"
                    stroke="#06b6d4"
                    strokeWidth={2}
                    fillOpacity={1}
                    fill="url(#cyanArea)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </ChartContainer>

        {/* Chart 2: My Student Participation Trends */}
        <ChartContainer
          title="Chart 2: Candidate Participation Trends"
          subtitle="Attempts & unique students in your quizzes"
          actions={
            <div className="flex items-center bg-surface-base p-1 rounded-lg border border-surface-border text-[11px]">
              {(['daily', 'weekly', 'monthly'] as const).map((p) => (
                <button
                  key={p}
                  onClick={() => setStudentPeriod(p)}
                  className={`px-2 py-0.5 rounded capitalize transition-colors ${
                    studentPeriod === p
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
          {studentTrends.every((t) => t.attempts === 0) ? (
            <EmptyState title="No Student Attempts" message="Invite candidates to start generating participation telemetry." />
          ) : (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={studentTrends} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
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
      </div>

      {/* Row 2: Completion Rates & Score Distribution */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Chart 3: My Quiz Completion Rates */}
        <ChartContainer
          title="Chart 3: My Quiz Completion Rates"
          subtitle="Attempt status across your authorized quizzes"
        >
          {completionData.length === 0 ? (
            <EmptyState title="No Completion Data" message="No examinations have concluded on your quizzes yet." />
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

        {/* Chart 4: My Score Distribution */}
        <ChartContainer
          title="Chart 4: My Examination Score Ranges"
          subtitle="Candidate score brackets on your papers"
        >
          {scoreData.every((s) => s.count === 0) ? (
            <EmptyState title="No Scores Recorded" message="Scores will populate as students complete attempts." />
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
                  <Bar dataKey="count" fill={chartColors.emerald} radius={[6, 6, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </ChartContainer>
      </div>

      {/* Row 3: Performance Comparison & Difficulty Distribution */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Chart 5: Performance Comparison Table */}
        <DashboardCard
          title="Chart 5: My Quiz Performance Comparison"
          subtitle="Comparative attempts, averages, and pass rates"
          className="overflow-hidden"
        >
          {performanceData.length === 0 ? (
            <EmptyState title="No Quizzes Configured" message="Create a quiz to view comparative performance." />
          ) : (
            <div className="h-64 overflow-y-auto">
              <ResponsiveTable
                data={performanceData}
                columns={performanceColumns}
                keyExtractor={(item) => item.quiz_id}
              />
            </div>
          )}
        </DashboardCard>

        {/* Chart 6: Question Difficulty Distribution */}
        <ChartContainer
          title="Chart 6: Question Difficulty Distribution"
          subtitle="Easy, Medium, and Hard balance across your quizzes"
        >
          {difficultyData.every((d) => d.count === 0) ? (
            <EmptyState title="No Questions Linked" message="Add questions to your quizzes to inspect difficulty ratios." />
          ) : (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={difficultyData} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={chartColors.grid} opacity={0.5} />
                  <XAxis dataKey="difficulty" stroke={chartColors.text} fontSize={10} tickLine={false} />
                  <YAxis stroke={chartColors.text} fontSize={10} tickLine={false} allowDecimals={false} />
                  <Tooltip
                    formatter={(val: any, _name: any, item: any) => [
                      `${val} questions (${item.payload.percentage}%)`,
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
                  <Bar dataKey="count" fill={chartColors.purple} radius={[6, 6, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </ChartContainer>
      </div>
    </div>
  );
}
