'use client';

import React, { useState, useEffect } from 'react';
import {
  BarChart3,
  Download,
  ShieldCheck,
  AlertTriangle,
  Clock,
  PieChart,
  CheckCircle2,
} from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import {
  securityCenterService,
  SecurityReportsData,
} from '@/services/securityCenterService';
import { StatCard } from '@/components/ui/StatCard';

export default function SecurityCenterReportsPage() {
  const { token } = useAuth();
  const [reports, setReports] = useState<SecurityReportsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchReports = async () => {
    if (!token) return;
    try {
      setError(null);
      setLoading(true);
      const data = await securityCenterService.getSecurityReports(token);
      setReports(data);
    } catch (err: any) {
      setError(err.message || 'Failed to fetch security analytics reports.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchReports();
  }, [token]);

  const handleExportJSON = () => {
    if (!reports) return;
    const blob = new Blob([JSON.stringify(reports, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `quizverse_security_report.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportCSV = () => {
    if (!reports) return;
    let csv = 'Category,Count\n';
    Object.entries(reports.incident_category_breakdown || {}).forEach(([cat, cnt]) => {
      csv += `"${cat}",${cnt}\n`;
    });
    csv += '\nSeverity,Count\n';
    Object.entries(reports.incident_severity_breakdown || {}).forEach(([sev, cnt]) => {
      csv += `"${sev}",${cnt}\n`;
    });
    csv += `\nTotal Timeline Events,${reports.total_events_count}\n`;
    csv += `Examination Recovery Rate,${reports.examination_recovery_rate}%\n`;
    csv += `Network Interruption Rate,${reports.network_interruption_rate}%\n`;
    csv += `False Positive Rate,${reports.false_positive_rate}%\n`;

    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `quizverse_security_report.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const totalIncidents = Object.values(reports?.incident_category_breakdown || {}).reduce((acc, v) => acc + v, 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-display font-bold text-foreground flex items-center gap-2">
            <BarChart3 className="w-5 h-5 text-emerald-500" />
            <span>Security Analytics, Compliance & Incident Reports</span>
          </h2>
          <p className="text-xs text-muted-foreground">
            Empirical incident distribution, false positive rates, recovery rates, and policy adherence.
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            onClick={handleExportCSV}
            className="flex items-center gap-1 px-3 py-1.5 rounded-xl border border-surface-border text-xs font-medium hover:bg-surface-surface transition-colors"
          >
            <Download className="w-3.5 h-3.5" />
            <span>CSV</span>
          </button>
          <button
            onClick={handleExportJSON}
            className="flex items-center gap-1 px-3 py-1.5 rounded-xl border border-surface-border text-xs font-medium hover:bg-surface-surface transition-colors"
          >
            <Download className="w-3.5 h-3.5" />
            <span>JSON</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/30 text-red-600 dark:text-red-400 text-xs sm:text-sm flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {loading ? (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[...Array(4)].map((_, i) => (
            <div key={i} className="h-28 rounded-2xl glass-card border border-surface-border animate-pulse" />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <StatCard
            label="Security Timeline Events"
            value={reports?.total_events_count ?? 0}
            icon={BarChart3}
            variant="purple"
            description={`${totalIncidents} total flagged incidents`}
          />
          <StatCard
            label="Recovery Rate"
            value={`${reports?.examination_recovery_rate ?? 0}%`}
            icon={CheckCircle2}
            variant="emerald"
            description="Resumed interrupted sessions"
          />
          <StatCard
            label="Network Drop Rate"
            value={`${reports?.network_interruption_rate ?? 0}%`}
            icon={Clock}
            variant="cyan"
            description="Share of network-related incidents"
          />
          <StatCard
            label="False Positive Rate"
            value={`${reports?.false_positive_rate ?? 0}%`}
            icon={ShieldCheck}
            variant="brand"
            description="Discounted non-violating flags"
          />
        </div>
      )}

      {/* Incidents Breakdown by Category & Severity */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="glass-card rounded-2xl p-5 border border-surface-border">
          <h3 className="font-display font-bold text-sm sm:text-base text-foreground mb-4 flex items-center gap-2">
            <PieChart className="w-4 h-4 text-brand-500" />
            <span>Incidents by Category</span>
          </h3>

          {Object.keys(reports?.incident_category_breakdown || {}).length === 0 ? (
            <p className="text-xs text-muted-foreground">No incident category records found.</p>
          ) : (
            <div className="space-y-3">
              {Object.entries(reports?.incident_category_breakdown || {}).map(([cat, count]) => {
                const total = totalIncidents || 1;
                const pct = Math.round((count / total) * 100);
                return (
                  <div key={cat} className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span className="font-semibold text-foreground capitalize">
                        {cat.replace(/_/g, ' ')}
                      </span>
                      <span className="font-mono text-muted-foreground">
                        {count} ({pct}%)
                      </span>
                    </div>
                    <div className="w-full h-2 rounded-full bg-surface-surface overflow-hidden">
                      <div
                        className="h-full bg-brand-500 rounded-full transition-all duration-500"
                        style={{ width: `${Math.max(pct, 4)}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="glass-card rounded-2xl p-5 border border-surface-border">
          <h3 className="font-display font-bold text-sm sm:text-base text-foreground mb-4 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-500" />
            <span>Incidents by Severity</span>
          </h3>

          {Object.keys(reports?.incident_severity_breakdown || {}).length === 0 ? (
            <p className="text-xs text-muted-foreground">No severity breakdown records found.</p>
          ) : (
            <div className="space-y-3">
              {Object.entries(reports?.incident_severity_breakdown || {}).map(([sev, count]) => {
                const total = totalIncidents || 1;
                const pct = Math.round((count / total) * 100);
                const lower = sev.toLowerCase();
                const color =
                  lower.includes('4') || lower.includes('critical')
                    ? 'bg-red-500'
                    : lower.includes('3') || lower.includes('high')
                    ? 'bg-amber-500'
                    : lower.includes('2') || lower.includes('medium')
                    ? 'bg-yellow-500'
                    : 'bg-emerald-500';

                return (
                  <div key={sev} className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span className="font-semibold text-foreground uppercase">{sev}</span>
                      <span className="font-mono text-muted-foreground">
                        {count} ({pct}%)
                      </span>
                    </div>
                    <div className="w-full h-2 rounded-full bg-surface-surface overflow-hidden">
                      <div
                        className={`h-full ${color} rounded-full transition-all duration-500`}
                        style={{ width: `${Math.max(pct, 4)}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
