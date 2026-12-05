import { Search, Terminal } from 'lucide-react';
import { getViewContentState } from '../../api/queryState.js';

export default function LogsView({ filteredLogs, error, logFilter, onFilterChange, autoScroll, onAutoScrollChange, logsEndRef, selectedTz, formatInTz, renderNavMenu }) {
  const autoScrollLogs = autoScroll;
  const contentState = getViewContentState({ error, hasRows: filteredLogs.length > 0 });
  return (
    <>
              {/* SECTION 3: LIVE LOGS VIEW */}
                <div className="bg-[#000000] border border-zinc-800 rounded-2xl shadow-xl overflow-hidden flex flex-col h-[650px]">
                  <div className="px-6 py-4 border-b border-zinc-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-[#000000]">
                    <div className="flex items-center gap-3">
                      {renderNavMenu("text-emerald-400")}
                      <div className="flex items-center gap-2">
                        <Terminal className="w-4 h-4 text-blue-400" />
                        <h2 className="text-base font-semibold text-white tracking-tight">Real-Time System & Worker Logs</h2>
                      </div>
                    </div>

                    <div className="flex items-center gap-3">
                      <div className="relative">
                        <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          placeholder="Filter logs..."
                          value={logFilter}
                          onChange={(e) => onFilterChange(e.target.value)}
                          className="pl-8 pr-3 py-1 bg-zinc-950/80 border border-zinc-800 rounded-lg text-xs text-zinc-200 placeholder-zinc-600 outline-none focus:border-blue-500"
                        />
                      </div>

                      <button
                        onClick={() => onAutoScrollChange(!autoScrollLogs)}
                        className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors ${autoScrollLogs
                          ? 'bg-blue-600/20 text-blue-400 border-blue-500/30'
                          : 'bg-zinc-800 text-zinc-400 border-zinc-700'
                          }`}
                      >
                        {autoScrollLogs ? 'Auto-scroll ON' : 'Auto-scroll OFF'}
                      </button>
                    </div>
                  </div>

                  <div className="flex-1 overflow-y-auto p-4 bg-[#000000] font-mono text-[11px] leading-relaxed space-y-1 select-text">
                    {contentState === 'error' ? (
                      <div role="alert" className="text-rose-300 text-center py-20">{error}</div>
                    ) : contentState === 'empty' ? (
                      <div className="text-zinc-600 text-center py-20">No matching logs found...</div>
                    ) : (
                      filteredLogs.map((l, i) => {
                        const isSystem = l.applywizz_id === 'SYSTEM';
                        const isErr = l.message.includes('ERROR') || l.message.includes('FAILED') || l.message.includes('CRITICAL');
                        const isSuccess = l.message.includes('Completed') || l.message.includes('Finished') || l.message.includes('Found');

                        return (
                          <div key={i} className="flex items-start gap-2 break-all hover:bg-zinc-900/40 px-1 py-0.5 rounded transition-colors">
                            <span className="text-zinc-600 shrink-0">
                              [{formatInTz(l.time, selectedTz, 'time-only')}]
                            </span>
                            <span className={`shrink-0 font-semibold ${isSystem ? 'text-amber-400' : 'text-blue-400'}`}>
                              {isSystem ? '[SYSTEM]' : `[${l.applywizz_id}]`}
                            </span>
                            <span className={
                              isErr ? 'text-rose-400 font-medium' : isSuccess ? 'text-emerald-400' : 'text-zinc-300'
                            }>
                              {l.message.replace(`[${l.applywizz_id}] `, '').replace(`[SYSTEM] `, '')}
                            </span>
                          </div>
                        );
                      })
                    )}
                    <div ref={logsEndRef} />
                  </div>
                </div>
    </>
  );
}
