import { useEffect, useState } from 'react';
import {
  Ban,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  MoreHorizontal,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  X
} from 'lucide-react';

export default function ClientTable({ clients, loading, error, onRun, onPurge, onOpen, onBlacklist, onCredential, state }) {
  const {
    actionInProgress,
    blacklistedList,
    credCustomEmail,
    credCustomPass,
    credPopoverRef,
    credSelectedType,
    credShowPass,
    credUseDefaultPass,
    fetchBlacklistedClients,
    formatInTz,
    handleResetCredentials,
    handleRestoreClient,
    handleSaveCredentials,
    isSavingCreds,
    loadingBlacklist,
    openCredentialPopoverId,
    runningClients,
    saveCredsError,
    selectedRunId,
    selectedRunObj,
    selectedTz,
    setCredCustomEmail,
    setCredCustomPass,
    setCredSelectedType,
    setCredShowPass,
    setCredUseDefaultPass,
    setOpenCredentialPopoverId,
    fromDate,
    toDate,
    viewMode
  } = state;

  const [searchQuery, setSearchQuery] = useState('');
  const [openRowMenuId, setOpenRowMenuId] = useState(null);
  const [blacklistExpanded, setBlacklistExpanded] = useState(false);

  useEffect(() => {
    if (!openRowMenuId) return;
    const handleOutside = () => setOpenRowMenuId(null);
    document.addEventListener('click', handleOutside);
    return () => document.removeEventListener('click', handleOutside);
  }, [openRowMenuId]);

  const query = searchQuery.trim().toLowerCase();
  const filteredClients = query
    ? clients.filter(c => {
        const idMatch = c.applywizz_id?.toLowerCase().includes(query);
        const email = (c.active_email || c.company_email || '').toLowerCase();
        return idMatch || email.includes(query);
      })
    : clients;

  const renderCredentialPopover = (client) => {
    if (openCredentialPopoverId !== client.applywizz_id) return null;
    return (
      <div
        ref={credPopoverRef}
        onClick={(e) => e.stopPropagation()}
        className="absolute left-0 sm:left-6 top-11 z-50 w-[min(22rem,calc(100vw-2.5rem))] sm:w-96 bg-[#181920] border border-white/[0.13] rounded-2xl shadow-2xl p-4 text-xs font-sans text-zinc-200"
      >
        <div className="flex items-center justify-between pb-3 border-b border-white/[0.075]">
          <div className="flex items-center gap-2">
            <Lock className="w-4 h-4 text-blue-400" />
            <span className="font-semibold text-zinc-100 text-sm">Dice Login Credentials</span>
          </div>
          <button
            type="button"
            onClick={() => setOpenCredentialPopoverId(null)}
            className="text-zinc-400 hover:text-zinc-200 p-1 rounded-lg hover:bg-white/[0.06] transition-colors"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="mt-2 text-[11px] text-zinc-400">
          Configure Dice login email &amp; password for <span className="font-mono text-blue-300 font-semibold">{client.applywizz_id}</span>
        </div>

        <div className="mt-3.5 space-y-2">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">Login Email Option</div>

          <label className={`flex items-start gap-2.5 p-2 rounded-xl cursor-pointer transition-colors border ${credSelectedType === 'company' ? 'bg-blue-500/10 border-blue-500/30 text-white' : 'border-white/[0.075] hover:bg-white/[0.03] text-zinc-300'}`}>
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

          <label className={`flex items-start gap-2.5 p-2 rounded-xl transition-colors border ${!client.personal_email ? 'opacity-40 cursor-not-allowed border-white/[0.05]' : credSelectedType === 'personal' ? 'bg-blue-500/10 border-blue-500/30 text-white cursor-pointer' : 'border-white/[0.075] hover:bg-white/[0.03] text-zinc-300 cursor-pointer'}`}>
            <input
              type="radio"
              name={`email_type_${client.applywizz_id}`}
              value="personal"
              disabled={!client.personal_email}
              checked={credSelectedType === 'personal'}
              onChange={() => client.personal_email && setCredSelectedType('personal')}
              className="mt-0.5 accent-blue-500"
            />
            <div className="flex-1 min-w-0">
              <div className="font-medium text-xs flex items-center justify-between">
                <span>Personal Email</span>
                <span className="text-[10px] text-zinc-400 font-mono">CRM</span>
              </div>
              <div className="font-mono text-[11px] text-zinc-400 truncate mt-0.5">
                {client.personal_email || <span className="text-zinc-600 italic">None registered in CRM</span>}
              </div>
            </div>
          </label>

          <label className={`flex items-start gap-2.5 p-2 rounded-xl cursor-pointer transition-colors border ${credSelectedType === 'custom' ? 'bg-blue-500/10 border-blue-500/30 text-white' : 'border-white/[0.075] hover:bg-white/[0.03] text-zinc-300'}`}>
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
                <span className="text-[10px] text-blue-300 font-mono">Manual</span>
              </div>
              {credSelectedType === 'custom' && (
                <input
                  type="email"
                  value={credCustomEmail}
                  onChange={(e) => setCredCustomEmail(e.target.value)}
                  placeholder="Type custom login email..."
                  className="mt-2 w-full bg-[#09090b] border border-white/[0.12] rounded-lg px-2.5 py-1.5 text-xs text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-blue-500"
                  autoFocus
                />
              )}
            </div>
          </label>
        </div>

        <div className="mt-4 pt-3 border-t border-white/[0.075]">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500 mb-2">Password Configuration</div>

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
                type={credShowPass ? 'text' : 'password'}
                value={credCustomPass}
                onChange={(e) => setCredCustomPass(e.target.value)}
                placeholder="Enter custom Dice password..."
                className="w-full bg-[#09090b] border border-white/[0.12] rounded-lg px-2.5 py-1.5 pr-8 text-xs text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-blue-500"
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

        <div className="mt-3.5 py-1.5 px-2.5 rounded-lg bg-[#09090b]/80 border border-white/[0.075] flex items-center justify-between text-[11px]">
          <span className="text-zinc-400">Zoho Mail Reader:</span>
          <span className={`inline-flex items-center gap-1.5 font-medium ${client.zoho_connected ? 'text-emerald-300' : 'text-zinc-500'}`}>
            <span className={`w-1.5 h-1.5 rounded-full ${client.zoho_connected ? 'bg-emerald-400/85' : 'bg-zinc-600'}`} />
            {client.zoho_connected ? 'Connected' : 'Not Connected'}
          </span>
        </div>

        {saveCredsError && (
          <div className="mt-2.5 p-2 rounded-lg bg-rose-950/40 border border-rose-500/25 text-rose-300 text-[11px]">
            {saveCredsError}
          </div>
        )}

        <div className="mt-4 pt-3 border-t border-white/[0.075] flex items-center justify-between gap-2">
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
              className="px-2.5 py-1 rounded-lg text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.06] text-xs transition-colors"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={isSavingCreds}
              onClick={() => handleSaveCredentials(client)}
              className="px-3 py-1.5 rounded-lg bg-blue-500/20 hover:bg-blue-500/30 border border-blue-500/35 text-blue-200 font-medium text-xs flex items-center gap-1.5 transition-colors disabled:opacity-50"
            >
              {isSavingCreds ? (
                <>
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  <span>Saving...</span>
                </>
              ) : (
                <span>Save &amp; Apply</span>
              )}
            </button>
          </div>
        </div>
      </div>
    );
  };

  const renderRowMenu = (client, keyPrefix) => {
    const menuKey = `${keyPrefix}-${client.applywizz_id}`;
    const isOpen = openRowMenuId === menuKey;
    return (
      <div className="relative inline-block">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setOpenRowMenuId(isOpen ? null : menuKey);
          }}
          className="inline-flex items-center justify-center p-1.5 rounded-lg bg-white/[0.045] hover:bg-white/[0.09] border border-white/[0.075] text-zinc-400 hover:text-zinc-100 transition-colors"
          title="More client actions"
          aria-label={`More actions for ${client.applywizz_id}`}
        >
          <MoreHorizontal className="w-3.5 h-3.5" />
        </button>

        {isOpen && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="absolute right-0 top-full mt-1.5 z-40 w-48 bg-[#181920] border border-white/[0.13] rounded-xl p-1.5 shadow-2xl text-left"
          >
            <button
              type="button"
              onClick={() => {
                setOpenRowMenuId(null);
                onCredential(client);
              }}
              className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs text-zinc-300 hover:text-white hover:bg-white/[0.06] transition-colors"
            >
              <KeyRound className="w-3.5 h-3.5 text-zinc-400" />
              <span>Edit Credentials</span>
            </button>
            <div className="h-px bg-white/[0.075] my-1" />
            <button
              type="button"
              onClick={() => {
                setOpenRowMenuId(null);
                onPurge(client);
              }}
              className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs text-rose-300 hover:bg-rose-500/10 transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Purge Queue</span>
            </button>
            <button
              type="button"
              disabled={actionInProgress[client.applywizz_id]}
              onClick={() => {
                setOpenRowMenuId(null);
                onBlacklist(client.applywizz_id);
              }}
              className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs text-rose-300 hover:bg-rose-500/10 transition-colors disabled:opacity-50"
            >
              {actionInProgress[client.applywizz_id] ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Ban className="w-3.5 h-3.5" />
              )}
              <span>Blacklist Client</span>
            </button>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      {/* Client Performance Panel */}
      <div className="bg-[#111216] border border-white/[0.075] rounded-2xl flex flex-col">
        <div className="px-5 sm:px-6 py-4 border-b border-white/[0.075] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-[15px] font-semibold text-zinc-100 tracking-tight">Client Performance</h2>
            <p className="text-xs text-zinc-500 mt-0.5">
              {viewMode === 'run'
                ? `Run: ${selectedRunObj?.name || selectedRunId || 'Selected Run'}`
                : `Date window: ${fromDate} to ${toDate}`}
              {' '}&bull; {filteredClients.length} of {clients.length} clients
            </p>
          </div>

          <div className="relative w-full sm:w-60">
            <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search ID or email..."
              className="w-full pl-8 pr-3 py-1.5 bg-white/[0.04] border border-white/[0.075] rounded-xl text-xs text-zinc-200 placeholder-zinc-500 outline-none focus:border-white/[0.2]"
            />
          </div>
        </div>

        {/* Desktop Table */}
        <div className="hidden md:block overflow-x-auto min-h-[320px]">
          <table className="w-full text-left text-[13px]">
            <thead className="text-zinc-500 uppercase text-[11px] tracking-wider font-medium border-b border-white/[0.075]">
              <tr>
                <th className="px-4 py-3 w-12 text-center font-mono">#</th>
                <th className="px-5 py-3">ApplyWizz ID</th>
                <th className="px-5 py-3">Dice Login &amp; Zoho</th>
                <th className="px-5 py-3 text-center">Completed</th>
                <th className="px-5 py-3 text-center">Preflight</th>
                <th className="px-5 py-3 text-center">Failed</th>
                <th className="px-5 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.04]">
              {error ? (
                <tr>
                  <td colSpan="7" role="alert" className="px-6 py-12 text-center text-rose-300 text-xs">{error}</td>
                </tr>
              ) : loading ? (
                <tr>
                  <td colSpan="7" className="px-6 py-12 text-center text-zinc-500 text-xs">
                    <div className="inline-flex items-center gap-2">
                      <RefreshCw className="w-4 h-4 animate-spin text-blue-400" />
                      <span>Loading client records...</span>
                    </div>
                  </td>
                </tr>
              ) : filteredClients.length === 0 ? (
                <tr>
                  <td colSpan="7" className="px-6 py-12 text-center text-zinc-500 text-xs">
                    {query ? 'No clients match your search.' : 'No client job activity recorded for this date range.'}
                  </td>
                </tr>
              ) : (
                filteredClients.map((client, idx) => (
                  <tr key={client.applywizz_id || idx} className="hover:bg-white/[0.02] transition-colors group">
                    <td className="px-4 py-3.5 text-zinc-500 font-mono text-center text-xs">
                      {idx + 1}
                    </td>
                    <td className="px-5 py-3.5 font-semibold text-zinc-100 font-mono text-xs">
                      {client.applywizz_id}
                    </td>
                    <td className="px-5 py-3.5 relative">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onCredential(client);
                        }}
                        className="group/cred inline-flex items-center gap-1.5 text-left text-zinc-400 hover:text-zinc-100 transition-colors focus:outline-none"
                        title="Click to view or edit Dice login credentials"
                      >
                        <span className="font-mono text-xs max-w-[210px] truncate">
                          {client.active_email || client.company_email || <span className="text-zinc-600 italic">Not set</span>}
                        </span>

                        {client.email_type === 'personal' && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] bg-white/[0.06] text-zinc-300 font-medium">
                            Personal
                          </span>
                        )}
                        {client.email_type === 'custom' && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] bg-white/[0.06] text-zinc-300 font-medium">
                            Custom
                          </span>
                        )}
                        {client.has_custom_password && (
                          <span title="Custom password active" className="inline-flex items-center text-amber-300/80">
                            <Lock className="w-3 h-3" />
                          </span>
                        )}
                        <span
                          className={`w-1.5 h-1.5 rounded-full inline-block shrink-0 ${client.zoho_connected ? 'bg-emerald-400/85' : 'bg-zinc-600/70'}`}
                          title={client.zoho_connected ? 'Zoho Mail Connected' : 'Zoho Mail Not Connected'}
                        />
                        <ChevronDown className="w-3 h-3 text-zinc-600 group-hover/cred:text-zinc-300 transition-colors shrink-0" />
                      </button>

                      {renderCredentialPopover(client)}
                    </td>
                    <td className="px-5 py-3.5 text-center">
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-200">
                        <span className={`w-1.5 h-1.5 rounded-full ${(client.completed_count || 0) > 0 ? 'bg-emerald-400/85' : 'bg-zinc-600/60'}`} />
                        {client.completed_count || 0}
                      </span>
                    </td>
                    <td className="px-5 py-3.5 text-center">
                      <span
                        className={`inline-flex items-center justify-center min-w-[28px] px-2 py-0.5 rounded-full text-xs font-medium ${(client.preflight_failed_count || 0) > 0
                          ? 'bg-amber-400/[0.08] text-amber-300'
                          : 'text-zinc-600'
                          }`}
                        title="Jobs with no apply button, external apply, or expired"
                      >
                        {client.preflight_failed_count || 0}
                      </span>
                    </td>
                    <td className="px-5 py-3.5 text-center">
                      <span
                        className={`inline-flex items-center justify-center min-w-[28px] px-2 py-0.5 rounded-full text-xs font-medium ${(client.failed_count || 0) > 0
                          ? 'bg-rose-400/[0.10] text-rose-300'
                          : 'text-zinc-600'
                          }`}
                      >
                        {client.failed_count || 0}
                      </span>
                    </td>
                    <td className="px-5 py-3.5 text-right">
                      <div className="inline-flex items-center gap-1.5 justify-end opacity-85 group-hover:opacity-100 transition-opacity">
                        <button
                          type="button"
                          onClick={() => onRun(client)}
                          disabled={runningClients[client.applywizz_id]}
                          className="inline-flex items-center gap-1 px-2.5 py-1 bg-white/[0.045] hover:bg-white/[0.09] text-zinc-200 rounded-lg text-xs font-medium transition-colors border border-white/[0.075] disabled:opacity-50"
                          title="Run unapplied scraped jobs for this client"
                        >
                          {runningClients[client.applywizz_id] ? (
                            <RefreshCw className="w-3 h-3 animate-spin" />
                          ) : (
                            <Play className="w-3 h-3 fill-current" />
                          )}
                          <span>Run</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpen(client)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 bg-white/[0.045] hover:bg-white/[0.09] text-zinc-200 rounded-lg text-xs font-medium transition-colors border border-white/[0.075]"
                        >
                          <span>Stats</span>
                          <ChevronRight className="w-3 h-3 text-zinc-500" />
                        </button>
                        {renderRowMenu(client, 'desktop')}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Mobile Card List */}
        <div className="md:hidden p-3 space-y-2.5">
          {error ? (
            <div role="alert" className="py-10 text-center text-xs text-rose-300">{error}</div>
          ) : loading ? (
            <div className="py-10 text-center text-xs text-zinc-500 inline-flex items-center justify-center gap-2 w-full">
              <RefreshCw className="w-4 h-4 animate-spin text-blue-400" />
              <span>Loading client records...</span>
            </div>
          ) : filteredClients.length === 0 ? (
            <div className="py-10 text-center text-xs text-zinc-500">
              {query ? 'No clients match your search.' : 'No client job activity recorded for this date range.'}
            </div>
          ) : (
            filteredClients.map((client, idx) => (
              <div
                key={client.applywizz_id || idx}
                className="relative bg-white/[0.02] border border-white/[0.075] rounded-xl p-3.5 space-y-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-mono text-sm font-semibold text-zinc-100">{client.applywizz_id}</span>
                    <span
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${client.zoho_connected ? 'bg-emerald-400/85' : 'bg-zinc-600/70'}`}
                      title={client.zoho_connected ? 'Zoho Connected' : 'Zoho Not Connected'}
                    />
                    {client.email_type !== 'company' && client.email_type && (
                      <span className="px-1.5 py-0.5 rounded text-[10px] bg-white/[0.06] text-zinc-300 font-medium capitalize">
                        {client.email_type}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => onRun(client)}
                      disabled={runningClients[client.applywizz_id]}
                      className="inline-flex items-center gap-1 px-2.5 py-1 bg-white/[0.045] hover:bg-white/[0.09] text-zinc-200 rounded-lg text-xs font-medium border border-white/[0.075] disabled:opacity-50"
                    >
                      {runningClients[client.applywizz_id] ? (
                        <RefreshCw className="w-3 h-3 animate-spin" />
                      ) : (
                        <Play className="w-3 h-3 fill-current" />
                      )}
                      <span>Run</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpen(client)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 bg-white/[0.045] hover:bg-white/[0.09] text-zinc-200 rounded-lg text-xs font-medium border border-white/[0.075]"
                    >
                      <span>Stats</span>
                    </button>
                    {renderRowMenu(client, 'mobile')}
                  </div>
                </div>

                <div className="relative">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onCredential(client);
                    }}
                    className="font-mono text-xs text-zinc-400 hover:text-zinc-200 truncate max-w-full text-left block"
                  >
                    {client.active_email || client.company_email || <span className="text-zinc-600 italic">Not set</span>}
                  </button>
                  {renderCredentialPopover(client)}
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <div className="bg-white/[0.025] border border-white/[0.05] rounded-lg py-1.5 px-2 text-center">
                    <div className="text-[10px] uppercase tracking-wider text-zinc-500">Completed</div>
                    <div className="text-sm font-semibold text-zinc-100 mt-0.5 inline-flex items-center gap-1">
                      <span className={`w-1.5 h-1.5 rounded-full ${(client.completed_count || 0) > 0 ? 'bg-emerald-400/85' : 'bg-zinc-600/60'}`} />
                      {client.completed_count || 0}
                    </div>
                  </div>
                  <div className="bg-white/[0.025] border border-white/[0.05] rounded-lg py-1.5 px-2 text-center">
                    <div className="text-[10px] uppercase tracking-wider text-zinc-500">Preflight</div>
                    <div className={`text-sm font-semibold mt-0.5 ${(client.preflight_failed_count || 0) > 0 ? 'text-amber-300' : 'text-zinc-500'}`}>
                      {client.preflight_failed_count || 0}
                    </div>
                  </div>
                  <div className="bg-white/[0.025] border border-white/[0.05] rounded-lg py-1.5 px-2 text-center">
                    <div className="text-[10px] uppercase tracking-wider text-zinc-500">Failed</div>
                    <div className={`text-sm font-semibold mt-0.5 ${(client.failed_count || 0) > 0 ? 'text-rose-300' : 'text-zinc-500'}`}>
                      {client.failed_count || 0}
                    </div>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Collapsible Blacklisted Clients Section */}
      <div className="bg-[#111216] border border-white/[0.075] rounded-2xl overflow-hidden flex flex-col">
        <div
          role="button"
          tabIndex={0}
          onClick={() => setBlacklistExpanded((prev) => !prev)}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setBlacklistExpanded((prev) => !prev); }}
          className="px-5 sm:px-6 py-3.5 flex items-center justify-between gap-3 cursor-pointer hover:bg-white/[0.02] transition-colors"
        >
          <div className="flex items-center gap-2.5">
            <Ban className="w-4 h-4 text-rose-400/80 shrink-0" />
            <h2 className="text-sm font-semibold text-zinc-100 tracking-tight">Blacklisted Clients</h2>
            <span className="px-2 py-0.5 text-[11px] font-medium rounded-full bg-rose-400/10 text-rose-300">
              {blacklistedList.length}
            </span>
          </div>
          <div className="flex items-center gap-2">
            {blacklistExpanded && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  fetchBlacklistedClients();
                }}
                disabled={loadingBlacklist}
                className="p-1.5 text-zinc-400 hover:text-zinc-100 bg-white/[0.045] border border-white/[0.075] rounded-lg hover:bg-white/[0.08] transition-colors"
                title="Refresh blacklist"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingBlacklist ? 'animate-spin' : ''}`} />
              </button>
            )}
            <span className="px-2.5 py-1 rounded-lg text-xs font-medium bg-white/[0.045] border border-white/[0.075] text-zinc-300">
              {blacklistExpanded ? 'Hide' : 'Show'}
            </span>
          </div>
        </div>

        {blacklistExpanded && (
          <div className="border-t border-white/[0.075] overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-zinc-500 uppercase text-[11px] tracking-wider font-medium border-b border-white/[0.075]">
                <tr>
                  <th className="px-4 py-3 w-12 text-center font-mono">#</th>
                  <th className="px-5 py-3">ApplyWizz ID</th>
                  <th className="px-5 py-3">Company Email</th>
                  <th className="px-5 py-3">Blacklisted At</th>
                  <th className="px-5 py-3">Reason</th>
                  <th className="px-5 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.04]">
                {loadingBlacklist ? (
                  <tr>
                    <td colSpan="6" className="px-6 py-8 text-center text-zinc-500">
                      <div className="inline-flex items-center gap-2">
                        <RefreshCw className="w-4 h-4 animate-spin text-rose-400" />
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
                    <tr key={bClient.applywizz_id || idx} className="hover:bg-white/[0.02] transition-colors">
                      <td className="px-4 py-3.5 text-zinc-500 font-mono text-center">{idx + 1}</td>
                      <td className="px-5 py-3.5 font-medium text-rose-300 font-mono">{bClient.applywizz_id}</td>
                      <td className="px-5 py-3.5 text-zinc-400 font-mono">
                        {bClient.company_email || <span className="text-zinc-600 italic">Not set</span>}
                      </td>
                      <td className="px-5 py-3.5 text-zinc-400 font-mono">
                        {formatInTz(bClient.created_at, selectedTz, 'datetime-short')}
                      </td>
                      <td className="px-5 py-3.5 text-zinc-400">
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] bg-white/[0.045] text-zinc-400 border border-white/[0.075]">
                          {bClient.reason || 'Manually excluded'}
                        </span>
                      </td>
                      <td className="px-5 py-3.5 text-right">
                        <button
                          type="button"
                          onClick={() => handleRestoreClient(bClient.applywizz_id)}
                          disabled={actionInProgress[bClient.applywizz_id]}
                          className="inline-flex items-center gap-1.5 px-3 py-1 bg-white/[0.045] hover:bg-white/[0.09] text-emerald-300 rounded-lg text-xs font-medium transition-colors border border-white/[0.075] disabled:opacity-50"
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
        )}
      </div>
    </div>
  );
}
