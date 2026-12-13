import React, { useEffect, useState } from 'react';
import { Check, Plus, Save, Trash2 } from 'lucide-react';
import type {
  AssignmentRule,
  LeadStage,
  OrchestratorStateSnapshot,
  Region,
  WorkflowDefinition,
  WorkflowNode,
} from '../../shared/types';
import { api } from '../lib/api';

interface WorkflowStudioProps {
  state: OrchestratorStateSnapshot;
  onRefresh: () => void;
}

const NODE_WIDTH = 176;
const NODE_HEIGHT = 68;

function getNodeTypeBadgeColor(type: WorkflowNode['type']): string {
  switch (type) {
    case 'TRIGGER':
    case 'VALIDATE':
    case 'ASSIGN_RULE':
      return 'text-slate-600 dark:text-slate-300';
    case 'AI_VOICE_CALL':
    case 'ANALYZE_OUTCOME':
    case 'WHATSAPP_MESSAGE':
      return 'text-indigo-600 dark:text-sky-300';
    case 'IF_ELSE':
    case 'BRANCH_SWITCH':
    case 'DELAY':
    case 'SCHEDULE_REMINDER':
      return 'text-amber-700 dark:text-amber-300';
    case 'CRM_UPDATE':
    case 'END':
      return 'text-emerald-700 dark:text-emerald-300';
  }
}

export const WorkflowStudio: React.FC<WorkflowStudioProps> = ({ state, onRefresh }) => {
  const [selectedWfId, setSelectedWfId] = useState<string>(state.workflows[0]?.id || '');
  const [draftWf, setDraftWf] = useState<WorkflowDefinition | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [rulesDraft, setRulesDraft] = useState<AssignmentRule[]>(state.rules);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);
  const [rulesMsg, setRulesMsg] = useState<string | null>(null);

  useEffect(() => {
    const found = state.workflows.find((w) => w.id === selectedWfId) || state.workflows[0];
    if (found) {
      setDraftWf(JSON.parse(JSON.stringify(found)));
      setSelectedNodeId((prev) =>
        found.nodes.some((n) => n.id === prev) ? prev : found.nodes[0]?.id || null
      );
    }
  }, [selectedWfId, state.workflows]);

  useEffect(() => {
    setRulesDraft(JSON.parse(JSON.stringify(state.rules)));
  }, [state.rules]);

  if (!draftWf) return null;

  const selectedNode = draftWf.nodes.find((n) => n.id === selectedNodeId) || null;

  const updateSelectedNode = (patch: Partial<WorkflowNode>) => {
    if (!selectedNode) return;
    setDraftWf({
      ...draftWf,
      nodes: draftWf.nodes.map((n) => (n.id === selectedNode.id ? { ...n, ...patch } : n)),
    });
  };

  const handlePublishWorkflow = async () => {
    const updated = await api.updateWorkflow(draftWf.id, {
      conflictPolicy: draftWf.conflictPolicy,
      nodes: draftWf.nodes,
      description: draftWf.description,
    });
    setSaveMsg(`Published ${updated.name} v${updated.version}`);
    setTimeout(() => setSaveMsg(null), 3500);
    onRefresh();
  };

  const handleSaveRules = async () => {
    await api.updateRules(rulesDraft);
    setRulesMsg('Routing rules saved and activated.');
    setTimeout(() => setRulesMsg(null), 3500);
    onRefresh();
  };

  const handleAddRule = () => {
    const newRule: AssignmentRule = {
      id: `rule-${Date.now()}`,
      name: 'New Custom Territory Rule',
      priority: rulesDraft.length + 1,
      enabled: true,
      conditionField: 'score',
      conditionOp: 'gte',
      conditionValue: 70,
      strategy: 'LEAST_LOADED',
      targetRegion: 'NA',
    };
    setRulesDraft([...rulesDraft, newRule]);
  };

  // Compute SVG edges from nodes
  const edges: Array<{ from: WorkflowNode; to: WorkflowNode; label?: string }> = [];
  for (const node of draftWf.nodes) {
    if (node.nextNodeId && node.type !== 'BRANCH_SWITCH') {
      const target = draftWf.nodes.find((n) => n.id === node.nextNodeId);
      if (target) edges.push({ from: node, to: target });
    }
    if (node.trueNextId) {
      const target = draftWf.nodes.find((n) => n.id === node.trueNextId);
      if (target) edges.push({ from: node, to: target, label: 'TRUE' });
    }
    if (node.falseNextId) {
      const target = draftWf.nodes.find((n) => n.id === node.falseNextId);
      if (target) edges.push({ from: node, to: target, label: 'FALSE' });
    }
    if (node.branches) {
      for (const [branchKey, targetId] of Object.entries(node.branches)) {
        const target = draftWf.nodes.find((n) => n.id === targetId);
        if (target) edges.push({ from: node, to: target, label: branchKey });
      }
    }
  }

  const maxX = Math.max(1200, ...draftWf.nodes.map((n) => n.x + NODE_WIDTH + 80));
  const maxY = Math.max(540, ...draftWf.nodes.map((n) => n.y + NODE_HEIGHT + 80));

  return (
    <div className="space-y-6">
      {/* Workflow Selector & Publish Toolbar */}
      <div className="glass-card p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-900/5 dark:bg-white/10 rounded-full border border-white/30 dark:border-white/10">
            {state.workflows.map((wf) => (
              <button
                key={wf.id}
                type="button"
                onClick={() => setSelectedWfId(wf.id)}
                className={`px-3.5 py-1.5 text-xs font-medium rounded-full transition-all whitespace-nowrap shrink-0 ${
                  draftWf.id === wf.id
                    ? 'bg-white dark:bg-white/20 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {wf.name} (v{wf.version})
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2 text-xs">
            <span className="text-slate-500 dark:text-slate-400">Conflict Policy:</span>
            <select
              value={draftWf.conflictPolicy}
              onChange={(e) =>
                setDraftWf({
                  ...draftWf,
                  conflictPolicy: e.target.value as WorkflowDefinition['conflictPolicy'],
                })
              }
              className="px-3 py-1.5 text-xs glass-select"
            >
              <option value="PREEMPT_CALL_AND_PIVOT">Preempt Voice Call &amp; Pivot to WhatsApp</option>
              <option value="INJECT_CONTEXT_SUPPRESS_DUPLICATE">
                Inject Context into Voice Call &amp; Suppress Duplicate
              </option>
              <option value="OPT_OUT_HALT_ALL">Halt All Touches on Opt-Out</option>
            </select>
          </div>

          <button
            type="button"
            onClick={handlePublishWorkflow}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-gradient-to-r from-indigo-600 via-violet-600 to-sky-600 hover:from-indigo-500 hover:via-violet-500 hover:to-sky-500 rounded-full shadow-md shadow-indigo-500/20 transition-all whitespace-nowrap shrink-0"
          >
            <Save className="w-3.5 h-3.5" />
            Publish Revision
          </button>
        </div>
      </div>

      {saveMsg && (
        <div className="flex items-center gap-2 px-4 py-2.5 text-xs font-medium text-emerald-800 dark:text-emerald-200 bg-emerald-500/15 border border-emerald-500/25 rounded-2xl backdrop-blur-md">
          <Check className="w-4 h-4" />
          {saveMsg}
        </div>
      )}

      {/* Visual DAG Canvas + Node Inspector */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-8 glass-card overflow-hidden">
          <div className="px-5 py-3.5 border-b border-white/30 dark:border-white/10 flex items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Configurable Workflow Graph
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Click any node to configure IF/ELSE conditions, delays, branching, or retry policies
              </p>
            </div>
            <span className="text-xs font-mono px-2.5 py-1 rounded-full bg-white/50 dark:bg-white/10 text-slate-600 dark:text-slate-300 border border-white/30 dark:border-white/15 shrink-0">
              Trigger: {draftWf.triggerEvent}
            </span>
          </div>

          <div
            className="overflow-auto bg-slate-900/[0.03] dark:bg-slate-950/35"
            style={{ height: '500px' }}
          >
            <div className="relative" style={{ width: `${maxX}px`, height: `${maxY}px` }}>
              <svg width={maxX} height={maxY} className="absolute inset-0 pointer-events-none">
                <defs>
                  <marker
                    id="arrow"
                    markerWidth="8"
                    markerHeight="8"
                    refX="7"
                    refY="4"
                    orient="auto"
                  >
                    <path d="M0,1 L7,4 L0,7 Z" fill="#818cf8" />
                  </marker>
                </defs>
                {edges.map((edge, idx) => {
                  const x1 = edge.from.x + NODE_WIDTH;
                  const y1 = edge.from.y + NODE_HEIGHT / 2;
                  const x2 = edge.to.x;
                  const y2 = edge.to.y + NODE_HEIGHT / 2;
                  const cx1 = x1 + (x2 - x1) * 0.5;
                  const cx2 = x2 - (x2 - x1) * 0.5;
                  const midX = (x1 + x2) / 2;
                  const midY = (y1 + y2) / 2;

                  return (
                    <g key={idx}>
                      <path
                        d={`M ${x1} ${y1} C ${cx1} ${y1}, ${cx2} ${y2}, ${x2} ${y2}`}
                        fill="none"
                        stroke="#818cf8"
                        strokeOpacity="0.65"
                        strokeWidth="1.75"
                        markerEnd="url(#arrow)"
                      />
                      {edge.label && (
                        <g transform={`translate(${midX}, ${midY})`}>
                          <rect
                            x="-48"
                            y="-10"
                            width="96"
                            height="18"
                            rx="9"
                            fill="#eef2ff"
                            stroke="#a5b4fc"
                          />
                          <text
                            textAnchor="middle"
                            dy="3"
                            fontSize="9"
                            fontFamily="JetBrains Mono, monospace"
                            fill="#312e81"
                          >
                            {edge.label.length > 14 ? `${edge.label.slice(0, 13)}…` : edge.label}
                          </text>
                        </g>
                      )}
                    </g>
                  );
                })}
              </svg>

              {draftWf.nodes.map((node) => {
                const isSelected = selectedNodeId === node.id;
                return (
                  <button
                    key={node.id}
                    type="button"
                    onClick={() => setSelectedNodeId(node.id)}
                    style={{
                      left: `${node.x}px`,
                      top: `${node.y}px`,
                      width: `${NODE_WIDTH}px`,
                      height: `${NODE_HEIGHT}px`,
                    }}
                    className={`absolute text-left p-2.5 rounded-2xl backdrop-blur-xl border transition-all ${
                      isSelected
                        ? 'bg-white/90 dark:bg-indigo-500/30 border-indigo-500 ring-2 ring-indigo-500/30 shadow-md'
                        : 'bg-white/75 dark:bg-white/10 border-white/50 dark:border-white/20 hover:bg-white/95 dark:hover:bg-white/20 shadow-xs'
                    }`}
                  >
                    <div
                      className={`text-[10px] font-mono font-semibold truncate ${getNodeTypeBadgeColor(
                        node.type
                      )}`}
                    >
                      {node.type}
                    </div>
                    <div className="text-xs font-semibold text-slate-900 dark:text-white truncate mt-0.5">
                      {node.label}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-300 truncate mt-0.5">
                      {node.retryPolicy
                        ? `Retries: ${node.retryPolicy.maxRetries}`
                        : node.delayLabel
                        ? `Wait: ${node.delayLabel}`
                        : node.condition
                        ? `${node.condition.field} ${node.condition.operator} ${node.condition.value}`
                        : node.crmStage || node.id}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Node Configuration Inspector */}
        <div className="lg:col-span-4 glass-card p-5">
          {!selectedNode ? (
            <div className="text-xs text-slate-500 dark:text-slate-400 py-8 text-center">
              Select a workflow node on the canvas to edit its parameters.
            </div>
          ) : (
            <div className="space-y-4">
              <div className="pb-3 border-b border-white/30 dark:border-white/10">
                <div className="text-xs font-mono font-semibold text-indigo-600 dark:text-sky-300">
                  {selectedNode.type} · {selectedNode.id}
                </div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-white mt-0.5">
                  Node Configuration
                </h3>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Node Label
                </label>
                <input
                  type="text"
                  value={selectedNode.label}
                  onChange={(e) => updateSelectedNode({ label: e.target.value })}
                  className="w-full px-3 py-2 text-xs glass-input"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Description
                </label>
                <textarea
                  rows={2}
                  value={selectedNode.description}
                  onChange={(e) => updateSelectedNode({ description: e.target.value })}
                  className="w-full px-3 py-2 text-xs glass-input"
                />
              </div>

              {selectedNode.type === 'IF_ELSE' && selectedNode.condition && (
                <div className="p-3.5 glass-subcard space-y-2.5">
                  <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                    IF/ELSE Predicate
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <input
                      type="text"
                      value={selectedNode.condition.field}
                      onChange={(e) =>
                        updateSelectedNode({
                          condition: { ...selectedNode.condition!, field: e.target.value },
                        })
                      }
                      className="px-2 py-1.5 text-xs font-mono glass-input"
                      placeholder="field"
                    />
                    <select
                      value={selectedNode.condition.operator}
                      onChange={(e) =>
                        updateSelectedNode({
                          condition: {
                            ...selectedNode.condition!,
                            operator: e.target.value as NonNullable<
                              WorkflowNode['condition']
                            >['operator'],
                          },
                        })
                      }
                      className="px-2 py-1.5 text-xs font-mono glass-select"
                    >
                      <option value="gte">&gt;=</option>
                      <option value="lte">&lt;=</option>
                      <option value="eq">==</option>
                      <option value="neq">!=</option>
                      <option value="contains">contains</option>
                    </select>
                    <input
                      type="text"
                      value={String(selectedNode.condition.value)}
                      onChange={(e) =>
                        updateSelectedNode({
                          condition: {
                            ...selectedNode.condition!,
                            value: Number.isNaN(Number(e.target.value))
                              ? e.target.value
                              : Number(e.target.value),
                          },
                        })
                      }
                      className="px-2 py-1.5 text-xs font-mono glass-input"
                      placeholder="value"
                    />
                  </div>
                </div>
              )}

              {selectedNode.type === 'DELAY' && (
                <div className="p-3.5 glass-subcard space-y-2.5">
                  <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                    Durable Delay Timer
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">
                        Display Label
                      </label>
                      <input
                        type="text"
                        value={selectedNode.delayLabel || ''}
                        onChange={(e) => updateSelectedNode({ delayLabel: e.target.value })}
                        className="w-full px-2.5 py-1.5 text-xs glass-input"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">
                        Duration (ms)
                      </label>
                      <input
                        type="number"
                        value={selectedNode.delayMs || 3600000}
                        onChange={(e) => updateSelectedNode({ delayMs: Number(e.target.value) })}
                        className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums glass-input"
                      />
                    </div>
                  </div>
                </div>
              )}

              {(selectedNode.type === 'AI_VOICE_CALL' ||
                selectedNode.type === 'WHATSAPP_MESSAGE') && (
                <div className="p-3.5 glass-subcard space-y-2.5">
                  <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                    Retry &amp; Backoff Policy
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">
                        Max Retries
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={10}
                        value={selectedNode.retryPolicy?.maxRetries ?? 3}
                        onChange={(e) =>
                          updateSelectedNode({
                            retryPolicy: {
                              maxRetries: Number(e.target.value),
                              backoffMs: selectedNode.retryPolicy?.backoffMs ?? 1000,
                            },
                          })
                        }
                        className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums glass-input"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">
                        Base Backoff (ms)
                      </label>
                      <input
                        type="number"
                        min={100}
                        step={100}
                        value={selectedNode.retryPolicy?.backoffMs ?? 1000}
                        onChange={(e) =>
                          updateSelectedNode({
                            retryPolicy: {
                              maxRetries: selectedNode.retryPolicy?.maxRetries ?? 3,
                              backoffMs: Number(e.target.value),
                            },
                          })
                        }
                        className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums glass-input"
                      />
                    </div>
                  </div>
                </div>
              )}

              {selectedNode.type === 'WHATSAPP_MESSAGE' && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    WhatsApp Message Template
                  </label>
                  <textarea
                    rows={3}
                    value={selectedNode.template || ''}
                    onChange={(e) => updateSelectedNode({ template: e.target.value })}
                    className="w-full px-3 py-2 text-xs font-mono glass-input"
                  />
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                    Variables: {'{{name}}'}, {'{{company}}'}, {'{{repName}}'}
                  </div>
                </div>
              )}

              {selectedNode.type === 'CRM_UPDATE' && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Target CRM Stage
                  </label>
                  <select
                    value={selectedNode.crmStage || 'QUALIFIED'}
                    onChange={(e) =>
                      updateSelectedNode({ crmStage: e.target.value as LeadStage })
                    }
                    className="w-full px-3 py-2 text-xs glass-select"
                  >
                    <option value="QUALIFIED">QUALIFIED</option>
                    <option value="ROUTED_TO_REP">ROUTED_TO_REP</option>
                    <option value="DORMANT">DORMANT</option>
                    <option value="DISQUALIFIED">DISQUALIFIED</option>
                  </select>
                </div>
              )}

              {selectedNode.branches && (
                <div className="p-3.5 glass-subcard space-y-1.5">
                  <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                    Active Outcome Branches
                  </div>
                  {Object.entries(selectedNode.branches).map(([key, target]) => (
                    <div key={key} className="flex items-center justify-between text-xs font-mono">
                      <span className="text-slate-600 dark:text-slate-300">{key}</span>
                      <span className="text-slate-900 dark:text-white">→ {target}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Configurable Lead Assignment Rules Engine */}
      <div className="glass-card overflow-hidden">
        <div className="px-5 py-4 border-b border-white/30 dark:border-white/10 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Configurable Lead Assignment Rules
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Evaluated in priority order by the ASSIGN_RULE workflow node
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleAddRule}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white/70 dark:bg-white/10 hover:bg-white dark:hover:bg-white/20 border border-white/40 dark:border-white/20 rounded-full transition-all"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Rule
            </button>
            <button
              type="button"
              onClick={handleSaveRules}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 rounded-full shadow-sm transition-all"
            >
              <Save className="w-3.5 h-3.5" />
              Save Rules
            </button>
          </div>
        </div>

        {rulesMsg && (
          <div className="px-5 py-2.5 text-xs text-emerald-700 dark:text-emerald-300 bg-emerald-500/15 border-b border-emerald-500/20">
            {rulesMsg}
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-white/30 dark:border-white/10 bg-white/40 dark:bg-white/[0.04] text-slate-500 dark:text-slate-400 font-medium">
                <th className="py-3 px-4">Priority</th>
                <th className="py-3 px-4">Rule Name</th>
                <th className="py-3 px-4">Condition</th>
                <th className="py-3 px-4">Routing Strategy</th>
                <th className="py-3 px-4">Target</th>
                <th className="py-3 px-4 text-right">Enabled</th>
                <th className="py-3 px-4 text-right">Remove</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/40 dark:divide-white/10">
              {rulesDraft.map((rule, idx) => (
                <tr
                  key={rule.id}
                  className="hover:bg-white/40 dark:hover:bg-white/[0.05] transition-colors"
                >
                  <td className="py-2.5 px-4 font-mono tabular-nums">
                    <input
                      type="number"
                      min={1}
                      value={rule.priority}
                      onChange={(e) => {
                        const copy = [...rulesDraft];
                        copy[idx] = { ...rule, priority: Number(e.target.value) };
                        setRulesDraft(copy);
                      }}
                      className="w-14 px-2 py-1 glass-input font-mono tabular-nums"
                    />
                  </td>
                  <td className="py-2.5 px-4">
                    <input
                      type="text"
                      value={rule.name}
                      onChange={(e) => {
                        const copy = [...rulesDraft];
                        copy[idx] = { ...rule, name: e.target.value };
                        setRulesDraft(copy);
                      }}
                      className="w-full min-w-[200px] px-2.5 py-1 glass-input"
                    />
                  </td>
                  <td className="py-2.5 px-4">
                    <div className="flex items-center gap-1.5 font-mono">
                      <select
                        value={rule.conditionField}
                        onChange={(e) => {
                          const copy = [...rulesDraft];
                          copy[idx] = {
                            ...rule,
                            conditionField: e.target.value as AssignmentRule['conditionField'],
                          };
                          setRulesDraft(copy);
                        }}
                        className="px-2 py-1 glass-select"
                      >
                        <option value="score">score</option>
                        <option value="region">region</option>
                        <option value="estimatedValue">estimatedValue</option>
                        <option value="source">source</option>
                      </select>
                      <select
                        value={rule.conditionOp}
                        onChange={(e) => {
                          const copy = [...rulesDraft];
                          copy[idx] = {
                            ...rule,
                            conditionOp: e.target.value as AssignmentRule['conditionOp'],
                          };
                          setRulesDraft(copy);
                        }}
                        className="px-2 py-1 glass-select"
                      >
                        <option value="gte">&gt;=</option>
                        <option value="lte">&lt;=</option>
                        <option value="eq">==</option>
                      </select>
                      <input
                        type="text"
                        value={String(rule.conditionValue)}
                        onChange={(e) => {
                          const copy = [...rulesDraft];
                          copy[idx] = {
                            ...rule,
                            conditionValue: Number.isNaN(Number(e.target.value))
                              ? e.target.value
                              : Number(e.target.value),
                          };
                          setRulesDraft(copy);
                        }}
                        className="w-20 px-2 py-1 glass-input"
                      />
                    </div>
                  </td>
                  <td className="py-2.5 px-4">
                    <select
                      value={rule.strategy}
                      onChange={(e) => {
                        const copy = [...rulesDraft];
                        copy[idx] = {
                          ...rule,
                          strategy: e.target.value as AssignmentRule['strategy'],
                        };
                        setRulesDraft(copy);
                      }}
                      className="px-2 py-1 glass-select font-mono"
                    >
                      <option value="DIRECT_REP">DIRECT_REP</option>
                      <option value="LEAST_LOADED">LEAST_LOADED</option>
                      <option value="ROUND_ROBIN">ROUND_ROBIN</option>
                    </select>
                  </td>
                  <td className="py-2.5 px-4">
                    {rule.strategy === 'DIRECT_REP' ? (
                      <select
                        value={rule.targetRepId || state.reps[0]?.id}
                        onChange={(e) => {
                          const copy = [...rulesDraft];
                          copy[idx] = { ...rule, targetRepId: e.target.value };
                          setRulesDraft(copy);
                        }}
                        className="px-2 py-1 glass-select"
                      >
                        {state.reps.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.name}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <select
                        value={rule.targetRegion || ''}
                        onChange={(e) => {
                          const copy = [...rulesDraft];
                          copy[idx] = {
                            ...rule,
                            targetRegion: (e.target.value || undefined) as Region | undefined,
                          };
                          setRulesDraft(copy);
                        }}
                        className="px-2 py-1 glass-select"
                      >
                        <option value="">Any Region</option>
                        <option value="NA">NA</option>
                        <option value="EMEA">EMEA</option>
                        <option value="APAC">APAC</option>
                        <option value="LATAM">LATAM</option>
                      </select>
                    )}
                  </td>
                  <td className="py-2.5 px-4 text-right">
                    <input
                      type="checkbox"
                      checked={rule.enabled}
                      onChange={(e) => {
                        const copy = [...rulesDraft];
                        copy[idx] = { ...rule, enabled: e.target.checked };
                        setRulesDraft(copy);
                      }}
                      className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                  </td>
                  <td className="py-2.5 px-4 text-right">
                    <button
                      type="button"
                      onClick={() => setRulesDraft(rulesDraft.filter((r) => r.id !== rule.id))}
                      className="p-1.5 text-slate-400 hover:text-rose-500 rounded-full hover:bg-rose-500/10 transition-colors"
                      aria-label="Delete rule"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
