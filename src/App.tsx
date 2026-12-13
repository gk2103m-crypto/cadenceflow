import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  FileCode2,
  Gauge,
  GitBranch,
  Layers,
  Menu,
  Moon,
  Plus,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Sun,
  Users,
  X,
} from 'lucide-react';
import { motion } from 'motion/react';
import type { OrchestratorStateSnapshot } from '../shared/types';
import { api } from './lib/api';
import { ArchitectureDiagrams } from './components/ArchitectureDiagrams';
import { CaptureLeadModal } from './components/CaptureLeadModal';
import { ConflictWebhookLab } from './components/ConflictWebhookLab';
import { CustomerJourneys } from './components/CustomerJourneys';
import { LoadTestBenchmark } from './components/LoadTestBenchmark';
import { OverviewMonitor } from './components/OverviewMonitor';
import { WorkflowStudio } from './components/WorkflowStudio';

type NavTab =
  | 'overview'
  | 'journeys'
  | 'studio'
  | 'queue'
  | 'loadtest'
  | 'lab'
  | 'architecture';

const NAV_ITEMS: Array<{
  id: NavTab;
  label: string;
  breadcrumb: string;
  icon: React.ComponentType<{ className?: string }>;
  secondary?: boolean;
}> = [
  {
    id: 'overview',
    label: 'Dashboard',
    breadcrumb: 'Operations / Dashboard',
    icon: Activity,
  },
  {
    id: 'journeys',
    label: 'Leads',
    breadcrumb: 'Lifecycle / Leads & 360° Timeline',
    icon: Users,
  },
  {
    id: 'studio',
    label: 'Workflows',
    breadcrumb: 'Automation / Workflows & Rules',
    icon: GitBranch,
  },
  {
    id: 'queue',
    label: 'Queue',
    breadcrumb: 'Infrastructure / Partitioned Queue & Executions',
    icon: Layers,
  },
  {
    id: 'loadtest',
    label: 'Load Test',
    breadcrumb: 'Benchmarks / 1,000-Lead Stress Test',
    icon: Gauge,
  },
  {
    id: 'lab',
    label: 'Audit Log',
    breadcrumb: 'Resilience / Conflict Lab & Audit Log',
    icon: ShieldAlert,
  },
  {
    id: 'architecture',
    label: 'Architecture',
    breadcrumb: 'Documentation / Architecture & Sequences',
    icon: FileCode2,
    secondary: true,
  },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('overview');
  const [state, setState] = useState<OrchestratorStateSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedLeadId, setSelectedLeadId] = useState<string | null>(null);
  const [captureOpen, setCaptureOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const saved = localStorage.getItem('cadenceflow-theme');
    if (saved) return saved === 'dark';
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
  });

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) {
      root.classList.add('dark');
      localStorage.setItem('cadenceflow-theme', 'dark');
    } else {
      root.classList.remove('dark');
      localStorage.setItem('cadenceflow-theme', 'light');
    }
  }, [darkMode]);

  const fetchState = useCallback(async () => {
    try {
      const data = await api.getState(150);
      setState(data);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach orchestration backend');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchState();
    const es = new EventSource('/api/stream');
    es.addEventListener('state_changed', () => {
      void fetchState();
    });
    return () => {
      es.close();
    };
  }, [fetchState]);

  const handleSelectLead = (leadId: string) => {
    setSelectedLeadId(leadId);
    setActiveTab('journeys');
  };

  const handleResetDemos = async () => {
    setResetting(true);
    try {
      const fresh = await api.resetDemos();
      setState(fresh);
      setSelectedLeadId(fresh.leads[0]?.id || null);
    } finally {
      setResetting(false);
    }
  };

  const currentNav = NAV_ITEMS.find((n) => n.id === activeTab) || NAV_ITEMS[0];
  const primaryNav = NAV_ITEMS.filter((item) => !item.secondary);
  const secondaryNav = NAV_ITEMS.filter((item) => item.secondary);

  return (
    <div className="min-h-screen flex liquid-mesh-bg text-slate-900 dark:text-slate-100 transition-colors duration-300">
      {/* Mobile Sidebar Backdrop */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-30 bg-slate-950/50 backdrop-blur-xs lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      {/* Left Glass Sidebar Nav */}
      <aside
        className={`fixed lg:sticky lg:top-0 lg:h-screen inset-y-0 left-0 z-40 w-64 p-3 transition-transform duration-200 lg:translate-x-0 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="h-full glass-card flex flex-col justify-between overflow-hidden">
          <div className="flex flex-col min-h-0">
            <div className="h-16 px-4 border-b border-white/30 dark:border-white/10 flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-indigo-500 via-violet-500 to-sky-500 flex items-center justify-center shadow-md shadow-indigo-500/25 shrink-0">
                  <Sparkles className="w-4 h-4 text-white" />
                </div>
                <div className="min-w-0">
                  <span className="font-display text-base font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap block">
                    CadenceFlow
                  </span>
                  <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400 block -mt-0.5">
                    Journey Engine
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="lg:hidden p-1.5 text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white rounded-xl"
                aria-label="Close navigation"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <nav className="p-3 space-y-1 overflow-y-auto" aria-label="Primary Navigation">
              {primaryNav.map((item) => {
                const Icon = item.icon;
                const isActive = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-xl transition-all duration-200 whitespace-nowrap ${
                      isActive
                        ? 'bg-gradient-to-r from-indigo-500/20 via-violet-500/15 to-sky-500/15 text-indigo-700 dark:text-white border border-indigo-400/30 dark:border-white/20 shadow-sm'
                        : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-white/40 dark:hover:bg-white/10 border border-transparent'
                    }`}
                  >
                    <Icon
                      className={`w-4 h-4 shrink-0 transition-colors ${
                        isActive
                          ? 'text-indigo-600 dark:text-sky-300'
                          : 'text-slate-400 dark:text-slate-400'
                      }`}
                    />
                    <span className="truncate">{item.label}</span>
                  </button>
                );
              })}

              <div className="my-2 border-t border-white/30 dark:border-white/10" />

              {secondaryNav.map((item) => {
                const Icon = item.icon;
                const isActive = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 px-3.5 py-2 text-xs font-medium rounded-xl transition-all duration-200 whitespace-nowrap ${
                      isActive
                        ? 'bg-gradient-to-r from-indigo-500/20 via-violet-500/15 to-sky-500/15 text-indigo-700 dark:text-white border border-indigo-400/30 dark:border-white/20 shadow-sm'
                        : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-white/40 dark:hover:bg-white/10 border border-transparent'
                    }`}
                  >
                    <Icon
                      className={`w-3.5 h-3.5 shrink-0 ${
                        isActive ? 'text-indigo-600 dark:text-sky-300' : 'text-slate-400'
                      }`}
                    />
                    <span className="truncate">{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </div>

          <div className="p-3.5 border-t border-white/30 dark:border-white/10 space-y-3 bg-white/30 dark:bg-white/[0.03]">
            {state && (
              <div className="text-xs text-slate-600 dark:text-slate-300 space-y-1.5 font-mono tabular-nums">
                <div className="flex justify-between items-center">
                  <span>Workflows</span>
                  <span className="px-2 py-0.5 rounded-full bg-white/60 dark:bg-white/10 text-slate-900 dark:text-white font-semibold">
                    {state.workflows.length}
                  </span>
                </div>
                <div className="flex justify-between items-center">
                  <span>Tracked Leads</span>
                  <span className="px-2 py-0.5 rounded-full bg-white/60 dark:bg-white/10 text-slate-900 dark:text-white font-semibold">
                    {state.leads.length}
                  </span>
                </div>
                <div className="flex justify-between items-center">
                  <span>DLQ Items</span>
                  <span
                    className={`px-2 py-0.5 rounded-full font-semibold ${
                      state.metrics.dlqDepth > 0
                        ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                        : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                    }`}
                  >
                    {state.metrics.dlqDepth}
                  </span>
                </div>
              </div>
            )}
            <button
              type="button"
              disabled={resetting}
              onClick={handleResetDemos}
              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white/70 dark:bg-white/10 hover:bg-white dark:hover:bg-white/20 border border-white/40 dark:border-white/15 rounded-xl transition-all whitespace-nowrap shadow-xs"
            >
              <RotateCcw className={`w-3.5 h-3.5 ${resetting ? 'animate-spin' : ''}`} />
              {resetting ? 'Resetting...' : 'Reset Demo Journeys'}
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Glass Bar */}
        <header className="sticky top-0 z-20 px-4 sm:px-6 pt-3 pb-1 shrink-0">
          <div className="glass-card h-16 px-4 sm:px-6 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                className="lg:hidden p-2 -ml-1 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white rounded-xl hover:bg-white/40 dark:hover:bg-white/10 transition-colors"
                aria-label="Open navigation"
              >
                <Menu className="w-5 h-5" />
              </button>
              <div className="flex items-center gap-3 min-w-0">
                <span className="font-display text-base sm:text-lg font-bold tracking-tight bg-gradient-to-r from-indigo-600 via-violet-600 to-sky-600 dark:from-indigo-300 dark:via-violet-300 dark:to-sky-300 bg-clip-text text-transparent whitespace-nowrap">
                  CadenceFlow
                </span>
                <span className="hidden sm:inline-block h-4 w-px bg-slate-300/70 dark:bg-white/20" />
                <div className="hidden sm:block text-xs sm:text-sm font-medium text-slate-600 dark:text-slate-300 truncate">
                  {currentNav.breadcrumb}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2.5 shrink-0">
              <button
                type="button"
                onClick={() => setDarkMode((prev) => !prev)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white/60 dark:bg-white/10 hover:bg-white/90 dark:hover:bg-white/20 border border-white/40 dark:border-white/20 rounded-full transition-all shadow-xs"
                aria-label="Toggle dark and light mode"
                title={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
              >
                {darkMode ? (
                  <>
                    <Sun className="w-3.5 h-3.5 text-amber-300" />
                    <span className="hidden sm:inline">Light</span>
                  </>
                ) : (
                  <>
                    <Moon className="w-3.5 h-3.5 text-indigo-600" />
                    <span className="hidden sm:inline">Dark</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => setCaptureOpen(true)}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-gradient-to-r from-indigo-600 via-violet-600 to-sky-600 hover:from-indigo-500 hover:via-violet-500 hover:to-sky-500 rounded-full shadow-md shadow-indigo-500/25 hover:shadow-lg hover:shadow-indigo-500/30 transition-all whitespace-nowrap shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                Capture Lead
              </button>
            </div>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 max-w-[1440px] w-full mx-auto">
          {loading ? (
            <div className="space-y-4">
              <div className="h-28 glass-card animate-pulse" />
              <div className="h-72 glass-card animate-pulse" />
            </div>
          ) : error || !state ? (
            <div className="glass-card border-rose-300/60 dark:border-rose-500/30 p-6 text-sm text-rose-700 dark:text-rose-300 space-y-3">
              <div>{error || 'Failed to load orchestration state.'}</div>
              <button
                type="button"
                onClick={() => void fetchState()}
                className="px-4 py-2 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 rounded-full transition-colors"
              >
                Retry Connection
              </button>
            </div>
          ) : (
            <motion.div
              key={activeTab}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.2, ease: 'easeOut' }}
            >
              {activeTab === 'overview' && (
                <OverviewMonitor
                  state={state}
                  onSelectLead={handleSelectLead}
                  onRefresh={() => void fetchState()}
                />
              )}
              {activeTab === 'queue' && (
                <OverviewMonitor
                  state={state}
                  onSelectLead={handleSelectLead}
                  onRefresh={() => void fetchState()}
                  focusQueue
                />
              )}
              {activeTab === 'journeys' && (
                <CustomerJourneys
                  state={state}
                  selectedLeadId={selectedLeadId}
                  onSelectLead={setSelectedLeadId}
                  onRefresh={() => void fetchState()}
                />
              )}
              {activeTab === 'studio' && (
                <WorkflowStudio state={state} onRefresh={() => void fetchState()} />
              )}
              {activeTab === 'lab' && (
                <ConflictWebhookLab
                  state={state}
                  onSelectLead={handleSelectLead}
                  onRefresh={() => void fetchState()}
                />
              )}
              {activeTab === 'loadtest' && (
                <LoadTestBenchmark state={state} onRefresh={() => void fetchState()} />
              )}
              {activeTab === 'architecture' && <ArchitectureDiagrams />}
            </motion.div>
          )}
        </main>
      </div>

      <CaptureLeadModal
        open={captureOpen}
        onClose={() => setCaptureOpen(false)}
        onCaptured={(leadId) => {
          setSelectedLeadId(leadId);
          setActiveTab('journeys');
          void fetchState();
        }}
      />
    </div>
  );
}
