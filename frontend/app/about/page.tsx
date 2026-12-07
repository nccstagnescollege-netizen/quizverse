'use client';

import { useState } from 'react';
import Link from 'next/link';
import {
  Layers,
  ShieldCheck,
  ArrowLeft,
  ArrowRight,
  Cpu,
  Database,
  Video,
  Sparkles,
  Lock,
  FileCheck2,
  KeyRound,
  CheckCircle2,
} from 'lucide-react';
import { TopNavbar } from '@/components/layout/TopNavbar';
import { MobileNavigation } from '@/components/layout/MobileNavigation';
import { DashboardCard } from '@/components/ui/DashboardCard';
import { PageHeader } from '@/components/ui/PageHeader';
import { Breadcrumb } from '@/components/ui/Breadcrumb';

const ARCHITECTURE_PILLARS = [
  {
    title: 'Spatial & Responsive Web App',
    description:
      'Built on Next.js 14 App Router, TypeScript, Tailwind CSS, and React Three Fiber with adaptive light/dark themes across desktop and mobile viewports.',
    icon: Layers,
    glow: 'cyan' as const,
    iconColor: 'text-cyber-cyan',
  },
  {
    title: 'High-Concurrency FastAPI Core',
    description:
      'Powered by FastAPI on Python 3.13 with Pydantic v2 validation, async SQL hot paths for exam answer batching, and WebRTC signaling.',
    icon: Cpu,
    glow: 'brand' as const,
    iconColor: 'text-brand-500 dark:text-brand-400',
  },
  {
    title: 'PostgreSQL + Upstash Redis',
    description:
      'Authoritative storage in Supabase PostgreSQL with Alembic migrations and RLS, paired with Redis caching for shared quiz bundles, questions, and security policies.',
    icon: Database,
    glow: 'purple' as const,
    iconColor: 'text-purple-500 dark:text-purple-400',
  },
  {
    title: 'Continuous Proctoring & Lockdown',
    description:
      'Live WebRTC camera, microphone, and desktop screen sharing persists from exam launch through Pre-Submission Verification until final submission completes.',
    icon: Video,
    glow: 'cyan' as const,
    iconColor: 'text-emerald-500 dark:text-emerald-400',
  },
];

const WORKFLOW_STAGES = [
  {
    step: '01',
    title: 'Question Bank & Quiz Authoring',
    detail:
      'Organize syllabus hierarchies (Institutions, Programmes, Sessions, Semesters, Subjects, Units, Chapters, Topics), import questions in bulk, and create papers via Manual Authoring or the Automated Quiz Generator with custom titles, categories, and section allocation.',
    icon: Sparkles,
  },
  {
    step: '02',
    title: 'Publishing, Invitations & Policies',
    detail:
      'Freeze immutable quiz versions, configure randomization, browser lockdown, Safe Exam Browser (SEB), and AI/WebRTC proctoring policies, and issue public or targeted invitation links with custom candidate registration forms.',
    icon: Lock,
  },
  {
    step: '03',
    title: 'Exam Delivery & Pre-Submit Verification',
    detail:
      'Candidates complete device readiness checks, fetch sanitized questions rapidly from Redis, auto-save answers with offline queue fallback, retain active camera/mic/screen monitoring during review, and finalize with duplicate-click protection.',
    icon: CheckCircle2,
  },
  {
    step: '04',
    title: 'Evaluation, Analytics & Scorecards',
    detail:
      'Instant auto-evaluation for objective items, rubric-based grading and moderation for subjective responses, detailed analytics dashboards, proctoring recordings, and downloadable candidate PDF scorecards.',
    icon: FileCheck2,
  },
];

export default function AboutPage() {
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);

  return (
    <div className="min-h-screen flex flex-col bg-surface-base text-foreground bg-grid-pattern relative">
      <div className="fixed inset-0 pointer-events-none bg-radial-glow z-0" />

      <TopNavbar
        onToggleMobileMenu={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
        isMobileMenuOpen={isMobileMenuOpen}
      />

      <MobileNavigation
        isOpen={isMobileMenuOpen}
        onClose={() => setIsMobileMenuOpen(false)}
      />

      <main className="flex-1 relative z-10 max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-8 w-full">
        <Breadcrumb items={[{ label: 'About' }]} />

        <PageHeader
          title="About QUIZVERSE"
          description="Architecture, security controls, and end-to-end assessment lifecycle powering QUIZVERSE."
          badge={
            <span className="px-2.5 py-0.5 rounded-full text-[10px] font-mono uppercase tracking-wider bg-brand-500/15 border border-brand-500/30 text-brand-500 dark:text-brand-300">
              Platform Specification
            </span>
          }
        />

        {/* Architecture Pillars */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {ARCHITECTURE_PILLARS.map((pillar) => {
            const Icon = pillar.icon;
            return (
              <DashboardCard key={pillar.title} glow={pillar.glow} className="space-y-2.5">
                <Icon className={`w-6 h-6 ${pillar.iconColor}`} />
                <h3 className="text-base font-semibold text-foreground">{pillar.title}</h3>
                <p className="text-xs text-muted-foreground leading-relaxed">{pillar.description}</p>
              </DashboardCard>
            );
          })}
        </div>

        {/* End-to-End Assessment Workflow */}
        <DashboardCard className="p-6 md:p-8 space-y-5">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-emerald-500" />
            <h2 className="text-base font-semibold text-foreground">
              End-to-End Assessment Lifecycle
            </h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {WORKFLOW_STAGES.map((stage) => {
              const Icon = stage.icon;
              return (
                <div
                  key={stage.step}
                  className="p-4 rounded-xl bg-surface-elevated/60 border border-surface-border space-y-2"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-mono font-bold text-cyber-cyan">
                      STAGE {stage.step}
                    </span>
                    <Icon className="w-4 h-4 text-brand-500 dark:text-brand-400" />
                  </div>
                  <h3 className="text-sm font-semibold text-foreground">{stage.title}</h3>
                  <p className="text-xs text-muted-foreground leading-relaxed">{stage.detail}</p>
                </div>
              );
            })}
          </div>

          <div className="pt-3 border-t border-surface-border flex flex-wrap items-center justify-between gap-4">
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 text-xs font-medium text-cyber-cyan hover:underline"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back to Platform Overview</span>
            </Link>

            <Link
              href="/exam"
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-brand-600 to-cyber-purple text-white text-xs font-semibold shadow-glow-purple hover:opacity-95 transition-opacity"
            >
              <KeyRound className="w-3.5 h-3.5" />
              <span>Go to Candidate Exam Portal</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
        </DashboardCard>
      </main>
    </div>
  );
}
