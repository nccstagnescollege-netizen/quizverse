'use client';

import React from 'react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Legend,
  PieChart,
  Pie,
  Cell,
  LineChart,
  Line,
  AreaChart,
  Area,
} from 'recharts';

import { useTheme } from '@/contexts/ThemeContext';

const SCORE_COLORS = [
  '#ef4444',
  '#f97316',
  '#f59e0b',
  '#eab308',
  '#84cc16',
  '#22c55e',
  '#10b981',
  '#06b6d4',
  '#3b82f6',
  '#8b5cf6',
];

export function PassFailDonutChart({
  passedCount,
  failedCount,
}: {
  passedCount: number;
  failedCount: number;
}) {
  const { chartColors } = useTheme();
  return (
    <ResponsiveContainer width="100%" height="100%">
      <PieChart>
        <Pie
          data={[
            { name: 'Passed', value: passedCount },
            { name: 'Failed', value: failedCount },
          ]}
          dataKey="value"
          nameKey="name"
          cx="50%"
          cy="50%"
          innerRadius={55}
          outerRadius={80}
          paddingAngle={5}
        >
          <Cell fill="#10b981" />
          <Cell fill="#f43f5e" />
        </Pie>
        <Tooltip
          contentStyle={{
            backgroundColor: chartColors.tooltipBg,
            borderColor: chartColors.tooltipBorder,
            color: chartColors.tooltipText,
            borderRadius: '12px',
          }}
          itemStyle={{ color: chartColors.tooltipText }}
        />
        <Legend verticalAlign="bottom" height={36} />
      </PieChart>
    </ResponsiveContainer>
  );
}

export function OverviewTrajectoryChart({ dataPoints }: { dataPoints: any[] }) {
  const { chartColors } = useTheme();
  return (
    <ResponsiveContainer width="100%" height="100%">
      <AreaChart data={dataPoints}>
        <defs>
          <linearGradient id="colorAttempts" x1="0" y1="0" x2="0" y2="1">
            <stop offset="5%" stopColor="#06b6d4" stopOpacity={0.4} />
            <stop offset="95%" stopColor="#06b6d4" stopOpacity={0} />
          </linearGradient>
          <linearGradient id="colorCompleted" x1="0" y1="0" x2="0" y2="1">
            <stop offset="5%" stopColor="#10b981" stopOpacity={0.4} />
            <stop offset="95%" stopColor="#10b981" stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid strokeDasharray="3 3" stroke={chartColors.grid} />
        <XAxis dataKey="date" stroke={chartColors.text} textAnchor="end" fontSize={10} />
        <YAxis stroke={chartColors.text} fontSize={10} allowDecimals={false} />
        <Tooltip
          contentStyle={{
            backgroundColor: chartColors.tooltipBg,
            borderColor: chartColors.tooltipBorder,
            color: chartColors.tooltipText,
            borderRadius: '12px',
          }}
          itemStyle={{ color: chartColors.tooltipText }}
        />
        <Legend verticalAlign="top" height={36} />
        <Area
          type="monotone"
          dataKey="attempts_started"
          name="Started Attempts"
          stroke="#06b6d4"
          fillOpacity={1}
          fill="url(#colorAttempts)"
        />
        <Area
          type="monotone"
          dataKey="attempts_submitted"
          name="Submitted Attempts"
          stroke="#10b981"
          fillOpacity={1}
          fill="url(#colorCompleted)"
        />
      </AreaChart>
    </ResponsiveContainer>
  );
}

export function PassFailTimelineChart({ data }: { data: any[] }) {
  const { chartColors } = useTheme();
  return (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={data}>
        <CartesianGrid strokeDasharray="3 3" stroke={chartColors.grid} />
        <XAxis dataKey="date" stroke={chartColors.text} fontSize={10} />
        <YAxis stroke={chartColors.text} fontSize={10} allowDecimals={false} />
        <Tooltip
          contentStyle={{
            backgroundColor: chartColors.tooltipBg,
            borderColor: chartColors.tooltipBorder,
            color: chartColors.tooltipText,
            borderRadius: '12px',
          }}
          itemStyle={{ color: chartColors.tooltipText }}
        />
        <Legend verticalAlign="top" height={36} />
        <Bar dataKey="passed" name="Passed" fill="#10b981" radius={[4, 4, 0, 0]} />
        <Bar dataKey="failed" name="Failed" fill="#f43f5e" radius={[4, 4, 0, 0]} />
      </BarChart>
    </ResponsiveContainer>
  );
}

export function ScoreDistributionChart({ scoreBands }: { scoreBands: any[] }) {
  const { chartColors } = useTheme();
  return (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={scoreBands}>
        <CartesianGrid strokeDasharray="3 3" stroke={chartColors.grid} />
        <XAxis dataKey="band" stroke={chartColors.text} fontSize={10} />
        <YAxis stroke={chartColors.text} fontSize={10} allowDecimals={false} />
        <Tooltip
          contentStyle={{
            backgroundColor: chartColors.tooltipBg,
            borderColor: chartColors.tooltipBorder,
            color: chartColors.tooltipText,
            borderRadius: '12px',
          }}
          itemStyle={{ color: chartColors.tooltipText }}
          formatter={(val: any, _name: any, item: any) => [
            `${val} students (${item.payload.percentage}%)`,
            'Students',
          ]}
        />
        <Bar dataKey="count" radius={[6, 6, 0, 0]}>
          {scoreBands.map((_entry, index) => (
            <Cell key={`cell-${index}`} fill={SCORE_COLORS[index % SCORE_COLORS.length]} />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

export function HistoricalTrendsChart({ dataPoints }: { dataPoints: any[] }) {
  const { chartColors } = useTheme();
  return (
    <ResponsiveContainer width="100%" height="100%">
      <LineChart data={dataPoints}>
        <CartesianGrid strokeDasharray="3 3" stroke={chartColors.grid} />
        <XAxis dataKey="date" stroke={chartColors.text} fontSize={10} />
        <YAxis stroke={chartColors.text} fontSize={10} allowDecimals={false} />
        <Tooltip
          contentStyle={{
            backgroundColor: chartColors.tooltipBg,
            borderColor: chartColors.tooltipBorder,
            color: chartColors.tooltipText,
            borderRadius: '12px',
          }}
          itemStyle={{ color: chartColors.tooltipText }}
        />
        <Legend verticalAlign="top" height={36} />
        <Line
          type="monotone"
          dataKey="attempts_started"
          name="Started Attempts"
          stroke="#06b6d4"
          strokeWidth={2}
          dot={{ r: 3 }}
        />
        <Line
          type="monotone"
          dataKey="attempts_submitted"
          name="Submitted Attempts"
          stroke="#10b981"
          strokeWidth={2}
          dot={{ r: 3 }}
        />
        <Line
          type="monotone"
          dataKey="results_published"
          name="Results Published"
          stroke="#f59e0b"
          strokeWidth={2}
          strokeDasharray="5 5"
        />
      </LineChart>
    </ResponsiveContainer>
  );
}
