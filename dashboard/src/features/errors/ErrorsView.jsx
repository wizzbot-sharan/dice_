import { AlertOctagon, ExternalLink, RefreshCw } from 'lucide-react';
import { getViewContentState } from '../../api/queryState.js';

export default function ErrorsView({ errors, filteredErrors, loading, error, errorFilter, onFilterChange, onRefresh, selectedTz, selectedRunId, selectedRunObj, viewMode, fromDate, toDate, formatInTz, renderNavMenu }) {
  const contentState = getViewContentState({ error, loading, hasRows: filteredErrors.length > 0 });

  return (
    <>
                <div className="bg-[#000000] border border-zinc-800 rounded-2xl shadow-xl overflow-hidden flex flex-col">
                  <div className="px-6 py-4 border-b border-zinc-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-[#000000]">
                    <div className="flex items-center gap-3">
                      {renderNavMenu("text-rose-400")}
                      <div>
                        <h2 className="text-base font-semibold text-white tracking-tight flex items-center gap-2">
                          <AlertOctagon className="w-4 h-4 text-rose-500" />
                          <span>Failed Applications</span>
                        </h2>
                        <p className="text-xs text-zinc-400">
                          Inspection list for jobs that encountered errors ({viewMode === 'run' ? (selectedRunObj?.name || selectedRunId || 'Selected Run') : `${fromDate} to ${toDate}`})
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-3">
                      <div className="flex items-center gap-1.5 bg-zinc-900/80 p-1 rounded-xl border border-zinc-800">
                        <button
                          type="button"
                          onClick={() => onFilterChange('all')}
                          className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-all ${errorFilter === 'all'
                            ? 'bg-zinc-800 text-white shadow-sm'
                            : 'text-zinc-400 hover:text-zinc-200'}`}
                        >
                          All ({errors.length})
                        </button>
                        <button
                          type="button"
                          onClick={() => onFilterChange('app_error')}
                          className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-all ${errorFilter === 'app_error'
                            ? 'bg-rose-950/60 text-rose-300 border border-rose-800/60 shadow-sm'
                            : 'text-zinc-400 hover:text-zinc-200'}`}
                        >
                          Execution Failed ({errors.filter(e => e.reason !== 'no_apply_button').length})
                        </button>
                        <button
                          type="button"
                          onClick={() => onFilterChange('preflight')}
                          className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-all ${errorFilter === 'preflight'
                            ? 'bg-amber-950/60 text-amber-300 border border-amber-800/60 shadow-sm'
                            : 'text-zinc-400 hover:text-zinc-200'}`}
                        >
                          Preflight Failed ({errors.filter(e => e.reason === 'no_apply_button').length})
                        </button>
                      </div>

                      <button
                        onClick={onRefresh}
                        disabled={loading}
                        className="p-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 transition-colors"
                        title="Refresh Errors"
                      >
                        <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
                      </button>
                    </div>
                  </div>

                  <div className="overflow-x-auto min-h-[450px]">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-[#000000] text-zinc-400 uppercase tracking-wider font-semibold border-b border-zinc-800">
                        <tr>
                          <th className="px-4 py-3.5 w-12 text-center text-zinc-500 font-mono">#</th>
                          <th className="px-6 py-3.5">Timestamp ({selectedTz})</th>
                          <th className="px-6 py-3.5">ApplyWizz ID</th>
                          <th className="px-6 py-3.5">Job Title & Company</th>
                          <th className="px-6 py-3.5">Failed Reason</th>
                          <th className="px-6 py-3.5 text-right">Job Link</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-800/60">
                        {contentState === 'error' ? (
                          <tr>
                            <td colSpan="6" role="alert" className="px-6 py-12 text-center text-rose-300">{error}</td>
                          </tr>
                        ) : contentState === 'loading' ? (
                          <tr>
                            <td colSpan="6" className="px-6 py-12 text-center text-zinc-500">
                              <div className="inline-flex items-center gap-2">
                                <RefreshCw className="w-4 h-4 animate-spin text-rose-500" />
                                <span>Loading failed applications...</span>
                              </div>
                            </td>
                          </tr>
                        ) : contentState === 'empty' ? (
                          <tr>
                            <td colSpan="6" className="px-6 py-12 text-center text-zinc-500">
                              No failed jobs found matching this filter. Clean run!
                            </td>
                          </tr>
                        ) : (
                          filteredErrors.map((err, i) => (
                            <tr key={i} className="hover:bg-zinc-800/30 transition-colors">
                              <td className="px-4 py-3.5 text-zinc-500 font-mono text-center font-medium">
                                {i + 1}
                              </td>
                              <td className="px-6 py-3.5 whitespace-nowrap text-zinc-500 font-mono text-[11px]">
                                {err.time ? formatInTz(err.time, selectedTz, 'datetime-seconds') : '-'}
                              </td>
                              <td className="px-6 py-3.5 font-mono text-zinc-200">
                                {err.applywizz_id}
                              </td>
                              <td className="px-6 py-3.5 max-w-xs">
                                <div className="font-medium text-zinc-200 truncate">{err.name || 'Unknown Role'}</div>
                                <div className="text-[11px] text-zinc-500 truncate">{err.company || 'Unknown Company'}</div>
                              </td>
                              <td className="px-6 py-3.5 max-w-md">
                                {err.reason === 'no_apply_button' ? (
                                  <span className="inline-block px-2.5 py-1 rounded bg-amber-500/10 border border-amber-500/20 text-amber-400 font-mono text-[11px] break-words">
                                    Preflight: No Apply Button / Expired
                                  </span>
                                ) : (
                                  <span className="inline-block px-2.5 py-1 rounded bg-rose-500/10 border border-rose-500/20 text-rose-400 font-mono text-[11px] break-words">
                                    {err.reason || 'Unknown error occurred'}
                                  </span>
                                )}
                              </td>
                              <td className="px-6 py-3.5 text-right whitespace-nowrap">
                                {err.url ? (
                                  <a
                                    href={err.url}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="inline-flex items-center gap-1 text-blue-400 hover:text-blue-300 font-medium hover:underline text-xs"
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
                </div>
    </>
  );
}
