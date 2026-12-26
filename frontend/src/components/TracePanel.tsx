import React, { useState } from 'react';
import {
  Ban,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Loader2,
  ShieldAlert,
  Terminal,
  Trash2,
} from 'lucide-react';
import type { SecurityWarning, ToolTraceEntry } from '../types';

interface Props {
  traces: ToolTraceEntry[];
  warnings: SecurityWarning[];
  onClear: () => void;
}

export const TracePanel: React.FC<Props> = ({ traces, warnings, onClear }) => {
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const toggle = (id: string) => setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));

  return (
    <div className="flex flex-col h-full bg-[#231D19] text-[#FBF5E8]">
      {/* Dark Cast-Iron Header */}
      <div className="px-4 py-3 border-b-2 border-[#3E332B] flex items-center justify-between gap-2 shrink-0 bg-[#1B1613]">
        <div className="flex items-center gap-2 min-w-0">
          <Terminal className="h-4 w-4 text-[#F2B705] shrink-0" />
          <h2 className="font-mono text-[11px] font-bold uppercase tracking-widest text-[#FBF5E8] truncate">
            Back of House · MCP
          </h2>
          <span className="rounded bg-[#F2B705] px-1.5 py-0.5 font-mono-num text-[10px] font-bold text-[#1E1815]">
            {traces.length}
          </span>
        </div>
        {(traces.length > 0 || warnings.length > 0) && (
          <button
            type="button"
            onClick={onClear}
            title="Clear kitchen tickets"
            className="rounded p-1 text-[#A89A8E] hover:text-[#FBF5E8] hover:bg-[#352C26] cursor-pointer"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {/* Playful BS-Shield / Prompt Injection Tickets */}
      {warnings.length > 0 && (
        <div className="px-3 pt-3 shrink-0 space-y-2">
          {warnings.map((w) => (
            <div
              key={w.id}
              className="animate-stamp rounded-lg overflow-hidden border-[1.5px] border-[#F2B705] bg-[#FFF1E6] text-[#1E1815] shadow-[3px_3px_0_#000000]"
            >
              <div className="h-1.5 hazard-stripe" />
              <div className="px-3 py-2 text-[11px]">
                <div className="flex items-center justify-between gap-2 font-mono font-bold uppercase">
                  <span className="text-[#C85A17]">⚠ Nice try, chutney bandit</span>
                  {w.restaurant_id && (
                    <span className="rounded bg-[#1E1815] px-1.5 py-0.5 text-[10px] text-[#F2B705]">
                      {w.restaurant_id}
                    </span>
                  )}
                </div>
                {w.patterns.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {w.patterns.map((p) => (
                      <span
                        key={p}
                        className="rounded border border-[#C85A17]/50 bg-[#FFFDF7] px-1.5 py-0.5 font-mono text-[10px] text-[#9A3412]"
                      >
                        {p}
                      </span>
                    ))}
                  </div>
                )}
                {w.message && <p className="mt-1 text-[#6B5E54] leading-snug">{w.message}</p>}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* KOT (Kitchen Order Ticket) List */}
      <div className="flex-1 overflow-y-auto tawa-scroll p-3 space-y-2">
        {traces.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center px-4 py-10">
            <div className="h-11 w-11 rounded-xl bg-[#2F2721] border border-[#4D4037] flex items-center justify-center mb-3">
              <ShieldAlert className="h-5 w-5 text-[#F2B705]" />
            </div>
            <p className="font-mono text-xs font-bold uppercase tracking-wider text-[#FBF5E8]">
              No KOT tickets yet
            </p>
            <p className="text-[11px] text-[#A89A8E] mt-1.5 max-w-[210px] leading-relaxed">
              Every live MCP call, latency ms, guardrail block, and ignored prompt injection prints
              here in real time.
            </p>
          </div>
        ) : (
          traces.map((t, idx) => {
            const expanded = Boolean(expandedIds[t.id]);
            const isBlocked = t.blocked || t.status === 'blocked';
            const isError = t.status === 'error';
            const isPending = t.status === 'pending';

            const borderClass = isBlocked
              ? 'border-[#D9381E]/70 bg-[#2E1E1B]'
              : t.injection_detected
                ? 'border-[#F2B705]/80 bg-[#2D2418]'
                : isError
                  ? 'border-[#D9381E]/70 bg-[#2E1E1B]'
                  : 'border-[#3E332B] bg-[#2B231E]';

            return (
              <div key={t.id} className={`rounded-lg border overflow-hidden ${borderClass}`}>
                <button
                  type="button"
                  onClick={() => toggle(t.id)}
                  className="w-full px-3 py-2 text-left flex items-center justify-between gap-2 hover:bg-white/5 cursor-pointer"
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    {expanded ? (
                      <ChevronDown className="h-3.5 w-3.5 text-[#A89A8E] shrink-0" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5 text-[#A89A8E] shrink-0" />
                    )}
                    <span className="font-mono text-[10px] text-[#8E7F73] shrink-0">
                      #{String(traces.length - idx).padStart(2, '0')}
                    </span>
                    <span className="font-mono text-[11px] font-bold text-[#FBF5E8] truncate">
                      {t.name}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {typeof t.latency_ms === 'number' && (
                      <span className="inline-flex items-center gap-0.5 font-mono-num text-[10px] text-[#F2B705]">
                        <Clock className="h-2.5 w-2.5" />
                        {Math.round(t.latency_ms)}ms
                      </span>
                    )}
                    {isPending ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-[#F2B705]" />
                    ) : isBlocked ? (
                      <Ban className="h-3.5 w-3.5 text-[#F87171]" />
                    ) : isError ? (
                      <ShieldAlert className="h-3.5 w-3.5 text-[#F87171]" />
                    ) : (
                      <CheckCircle2 className="h-3.5 w-3.5 text-[#34D399]" />
                    )}
                  </div>
                </button>

                {!expanded && (t.injection_detected || isBlocked) && (
                  <div className="px-3 pb-2 flex flex-wrap gap-1">
                    {t.injection_detected && (
                      <span className="rounded bg-[#F2B705] px-1.5 py-0.5 font-mono text-[9px] font-bold text-[#1E1815] uppercase">
                        ⚠ Injection ignored
                      </span>
                    )}
                    {isBlocked && (
                      <span className="rounded bg-[#D9381E] px-1.5 py-0.5 font-mono text-[9px] font-bold text-[#FFFDF7] uppercase">
                        {t.code || 'blocked'}
                      </span>
                    )}
                  </div>
                )}

                {expanded && (
                  <div className="px-3 pb-3 pt-1.5 border-t border-dashed border-[#4D4037] space-y-2">
                    <div>
                      <div className="font-mono text-[9px] font-bold uppercase tracking-wider text-[#A89A8E] mb-1">
                        Input Args
                      </div>
                      <pre className="rounded bg-[#17120F] border border-[#3E332B] p-2 font-mono text-[10px] text-[#E5DCD2] overflow-x-auto max-h-36">
                        {JSON.stringify(t.args, null, 2)}
                      </pre>
                    </div>
                    {t.result !== undefined && (
                      <div>
                        <div className="font-mono text-[9px] font-bold uppercase tracking-wider text-[#A89A8E] mb-1">
                          Output
                        </div>
                        <pre className="rounded bg-[#17120F] border border-[#3E332B] p-2 font-mono text-[10px] text-[#86EFAC] overflow-x-auto max-h-48">
                          {typeof t.result === 'string'
                            ? t.result
                            : JSON.stringify(t.result, null, 2)}
                        </pre>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
