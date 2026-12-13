import React, { useState } from 'react';
import { X } from 'lucide-react';
import { motion } from 'motion/react';
import type { CallOutcome, LeadSource, Region } from '../../shared/types';
import { api } from '../lib/api';

interface CaptureLeadModalProps {
  open: boolean;
  onClose: () => void;
  onCaptured: (leadId: string) => void;
}

export const CaptureLeadModal: React.FC<CaptureLeadModalProps> = ({
  open,
  onClose,
  onCaptured,
}) => {
  const [name, setName] = useState('Jordan Vance');
  const [email, setEmail] = useState('jordan.vance@apexglobal.io');
  const [phone, setPhone] = useState('+14158209911');
  const [company, setCompany] = useState('Apex Global');
  const [region, setRegion] = useState<Region>('NA');
  const [source, setSource] = useState<LeadSource>('WEB_FORM');
  const [score, setScore] = useState(86);
  const [estimatedValue, setEstimatedValue] = useState(45000);
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const [autoOutcome, setAutoOutcome] = useState<string>('LIVE_WAIT');
  const [simulateFailure, setSimulateFailure] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const applyPreset = (preset: 'vip' | 'invalid' | 'callback') => {
    if (preset === 'vip') {
      setName('Hannah Lindqvist');
      setEmail('hannah@nordicsaas.com');
      setPhone('+46701234567');
      setCompany('NordicSaaS AB');
      setRegion('EMEA');
      setScore(92);
      setEstimatedValue(75000);
      setAutoOutcome('LIVE_WAIT');
      setSimulateFailure(false);
    } else if (preset === 'invalid') {
      setName('Bad Payload Test');
      setEmail('not-an-email');
      setPhone('12');
      setCompany('Unknown');
      setRegion('NA');
      setScore(40);
      setEstimatedValue(5000);
      setAutoOutcome('LIVE_WAIT');
      setSimulateFailure(false);
    } else {
      setName('Devon Brooks');
      setEmail('devon@brightstack.co');
      setPhone('+16509014422');
      setCompany('BrightStack');
      setRegion('NA');
      setScore(76);
      setEstimatedValue(24000);
      setAutoOutcome('CALLBACK_REQUESTED');
      setSimulateFailure(true);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await api.captureLead({
        name,
        email,
        phone,
        company,
        region,
        source,
        score,
        estimatedValue,
        idempotencyKey: idempotencyKey.trim() || undefined,
        autoCompleteVoiceOutcome:
          autoOutcome === 'LIVE_WAIT' ? undefined : (autoOutcome as CallOutcome),
        simulateFailureOnce: simulateFailure,
      });
      onCaptured(res.lead.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit lead');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="capture-lead-title"
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.97, y: 8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ duration: 0.18, ease: 'easeOut' }}
        className="w-full max-w-lg bg-white/85 dark:bg-slate-900/80 backdrop-blur-2xl border border-white/50 dark:border-white/20 rounded-2xl shadow-2xl overflow-hidden"
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/30 dark:border-white/10">
          <div>
            <h2
              id="capture-lead-title"
              className="text-base font-semibold text-slate-900 dark:text-white"
            >
              Capture Inbound Lead
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Enqueues event into partitioned pipeline with schema validation &amp; idempotency.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 text-slate-400 hover:text-slate-700 dark:hover:text-white rounded-full hover:bg-white/50 dark:hover:bg-white/10 transition-colors"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          <div className="flex flex-wrap items-center gap-2 pb-3 border-b border-white/30 dark:border-white/10">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Quick presets:
            </span>
            <button
              type="button"
              onClick={() => applyPreset('vip')}
              className="px-3 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white/60 dark:bg-white/10 hover:bg-white dark:hover:bg-white/20 border border-white/40 dark:border-white/15 rounded-full transition-colors"
            >
              Enterprise VIP
            </button>
            <button
              type="button"
              onClick={() => applyPreset('callback')}
              className="px-3 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white/60 dark:bg-white/10 hover:bg-white dark:hover:bg-white/20 border border-white/40 dark:border-white/15 rounded-full transition-colors"
            >
              Callback + Retry
            </button>
            <button
              type="button"
              onClick={() => applyPreset('invalid')}
              className="px-3 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white/60 dark:bg-white/10 hover:bg-white dark:hover:bg-white/20 border border-white/40 dark:border-white/15 rounded-full transition-colors"
            >
              Invalid (Quarantine)
            </button>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Full Name
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full px-3 py-2 text-sm glass-input"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Company
              </label>
              <input
                type="text"
                value={company}
                onChange={(e) => setCompany(e.target.value)}
                className="w-full px-3 py-2 text-sm glass-input"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Email
              </label>
              <input
                type="text"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full px-3 py-2 text-sm glass-input"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Phone (E.164)
              </label>
              <input
                type="text"
                required
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="w-full px-3 py-2 text-sm font-mono glass-input"
              />
            </div>
          </div>

          <div className="grid grid-cols-4 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Region
              </label>
              <select
                value={region}
                onChange={(e) => setRegion(e.target.value as Region)}
                className="w-full px-2.5 py-2 text-sm glass-select"
              >
                <option value="NA">NA</option>
                <option value="EMEA">EMEA</option>
                <option value="APAC">APAC</option>
                <option value="LATAM">LATAM</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Source
              </label>
              <select
                value={source}
                onChange={(e) => setSource(e.target.value as LeadSource)}
                className="w-full px-2.5 py-2 text-sm glass-select"
              >
                <option value="WEB_FORM">Web Form</option>
                <option value="API">API</option>
                <option value="PARTNER">Partner</option>
                <option value="CAMPAIGN">Campaign</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Score
              </label>
              <input
                type="number"
                min={0}
                max={100}
                value={score}
                onChange={(e) => setScore(Number(e.target.value))}
                className="w-full px-2.5 py-2 text-sm font-mono tabular-nums glass-input"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Value ($)
              </label>
              <input
                type="number"
                min={0}
                step={1000}
                value={estimatedValue}
                onChange={(e) => setEstimatedValue(Number(e.target.value))}
                className="w-full px-2.5 py-2 text-sm font-mono tabular-nums glass-input"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Voice Call Execution Mode
              </label>
              <select
                value={autoOutcome}
                onChange={(e) => setAutoOutcome(e.target.value)}
                className="w-full px-2.5 py-2 text-sm glass-select"
              >
                <option value="LIVE_WAIT">Keep AI Call Live (Test Conflict/Webhooks)</option>
                <option value="INTERESTED">Auto-Complete: INTERESTED</option>
                <option value="CALLBACK_REQUESTED">Auto-Complete: CALLBACK_REQUESTED</option>
                <option value="VOICEMAIL">Auto-Complete: VOICEMAIL</option>
                <option value="NOT_INTERESTED">Auto-Complete: NOT_INTERESTED</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Idempotency Key (Optional)
              </label>
              <input
                type="text"
                placeholder="Auto-generated if blank"
                value={idempotencyKey}
                onChange={(e) => setIdempotencyKey(e.target.value)}
                className="w-full px-3 py-2 text-sm font-mono glass-input"
              />
            </div>
          </div>

          <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={simulateFailure}
              onChange={(e) => setSimulateFailure(e.target.checked)}
              className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
            />
            Simulate transient Voice Gateway 503 failure (triggers automatic exponential retry)
          </label>

          {error && (
            <div className="p-3 text-xs text-rose-700 dark:text-rose-300 bg-rose-500/15 border border-rose-500/25 rounded-xl">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-3 pt-3 border-t border-white/30 dark:border-white/10">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-white/50 dark:hover:bg-white/10 rounded-full transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-5 py-2 text-sm font-semibold text-white bg-gradient-to-r from-indigo-600 via-violet-600 to-sky-600 hover:from-indigo-500 hover:via-violet-500 hover:to-sky-500 disabled:opacity-50 rounded-full shadow-md shadow-indigo-500/25 transition-all"
            >
              {submitting ? 'Enqueuing...' : 'Ingest & Trigger Workflow'}
            </button>
          </div>
        </form>
      </motion.div>
    </div>
  );
};
