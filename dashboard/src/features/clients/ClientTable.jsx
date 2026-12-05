import { Ban, ChevronDown, ChevronRight, Eye, EyeOff, Lock, Play, RefreshCw, RotateCcw, Trash2, X } from 'lucide-react';

export default function ClientTable({ clients, loading, error, onRun, onPurge, onOpen, onBlacklist, onCredential, state }) {
  const { actionInProgress, blacklistedList, credCustomEmail, credCustomPass, credPopoverRef, credSelectedType, credShowPass, credUseDefaultPass, fetchBlacklistedClients, formatInTz, handleResetCredentials, handleRestoreClient, handleSaveCredentials, isSavingCreds, loadingBlacklist, openCredentialPopoverId, renderNavMenu, runningClients, saveCredsError, selectedRunId, selectedRunObj, selectedTz, setCredCustomEmail, setCredCustomPass, setCredSelectedType, setCredShowPass, setCredUseDefaultPass, setOpenCredentialPopoverId, fromDate, toDate, viewMode } = state;
  const stats = { clients };
  const loadingStats = loading;

  return (
    <>
                <div className="space-y-6">
                  <div className="bg-[#000000] border border-zinc-800 rounded-2xl shadow-xl overflow-hidden flex flex-col">
                  <div className="px-6 py-4 border-b border-zinc-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-[#000000]">
                    <div className="flex items-center gap-3">
                      {renderNavMenu("text-blue-400")}
                      <div>
                        <h2 className="text-base font-semibold text-white tracking-tight">Client Performance Overview</h2>
                        <p className="text-xs text-zinc-400">
                          {viewMode === 'run' ? `Run: ${selectedRunObj?.name || selectedRunId || 'Selected Run'}` : `Date window: ${fromDate} to ${toDate}`}
                        </p>
                      </div>
                    </div>
                    <div className="text-xs text-zinc-400">
                      Showing <span className="text-zinc-200 font-semibold">{stats.clients.length}</span> clients
                    </div>
                  </div>

                  <div className="overflow-x-auto min-h-[450px]">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-[#000000] text-zinc-400 uppercase tracking-wider font-semibold border-b border-zinc-800">
                        <tr>
                          <th className="px-4 py-3.5 w-12 text-center text-zinc-500 font-mono">#</th>
                          <th className="px-6 py-3.5">ApplyWizz ID</th>
                          <th className="px-6 py-3.5">Dice Login Email / Creds</th>
                          <th className="px-6 py-3.5 text-center">Completed</th>
                          <th className="px-6 py-3.5 text-center">Preflight Failed</th>
                          <th className="px-6 py-3.5 text-center">Failed</th>
                          <th className="px-6 py-3.5 text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-800/60">
                        {error ? (
                          <tr>
                            <td colSpan="7" role="alert" className="px-6 py-12 text-center text-rose-300">{error}</td>
                          </tr>
                        ) : loadingStats ? (
                          <tr>
                            <td colSpan="7" className="px-6 py-12 text-center text-zinc-500">
                              <div className="inline-flex items-center gap-2">
                                <RefreshCw className="w-4 h-4 animate-spin text-blue-500" />
                                <span>Loading client records...</span>
                              </div>
                            </td>
                          </tr>
                        ) : stats.clients.length === 0 ? (
                          <tr>
                            <td colSpan="7" className="px-6 py-12 text-center text-zinc-500">
                              No client job activity recorded for this date range.
                            </td>
                          </tr>
                        ) : (
                          stats.clients.map((client, idx) => (
                            <tr key={idx} className="hover:bg-zinc-800/30 transition-colors">
                              <td className="px-4 py-3.5 text-zinc-500 font-mono text-center font-medium">
                                {idx + 1}
                              </td>
                              <td className="px-6 py-3.5 font-medium text-zinc-100 font-mono">
                                {client.applywizz_id}
                              </td>
                              <td className="px-6 py-3.5 relative">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onCredential(client);
                                  }}
                                  className="group inline-flex items-center gap-1.5 text-left text-zinc-300 hover:text-white transition-colors focus:outline-none"
                                  title="Click to view or edit Dice login credentials (email & password)"
                                >
                                  <span className="font-mono text-xs max-w-[200px] truncate">
                                    {client.active_email || client.company_email || <span className="text-zinc-600 italic">Not set</span>}
                                  </span>

                                  {/* Badge for Email Type */}
                                  {client.email_type === 'personal' && (
                                    <span className="px-1.5 py-0.5 rounded text-[10px] bg-purple-500/10 text-purple-400 border border-purple-500/20 font-medium">
                                      Personal
                                    </span>
                                  )}
                                  {client.email_type === 'custom' && (
                                    <span className="px-1.5 py-0.5 rounded text-[10px] bg-blue-500/10 text-blue-400 border border-blue-500/20 font-medium">
                                      Custom
                                    </span>
                                  )}

                                  {/* Custom Password Indicator */}
                                  {client.has_custom_password && (
                                    <span title="Custom password active" className="inline-flex items-center text-amber-400">
                                      <Lock className="w-3 h-3" />
                                    </span>
                                  )}

                                  {/* Zoho Indicator Dot */}
                                  <span
                                    className={`w-2 h-2 rounded-full inline-block shrink-0 ${client.zoho_connected ? 'bg-emerald-500 shadow-sm shadow-emerald-500/50' : 'bg-zinc-600'}`}
                                    title={client.zoho_connected ? 'Zoho Mail Connected' : 'Zoho Mail Not Connected'}
                                  />

                                  <ChevronDown className="w-3.5 h-3.5 text-zinc-500 group-hover:text-zinc-300 transition-colors shrink-0" />
                                </button>

                                {/* Interactive Popover */}
                                {openCredentialPopoverId === client.applywizz_id && (
                                  <div
                                    ref={credPopoverRef}
                                    onClick={(e) => e.stopPropagation()}
                                    className="absolute left-6 top-12 z-50 w-80 sm:w-96 bg-zinc-900 border border-zinc-700/80 rounded-xl shadow-2xl p-4 text-xs font-sans text-zinc-200"
                                    style={{ filter: 'drop-shadow(0 20px 25px rgba(0, 0, 0, 0.7))' }}
                                  >
                                    {/* Header */}
                                    <div className="flex items-center justify-between pb-3 border-b border-zinc-800">
                                      <div className="flex items-center gap-2">
                                        <Lock className="w-4 h-4 text-blue-400" />
                                        <span className="font-semibold text-zinc-100 text-sm">Dice Login Credentials</span>
                                      </div>
                                      <button
                                        onClick={() => setOpenCredentialPopoverId(null)}
                                        className="text-zinc-400 hover:text-zinc-200 p-1 rounded-md hover:bg-zinc-800 transition-colors"
                                      >
                                        <X className="w-3.5 h-3.5" />
                                      </button>
                                    </div>

                                    <div className="mt-2 text-[11px] text-zinc-400">
                                      Configure Dice login email & password for <span className="font-mono text-blue-400 font-semibold">{client.applywizz_id}</span>
                                    </div>

                                    {/* Email Radio Selection */}
                                    <div className="mt-3.5 space-y-2">
                                      <div className="text-[10px] font-bold uppercase tracking-wider text-zinc-500">Login Email Option</div>

                                      {/* 1. Company Email */}
                                      <label className={`flex items-start gap-2.5 p-2 rounded-lg cursor-pointer transition-colors border ${credSelectedType === 'company' ? 'bg-blue-500/10 border-blue-500/30 text-white' : 'border-zinc-800/80 hover:bg-zinc-800/40 text-zinc-300'}`}>
                                        <input
                                          type="radio"
                                          name={`email_type_${client.applywizz_id}`}
                                          value="company"
                                          checked={credSelectedType === 'company'}
                                          onChange={() => setCredSelectedType('company')}
                                          className="mt-0.5 accent-blue-500"
                                        />
                                        <div className="flex-1 min-w-0">
                                          <div className="font-medium text-xs flex items-center justify-between">
                                            <span>Company Email</span>
                                            <span className="text-[10px] text-zinc-500 font-mono">Default</span>
                                          </div>
                                          <div className="font-mono text-[11px] text-zinc-400 truncate mt-0.5">
                                            {client.company_email || <span className="text-zinc-600 italic">None registered in CRM</span>}
                                          </div>
                                        </div>
                                      </label>

                                      {/* 2. Personal Email */}
                                      <label className={`flex items-start gap-2.5 p-2 rounded-lg transition-colors border ${!client.personal_email ? 'opacity-40 cursor-not-allowed border-zinc-800/50' : credSelectedType === 'personal' ? 'bg-purple-500/10 border-purple-500/30 text-white cursor-pointer' : 'border-zinc-800/80 hover:bg-zinc-800/40 text-zinc-300 cursor-pointer'}`}>
                                        <input
                                          type="radio"
                                          name={`email_type_${client.applywizz_id}`}
                                          value="personal"
                                          disabled={!client.personal_email}
                                          checked={credSelectedType === 'personal'}
                                          onChange={() => client.personal_email && setCredSelectedType('personal')}
                                          className="mt-0.5 accent-purple-500"
                                        />
                                        <div className="flex-1 min-w-0">
                                          <div className="font-medium text-xs flex items-center justify-between">
                                            <span>Personal Email</span>
                                            <span className="text-[10px] text-purple-400 font-mono">CRM</span>
                                          </div>
                                          <div className="font-mono text-[11px] text-zinc-400 truncate mt-0.5">
                                            {client.personal_email || <span className="text-zinc-600 italic">None registered in CRM</span>}
                                          </div>
                                        </div>
                                      </label>

                                      {/* 3. Custom Email */}
                                      <label className={`flex items-start gap-2.5 p-2 rounded-lg cursor-pointer transition-colors border ${credSelectedType === 'custom' ? 'bg-blue-500/10 border-blue-500/30 text-white' : 'border-zinc-800/80 hover:bg-zinc-800/40 text-zinc-300'}`}>
                                        <input
                                          type="radio"
                                          name={`email_type_${client.applywizz_id}`}
                                          value="custom"
                                          checked={credSelectedType === 'custom'}
                                          onChange={() => setCredSelectedType('custom')}
                                          className="mt-0.5 accent-blue-500"
                                        />
                                        <div className="flex-1 min-w-0">
                                          <div className="font-medium text-xs flex items-center justify-between">
                                            <span>Custom Email Override</span>
                                            <span className="text-[10px] text-blue-400 font-mono">Manual</span>
                                          </div>
                                          {credSelectedType === 'custom' && (
                                            <input
                                              type="email"
                                              value={credCustomEmail}
                                              onChange={(e) => setCredCustomEmail(e.target.value)}
                                              placeholder="Type custom login email..."
                                              className="mt-2 w-full bg-zinc-950 border border-zinc-700 rounded-md px-2.5 py-1.5 text-xs text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-blue-500"
                                              autoFocus
                                            />
                                          )}
                                        </div>
                                      </label>
                                    </div>

                                    {/* Password Configuration */}
                                    <div className="mt-4 pt-3 border-t border-zinc-800">
                                      <div className="text-[10px] font-bold uppercase tracking-wider text-zinc-500 mb-2">Password Configuration</div>

                                      <label className="flex items-center gap-2 p-1 text-xs text-zinc-300 cursor-pointer">
                                        <input
                                          type="checkbox"
                                          checked={credUseDefaultPass}
                                          onChange={(e) => setCredUseDefaultPass(e.target.checked)}
                                          className="accent-blue-500 rounded"
                                        />
                                        <span>Use Standard Default Password</span>
                                      </label>

                                      {!credUseDefaultPass && (
                                        <div className="mt-2 relative">
                                          <input
                                            type={credShowPass ? "text" : "password"}
                                            value={credCustomPass}
                                            onChange={(e) => setCredCustomPass(e.target.value)}
                                            placeholder="Enter custom Dice password..."
                                            className="w-full bg-zinc-950 border border-zinc-700 rounded-md px-2.5 py-1.5 pr-8 text-xs text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-blue-500"
                                          />
                                          <button
                                            type="button"
                                            onClick={() => setCredShowPass(!credShowPass)}
                                            className="absolute right-2.5 top-2 text-zinc-500 hover:text-zinc-300 transition-colors"
                                          >
                                            {credShowPass ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                                          </button>
                                        </div>
                                      )}
                                    </div>

                                    {/* Zoho Connectivity Notice */}
                                    <div className="mt-3.5 py-1.5 px-2.5 rounded-lg bg-zinc-950/80 border border-zinc-800 flex items-center justify-between text-[11px]">
                                      <span className="text-zinc-400">Zoho Mail Reader:</span>
                                      <span className={`inline-flex items-center gap-1 font-medium ${client.zoho_connected ? 'text-emerald-400' : 'text-zinc-500'}`}>
                                        <span className={`w-1.5 h-1.5 rounded-full ${client.zoho_connected ? 'bg-emerald-400' : 'bg-zinc-600'}`} />
                                        {client.zoho_connected ? 'Connected' : 'Not Connected'}
                                      </span>
                                    </div>

                                    {/* Error Message */}
                                    {saveCredsError && (
                                      <div className="mt-2.5 p-2 rounded-md bg-red-950/50 border border-red-800/80 text-red-300 text-[11px]">
                                        {saveCredsError}
                                      </div>
                                    )}

                                    {/* Popover Actions */}
                                    <div className="mt-4 pt-3 border-t border-zinc-800 flex items-center justify-between gap-2">
                                      {(client.email_type !== 'company' || client.has_custom_password) ? (
                                        <button
                                          type="button"
                                          disabled={isSavingCreds}
                                          onClick={() => handleResetCredentials(client)}
                                          className="text-[11px] text-zinc-400 hover:text-zinc-200 underline decoration-zinc-600 hover:decoration-zinc-400 disabled:opacity-50"
                                        >
                                          Reset Default
                                        </button>
                                      ) : <div />}

                                      <div className="flex items-center gap-2">
                                        <button
                                          type="button"
                                          disabled={isSavingCreds}
                                          onClick={() => setOpenCredentialPopoverId(null)}
                                          className="px-2.5 py-1 rounded-md text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800 text-xs transition-colors"
                                        >
                                          Cancel
                                        </button>
                                        <button
                                          type="button"
                                          disabled={isSavingCreds}
                                          onClick={() => handleSaveCredentials(client)}
                                          className="px-3 py-1.5 rounded-md bg-blue-600 hover:bg-blue-500 text-white font-medium text-xs flex items-center gap-1.5 transition-colors shadow-sm disabled:opacity-50"
                                        >
                                          {isSavingCreds ? (
                                            <>
                                              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                                              <span>Saving...</span>
                                            </>
                                          ) : (
                                            <span>Save & Apply</span>
                                          )}
                                        </button>
                                      </div>
                                    </div>
                                  </div>
                                )}
                              </td>
                              <td className="px-6 py-3.5 text-center">
                                <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold ${(client.completed_count || 0) > 0
                                  ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                                  : 'bg-zinc-800/60 text-zinc-500'
                                  }`}>
                                  {client.completed_count || 0}
                                </span>
                              </td>
                              <td className="px-6 py-3.5 text-center">
                                <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold ${(client.preflight_failed_count || 0) > 0
                                  ? 'bg-amber-500/10 text-amber-400 border border-amber-500/20'
                                  : 'bg-zinc-800/60 text-zinc-500'
                                  }`} title="Jobs with no apply button, external apply, or expired">
                                  {client.preflight_failed_count || 0}
                                </span>
                              </td>
                              <td className="px-6 py-3.5 text-center">
                                <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold ${(client.failed_count || 0) > 0
                                  ? 'bg-rose-500/10 text-rose-400 border border-rose-500/20'
                                  : 'bg-zinc-800/60 text-zinc-500'
                                  }`}>
                                  {client.failed_count || 0}
                                </span>
                              </td>
                              <td className="px-6 py-3.5 text-right">
                                <div className="inline-flex items-center gap-2 justify-end">
                                  <button
                                    onClick={() => onRun(client)}
                                    disabled={runningClients[client.applywizz_id]}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 bg-emerald-950/40 hover:bg-emerald-900/60 text-emerald-400 hover:text-emerald-300 rounded-lg text-xs font-medium transition-all border border-emerald-800/60 disabled:opacity-50"
                                    title="Run unapplied scraped jobs for this client"
                                  >
                                    {runningClients[client.applywizz_id] ? (
                                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                                    ) : (
                                      <Play className="w-3.5 h-3.5 fill-current" />
                                    )}
                                    <span>Run</span>
                                  </button>
                                  <button
                                    onClick={() => onPurge(client)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 bg-red-950/40 hover:bg-red-900/60 text-red-400 hover:text-red-300 rounded-lg text-xs font-medium transition-all border border-red-800/60"
                                    title="Purge active queue and backlog for this client"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                    <span>Purge</span>
                                  </button>
                                  <button
                                    onClick={() => onOpen(client)}
                                    className="inline-flex items-center gap-1 px-3 py-1 bg-zinc-800 hover:bg-blue-600 hover:text-white text-zinc-300 rounded-lg text-xs font-medium transition-all border border-zinc-700 hover:border-transparent"
                                  >
                                    <span>All Stats</span>
                                    <ChevronRight className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    onClick={() => onBlacklist(client.applywizz_id)}
                                    disabled={actionInProgress[client.applywizz_id]}
                                    className="inline-flex items-center justify-center p-1.5 bg-zinc-900 hover:bg-red-950/60 text-zinc-400 hover:text-red-400 rounded-lg text-xs transition-all border border-zinc-800 hover:border-red-800/60 disabled:opacity-50"
                                    title={`Blacklist ${client.applywizz_id} (Exclude from all runs)`}
                                  >
                                    {actionInProgress[client.applywizz_id] ? (
                                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                                    ) : (
                                      <span className="text-sm leading-none">🗑️</span>
                                    )}
                                  </button>
                                </div>
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* BLACKLISTED CLIENTS SECTION */}
                <div className="bg-[#000000] border border-zinc-800 rounded-2xl shadow-xl overflow-hidden flex flex-col">
                  <div className="px-6 py-4 border-b border-zinc-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-[#000000]">
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-lg bg-red-500/10 border border-red-500/20 flex items-center justify-center text-red-400 shrink-0">
                        <Ban className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <h2 className="text-base font-semibold text-white tracking-tight">Blacklisted Clients</h2>
                          <span className="px-2 py-0.5 text-xs font-semibold rounded-full bg-red-500/10 text-red-400 border border-red-500/20">
                            {blacklistedList.length}
                          </span>
                        </div>
                        <p className="text-xs text-zinc-400">
                          These clients are excluded from morning cron, background pollers, and all automated job applications.
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={fetchBlacklistedClients}
                        disabled={loadingBlacklist}
                        className="p-1.5 text-zinc-400 hover:text-white bg-zinc-900 border border-zinc-800 rounded-lg hover:bg-zinc-800 transition-colors"
                        title="Refresh blacklist"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${loadingBlacklist ? 'animate-spin' : ''}`} />
                      </button>
                    </div>
                  </div>

                  <div className="overflow-x-auto min-h-[140px]">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-[#000000] text-zinc-400 uppercase tracking-wider font-semibold border-b border-zinc-800">
                        <tr>
                          <th className="px-4 py-3.5 w-12 text-center text-zinc-500 font-mono">#</th>
                          <th className="px-6 py-3.5">ApplyWizz ID</th>
                          <th className="px-6 py-3.5">Company Email</th>
                          <th className="px-6 py-3.5">Blacklisted At</th>
                          <th className="px-6 py-3.5">Reason</th>
                          <th className="px-6 py-3.5 text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-800/60">
                        {loadingBlacklist ? (
                          <tr>
                            <td colSpan="6" className="px-6 py-8 text-center text-zinc-500">
                              <div className="inline-flex items-center gap-2">
                                <RefreshCw className="w-4 h-4 animate-spin text-red-500" />
                                <span>Loading blacklisted records...</span>
                              </div>
                            </td>
                          </tr>
                        ) : blacklistedList.length === 0 ? (
                          <tr>
                            <td colSpan="6" className="px-6 py-8 text-center text-zinc-500">
                              No clients are currently blacklisted. All active clients are eligible for jobs.
                            </td>
                          </tr>
                        ) : (
                          blacklistedList.map((bClient, idx) => (
                            <tr key={bClient.applywizz_id || idx} className="hover:bg-zinc-800/30 transition-colors">
                              <td className="px-4 py-3.5 text-zinc-500 font-mono text-center font-medium">
                                {idx + 1}
                              </td>
                              <td className="px-6 py-3.5 font-medium text-red-300 font-mono">
                                {bClient.applywizz_id}
                              </td>
                              <td className="px-6 py-3.5 text-zinc-400">
                                {bClient.company_email || <span className="text-zinc-600 italic">Not set</span>}
                              </td>
                              <td className="px-6 py-3.5 text-zinc-400">
                                {formatInTz(bClient.created_at, selectedTz, 'datetime-short')}
                              </td>
                              <td className="px-6 py-3.5 text-zinc-400">
                                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-zinc-900 text-zinc-400 border border-zinc-800">
                                  {bClient.reason || 'Manually excluded'}
                                </span>
                              </td>
                              <td className="px-6 py-3.5 text-right">
                                <button
                                  onClick={() => handleRestoreClient(bClient.applywizz_id)}
                                  disabled={actionInProgress[bClient.applywizz_id]}
                                  className="inline-flex items-center gap-1.5 px-3 py-1 bg-emerald-950/40 hover:bg-emerald-900/60 text-emerald-400 hover:text-emerald-300 rounded-lg text-xs font-medium transition-all border border-emerald-800/60 disabled:opacity-50"
                                  title="Restore client (Return to active list and resume applications)"
                                >
                                  {actionInProgress[bClient.applywizz_id] ? (
                                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                                  ) : (
                                    <RotateCcw className="w-3.5 h-3.5" />
                                  )}
                                  <span>Restore</span>
                                </button>
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
    </>
  );
}
