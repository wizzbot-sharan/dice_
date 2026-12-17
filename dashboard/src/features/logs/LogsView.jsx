import { Search, Terminal } from 'lucide-react';
import { getViewContentState } from '../../api/queryState.js';

export default function LogsView({
  filteredLogs,
  error,
  logFilter,
  onFilterChange,
  autoScroll,
  onAutoScrollChange,
  logsEndRef,
  selectedTz,
  formatInTz
}) {
  const autoScrollLogs = autoScroll;
  const contentState = getViewContentState({ error, hasRows: filteredLogs.length > 0 });

  return (
    <div className="bg-[#111216] border border-white/[0.075] rounded-2xl overflow-hidden flex flex-col h-[580px] sm:h-[640px]">
      <div className="px-5 sm:px-6 py-4 border-b border-white/[0.075] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Terminal className="w-4 h-4 text-zinc-400" />
          <h2 className="text-[15px] font-semibold text-zinc-100 tracking-tight">Real-Time System &amp; Worker Logs</h2>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          <div className="relative flex-1 sm:flex-initial">
            <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              placeholder="Filter logs..."
              value={logFilter}
              onChange={(e) => onFilterChange(e.target.value)}
              className="w-full sm:w-52 pl-8 pr-3 py-1.5 bg-white/[0.04] border border-white/[0.075] rounded-xl text-xs text-zinc-200 placeholder-zinc-500 outline-none focus:border-white/[0.2]"
            />
          </div>

          <button
            type="button"
            onClick={() => onAutoScrollChange(!autoScrollLogs)}
            className={`px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors ${autoScrollLogs
              ? 'bg-blue-500/15 text-blue-200 border-blue-500/30'
              : 'bg-white/[0.045] text-zinc-400 border-white/[0.075] hover:text-zinc-200'
              }`}
          >
            {autoScrollLogs ? 'Auto-scroll ON' : 'Auto-scroll OFF'}
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-4 bg-[#0c0d10] font-mono text-[11.5px] leading-relaxed space-y-1 select-text">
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
              <div key={i} className="flex items-start gap-2 break-all hover:bg-white/[0.025] px-1.5 py-0.5 rounded transition-colors">
                <span className="text-zinc-600 shrink-0">
                  [{formatInTz(l.time, selectedTz, 'time-only')}]
                </span>
                <span className={`shrink-0 font-medium ${isSystem ? 'text-amber-300/85' : 'text-zinc-400'}`}>
                  {isSystem ? '[SYSTEM]' : `[${l.applywizz_id}]`}
                </span>
                <span className={
                  isErr ? 'text-rose-300 font-medium' : isSuccess ? 'text-emerald-300/90' : 'text-zinc-300'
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
  );
}
