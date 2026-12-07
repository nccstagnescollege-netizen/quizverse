'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import {
  Sparkles,
  ShieldCheck,
  Cpu,
  Layers,
  ArrowRight,
  Database,
  CheckCircle2,
  Lock,
  Video,
  Zap,
  BarChart3,
  FileCheck2,
  KeyRound,
  Info,
} from 'lucide-react';
import { TopNavbar } from '@/components/layout/TopNavbar';
import { MobileNavigation } from '@/components/layout/MobileNavigation';
import { DashboardCard } from '@/components/ui/DashboardCard';
import { StatCard } from '@/components/ui/StatCard';
import { fetchBackendHealth } from '@/services/api';
import type { BackendHealthResponse } from '@/types';
import { useAuth } from '@/contexts/AuthContext';

// Lazy-load heavy 3D scene to prevent blocking main thread
const HeroScene = dynamic(() => import('@/components/3d/HeroScene'), {
  ssr: false,
  loading: () => (
    <div className="w-full h-full flex items-center justify-center">
      <div className="w-24 h-24 rounded-full border-2 border-brand-500/30 border-t-cyber-cyan animate-spin" />
    </div>
  ),
});

const PLATFORM_CAPABILITIES = [
  {
    title: 'Auto Generator & Section Authoring',
    description:
      'Generate balanced exams by academic unit, difficulty, and question type with custom quiz titles, categories, sections, or manual editing.',
    icon: Sparkles,
    accent: 'text-cyber-cyan bg-cyber-cyan/10 border-cyber-cyan/30',
  },
  {
    title: 'Live WebRTC & AI Proctoring',
    description:
      'Continuous camera, microphone, and desktop screen sharing monitored through both the exam hall and pre-submission verification until final submit.',
    icon: Video,
    accent: 'text-emerald-500 bg-emerald-500/10 border-emerald-500/30',
  },
  {
    title: 'Redis-Accelerated Exam Delivery',
    description:
      'Quiz bundles, sections, questions, and security policies are cached in Redis for rapid student launches alongside offline-resilient answer sync.',
    icon: Zap,
    accent: 'text-amber-500 bg-amber-500/10 border-amber-500/30',
  },
  {
    title: 'Lockdown & Anti-Cheating Guard',
    description:
      'Fullscreen enforcement, dynamic candidate watermarks, focus loss detection, screenshot capture deterrence, and Safe Exam Browser (SEB) support.',
    icon: Lock,
    accent: 'text-brand-500 bg-brand-500/10 border-brand-500/30',
  },
  {
    title: 'Automated Scoring & Scorecards',
    description:
      'Deterministic auto-grading for objective questions, rubric moderation for subjective answers, and instant downloadable PDF candidate scorecards.',
    icon: FileCheck2,
    accent: 'text-purple-500 bg-purple-500/10 border-purple-500/30',
  },
  {
    title: 'Analytics, Recordings & Audit Trails',
    description:
      'Real-time invigilator monitoring consoles, incident timelines, candidate media recordings, and complete RBAC-governed examination analytics.',
    icon: BarChart3,
    accent: 'text-cyan-500 bg-cyan-500/10 border-cyan-500/30',
  },
];

export default function LandingPage() {
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [healthData, setHealthData] = useState<BackendHealthResponse | null>(null);
  const [isCheckingHealth, setIsCheckingHealth] = useState(true);
  const { isAuthenticated, isSuperAdmin } = useAuth();
  const adminHref = isSuperAdmin ? '/super-admin/dashboard' : '/admin/dashboard';

  useEffect(() => {
    fetchBackendHealth()
      .then((data) => setHealthData(data))
      .finally(() => setIsCheckingHealth(false));
  }, []);

  return (
    <div className="min-h-screen flex flex-col bg-surface-base text-foreground bg-grid-pattern relative">
      {/* Background ambient lighting */}
      <div className="fixed inset-0 pointer-events-none bg-radial-glow z-0" />

      {/* Top Navigation */}
      <TopNavbar
        onToggleMobileMenu={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
        isMobileMenuOpen={isMobileMenuOpen}
      />

      {/* Mobile Drawer */}
      <MobileNavigation
        isOpen={isMobileMenuOpen}
        onClose={() => setIsMobileMenuOpen(false)}
      />

      {/* Main Content */}
      <main className="flex-1 relative z-10 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 md:py-16 w-full">
        {/* Hero Section */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 md:gap-12 items-center min-h-[500px]">
          {/* Left Column */}
          <div className="lg:col-span-7 space-y-5">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-mono font-medium border border-cyber-cyan/30 bg-cyber-cyan/10 text-cyber-cyan tracking-wide uppercase">
              <span className="w-1.5 h-1.5 rounded-full bg-cyber-cyan animate-ping" />
              QUIZVERSE &bull; Proctored Examination Suite
            </div>

            <h1 className="text-3xl sm:text-5xl lg:text-6xl font-extrabold font-display tracking-tight leading-tight text-foreground">
              High-Integrity <br />
              <span className="text-gradient">Online Examinations</span> &amp; Live Proctoring.
            </h1>

            <p className="text-sm sm:text-base text-muted-foreground max-w-xl leading-relaxed">
              An end-to-end digital assessment platform combining automated question paper generation,
              Redis-accelerated exam delivery, synchronized offline-safe answer submission, and
              continuous camera, microphone, and screen proctoring.
            </p>

            <div className="flex flex-wrap items-center gap-3 pt-2">
              <Link href="/exam" className="w-full sm:w-auto">
                <button
                  type="button"
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-6 py-3 rounded-xl bg-gradient-to-r from-brand-600 to-cyber-purple text-white text-xs sm:text-sm font-semibold shadow-glow-purple border border-purple-400/30 hover:scale-105 active:scale-95 transition-all cursor-pointer"
                >
                  <KeyRound className="w-4 h-4" />
                  <span>Candidate Exam Portal</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </Link>

              <Link
                href={isAuthenticated ? adminHref : '/login'}
                className="w-full sm:w-auto"
              >
                <button
                  type="button"
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-surface-elevated border border-surface-border text-foreground text-xs sm:text-sm font-medium hover:border-brand-500/40 transition-colors cursor-pointer"
                >
                  <ShieldCheck className="w-4 h-4 text-brand-500 dark:text-brand-400" />
                  <span>{isAuthenticated ? 'Administrator Suite' : 'Admin Sign In'}</span>
                </button>
              </Link>

              <Link href="/about" className="w-full sm:w-auto">
                <button
                  type="button"
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl border border-surface-border/70 text-muted-foreground hover:text-foreground text-xs sm:text-sm font-medium transition-colors cursor-pointer"
                >
                  <Info className="w-4 h-4" />
                  <span>About Platform</span>
                </button>
              </Link>
            </div>
          </div>

          {/* Right Column: 3D Canvas */}
          <div className="lg:col-span-5 h-[340px] sm:h-[420px] lg:h-[480px] relative rounded-3xl overflow-hidden glass-card border border-brand-500/20 shadow-glass-lg flex items-center justify-center">
            <div className="absolute top-4 left-4 z-10 flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-cyber-cyan animate-pulse" />
              <span className="text-[10px] font-mono uppercase tracking-wider text-slate-300">
                Interactive 3D Core
              </span>
            </div>

            <HeroScene />

            <div className="absolute bottom-4 right-4 z-10 text-[9px] text-slate-400 font-mono">
              WebGL 2.0 &bull; Reduced Motion Supported
            </div>
          </div>
        </div>

        {/* Capabilities Grid */}
        <section className="mt-16 md:mt-24 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
            <div>
              <span className="text-xs font-mono uppercase text-brand-500 dark:text-brand-400 font-semibold tracking-wider">
                Core Capabilities
              </span>
              <h2 className="text-2xl sm:text-3xl font-display font-bold text-foreground mt-1">
                Built for Secure High-Concurrency Assessments
              </h2>
            </div>
            <Link
              href="/about"
              className="inline-flex items-center gap-1.5 text-xs font-medium text-cyber-cyan hover:underline"
            >
              <span>Explore full architecture</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 md:gap-6">
            {PLATFORM_CAPABILITIES.map((cap) => {
              const Icon = cap.icon;
              return (
                <DashboardCard key={cap.title} className="space-y-3 border border-surface-border">
                  <div className={`w-10 h-10 rounded-xl border flex items-center justify-center ${cap.accent}`}>
                    <Icon className="w-5 h-5" />
                  </div>
                  <h3 className="text-sm sm:text-base font-semibold text-foreground">
                    {cap.title}
                  </h3>
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    {cap.description}
                  </p>
                </DashboardCard>
              );
            })}
          </div>
        </section>

        {/* Architecture & Live System Telemetry */}
        <section className="mt-16 md:mt-24 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
            <div>
              <span className="text-xs font-mono uppercase text-brand-500 dark:text-brand-400 font-semibold tracking-wider">
                Live Infrastructure
              </span>
              <h2 className="text-2xl sm:text-3xl font-display font-bold text-foreground mt-1">
                Platform Architecture Matrix
              </h2>
            </div>
            <div className="flex items-center gap-2 text-xs font-mono text-muted-foreground">
              <span
                className={`w-2 h-2 rounded-full ${
                  healthData?.data?.status === 'healthy'
                    ? 'bg-emerald-500 animate-pulse'
                    : isCheckingHealth
                    ? 'bg-amber-400 animate-pulse'
                    : 'bg-slate-400'
                }`}
              />
              {isCheckingHealth
                ? 'Checking API Health...'
                : healthData?.data?.status === 'healthy'
                ? 'API Services Online'
                : 'API Standby'}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 md:gap-6">
            <StatCard
              label="Frontend Engine"
              value="Next.js 14"
              subtitle="App Router · TypeScript · Tailwind"
              icon={Layers}
              variant="cyan"
              trend="Vercel"
            />

            <StatCard
              label="Backend API"
              value="FastAPI"
              subtitle={
                isCheckingHealth
                  ? 'Probing health endpoint...'
                  : healthData?.data?.status === 'healthy'
                  ? 'FastAPI Online & Ready'
                  : 'FastAPI Standby'
              }
              icon={Cpu}
              variant="brand"
              trend={healthData?.data?.version ? `v${healthData.data.version}` : 'Python 3.13'}
            />

            <StatCard
              label="Database & Cache"
              value="PG + Redis"
              subtitle="PostgreSQL RLS + Upstash Quiz Cache"
              icon={Database}
              variant="purple"
              trend="Low Latency"
            />

            <StatCard
              label="Security & Proctoring"
              value="Zero-Trust"
              subtitle="WebRTC Cam/Mic/Screen + SEB + RLS"
              icon={Lock}
              variant="emerald"
              trend="Active"
            />
          </div>

          {/* Diagnostics Box */}
          <DashboardCard glow="brand" className="mt-6 border border-brand-500/20">
            <div className="flex items-center gap-2.5 mb-3">
              <CheckCircle2 className="w-4 h-4 text-emerald-500" />
              <h3 className="text-sm font-semibold text-foreground">Verified Runtime & Exam Safeguards</h3>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs font-mono">
              <div className="p-3 rounded-xl bg-surface-base border border-surface-border">
                <span className="text-muted-foreground block mb-0.5">Exam Sync &amp; Recovery</span>
                <span className="text-foreground">Batch Sync + Offline Queue</span>
              </div>
              <div className="p-3 rounded-xl bg-surface-base border border-surface-border">
                <span className="text-muted-foreground block mb-0.5">Health API Probe</span>
                <span className="text-cyber-cyan">GET /api/v1/health</span>
              </div>
              <div className="p-3 rounded-xl bg-surface-base border border-surface-border">
                <span className="text-muted-foreground block mb-0.5">Pre-Submit Verification</span>
                <span className="text-emerald-500 dark:text-emerald-400">Continuous Media Lock Until Submit</span>
              </div>
            </div>
          </DashboardCard>
        </section>
      </main>

      {/* Footer */}
      <footer className="border-t border-surface-border bg-surface-base/90 py-8 relative z-10 mt-16">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-muted-foreground">
          <div className="flex items-center gap-2">
            <span className="font-bold text-foreground">QUIZVERSE</span>
            <span>&bull;</span>
            <span>Enterprise Proctored Assessment Platform</span>
          </div>
          <div className="flex items-center gap-5 font-mono">
            <Link href="/exam" className="hover:text-foreground transition-colors">
              Exam Portal
            </Link>
            <Link href="/about" className="hover:text-foreground transition-colors">
              About
            </Link>
            <Link href={isAuthenticated ? adminHref : '/login'} className="hover:text-foreground transition-colors">
              {isAuthenticated ? 'Dashboard' : 'Admin Login'}
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
