import { AlertOctagon, ExternalLink, RefreshCw } from 'lucide-react';
import { getViewContentState } from '../../api/queryState.js';

export default function ErrorsView({
  errors,
  filteredErrors,
  loading,
  error,
  errorFilter,
  onFilterChange,
  onRefresh,
  selectedTz,
  selectedRunId,
  selectedRunObj,
  viewMode,
  fromDate,
  toDate,
  formatInTz
}) {
  const contentState = getViewContentState({ error, loading, hasRows: filteredErrors.length > 0 });
  const appErrorCount = errors.filter(e => e.reason !== 'no_apply_button').length;
  const preflightCount = errors.filter(e => e.reason === 'no_apply_button').length;

  return (
    <div className="bg-[#111216] border border-white/[0.075] rounded-2xl overflow-hidden flex flex-col">
      <div className="px-5 sm:px-6 py-4 border-b border-white/[0.075] flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <h2 className="text-[15px] font-semibold text-zinc-100 tracking-tight flex items-center gap-2">
            <AlertOctagon className="w-4 h-4 text-rose-400/85" />
            <span>Failed Applications</span>
          </h2>
          <p className="text-xs text-zinc-500 mt-0.5">
            Jobs that encountered errors ({viewMode === 'run' ? (selectedRunObj?.name || selectedRunId || 'Selected Run') : `${fromDate} to ${toDate}`})
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="inline-flex items-center gap-1 bg-white/[0.04] p-1 rounded-xl border border-white/[0.075]">
            <button
              type="button"
              onClick={() => onFilterChange('all')}
              className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors ${errorFilter === 'all'
                ? 'bg-[#252730] text-zinc-100'
                : 'text-zinc-400 hover:text-zinc-200'}`}
            >
              All ({errors.length})
            </button>
            <button
              type="button"
              onClick={() => onFilterChange('app_error')}
              className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors ${errorFilter === 'app_error'
                ? 'bg-rose-400/15 text-rose-200'
                : 'text-zinc-400 hover:text-zinc-200'}`}
            >
              Execution ({appErrorCount})
            </button>
            <button
              type="button"
              onClick={() => onFilterChange('preflight')}
              className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors ${errorFilter === 'preflight'
                ? 'bg-amber-400/15 text-amber-200'
                : 'text-zinc-400 hover:text-zinc-200'}`}
            >
              Preflight ({preflightCount})
            </button>
          </div>

          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="p-2 rounded-xl bg-white/[0.045] hover:bg-white/[0.09] border border-white/[0.075] text-zinc-400 hover:text-zinc-100 transition-colors"
            title="Refresh Errors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Desktop Table */}
      <div className="hidden md:block overflow-x-auto min-h-[380px]">
        <table className="w-full text-left text-[13px]">
          <thead className="text-zinc-500 uppercase text-[11px] tracking-wider font-medium border-b border-white/[0.075]">
            <tr>
              <th className="px-4 py-3 w-12 text-center font-mono">#</th>
              <th className="px-5 py-3">Timestamp ({selectedTz})</th>
              <th className="px-5 py-3">ApplyWizz ID</th>
              <th className="px-5 py-3">Job Title &amp; Company</th>
              <th className="px-5 py-3">Failed Reason</th>
              <th className="px-5 py-3 text-right">Job Link</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/[0.04]">
            {contentState === 'error' ? (
              <tr>
                <td colSpan="6" role="alert" className="px-6 py-12 text-center text-rose-300 text-xs">{error}</td>
              </tr>
            ) : contentState === 'loading' ? (
              <tr>
                <td colSpan="6" className="px-6 py-12 text-center text-zinc-500 text-xs">
                  <div className="inline-flex items-center gap-2">
                    <RefreshCw className="w-4 h-4 animate-spin text-rose-400" />
                    <span>Loading failed applications...</span>
                  </div>
                </td>
              </tr>
            ) : contentState === 'empty' ? (
              <tr>
                <td colSpan="6" className="px-6 py-12 text-center text-zinc-500 text-xs">
                  No failed jobs found matching this filter. Clean run!
                </td>
              </tr>
            ) : (
              filteredErrors.map((err, i) => (
                <tr key={i} className="hover:bg-white/[0.02] transition-colors">
                  <td className="px-4 py-3.5 text-zinc-500 font-mono text-center text-xs">{i + 1}</td>
                  <td className="px-5 py-3.5 whitespace-nowrap text-zinc-500 font-mono text-[11px]">
                    {err.time ? formatInTz(err.time, selectedTz, 'datetime-seconds') : '-'}
                  </td>
                  <td className="px-5 py-3.5 font-mono text-xs text-zinc-200 font-medium">{err.applywizz_id}</td>
                  <td className="px-5 py-3.5 max-w-xs">
                    <div className="font-medium text-zinc-200 truncate">{err.name || 'Unknown Role'}</div>
                    <div className="text-[11px] text-zinc-500 truncate">{err.company || 'Unknown Company'}</div>
                  </td>
                  <td className="px-5 py-3.5 max-w-md">
                    {err.reason === 'no_apply_button' ? (
                      <span className="inline-block px-2.5 py-0.5 rounded-full bg-amber-400/[0.08] text-amber-300 font-mono text-[11px] break-words">
                        Preflight: No Apply Button / Expired
                      </span>
                    ) : (
                      <span className="inline-block px-2.5 py-0.5 rounded-full bg-rose-400/[0.10] text-rose-300 font-mono text-[11px] break-words">
                        {err.reason || 'Unknown error occurred'}
                      </span>
                    )}
                  </td>
                  <td className="px-5 py-3.5 text-right whitespace-nowrap">
                    {err.url ? (
                      <a
                        href={err.url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-blue-300 hover:text-blue-200 font-medium hover:underline text-xs"
                      >
                        <span>Open Dice</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    ) : (
                      <span className="text-zinc-600">-</span>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Mobile Card List */}
      <div className="md:hidden p-3 space-y-2.5">
        {contentState === 'error' ? (
          <div role="alert" className="py-10 text-center text-xs text-rose-300">{error}</div>
        ) : contentState === 'loading' ? (
          <div className="py-10 text-center text-xs text-zinc-500 inline-flex items-center justify-center gap-2 w-full">
            <RefreshCw className="w-4 h-4 animate-spin text-rose-400" />
            <span>Loading failed applications...</span>
          </div>
        ) : contentState === 'empty' ? (
          <div className="py-10 text-center text-xs text-zinc-500">No failed jobs found matching this filter.</div>
        ) : (
          filteredErrors.map((err, i) => (
            <div key={i} className="bg-white/[0.02] border border-white/[0.075] rounded-xl p-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-xs font-semibold text-zinc-200">{err.applywizz_id}</span>
                <span className="font-mono text-[11px] text-zinc-500">
                  {err.time ? formatInTz(err.time, selectedTz, 'datetime-seconds') : '-'}
                </span>
              </div>
              <div>
                <div className="text-sm font-medium text-zinc-200">{err.name || 'Unknown Role'}</div>
                <div className="text-xs text-zinc-500">{err.company || 'Unknown Company'}</div>
              </div>
              <div className="flex items-center justify-between gap-2 pt-1">
                {err.reason === 'no_apply_button' ? (
                  <span className="inline-block px-2 py-0.5 rounded-full bg-amber-400/[0.08] text-amber-300 font-mono text-[11px]">
                    Preflight: No Apply Button
                  </span>
                ) : (
                  <span className="inline-block px-2 py-0.5 rounded-full bg-rose-400/[0.10] text-rose-300 font-mono text-[11px] break-all">
                    {err.reason || 'Unknown error'}
                  </span>
                )}
                {err.url && (
                  <a
                    href={err.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-blue-300 text-xs font-medium shrink-0"
                  >
                    <span>Dice</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
