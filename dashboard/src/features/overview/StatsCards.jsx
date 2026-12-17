export default function StatsCards({ stats, loading, error, onSelectErrors }) {
  if (error) {
    return (
      <div role="alert" className="rounded-2xl border border-rose-500/20 bg-rose-950/20 px-4 py-3 text-sm text-rose-300">
        {error}
      </div>
    );
  }

  if (loading) {
    return (
      <div role="status" className="rounded-2xl border border-white/[0.075] bg-[#111216] px-4 py-8 text-center text-sm text-zinc-400">
        Loading overview statistics...
      </div>
    );
  }

  const activeClients = Number(stats.totals.active_clients) || 0;
  const clientsCompleted = stats.totals.clients_with_completed !== undefined
    ? Number(stats.totals.clients_with_completed) || 0
    : stats.clients.filter(c => (Number(c.completed_count) || 0) > 0).length;
  const coveragePct = activeClients > 0 ? Math.min(100, Math.round((clientsCompleted / activeClients) * 100)) : 0;

  const totalCompleted = Number(stats.totals.total_completed) || 0;
  const cleanCompleted = Number(stats.totals.properly_completed) || 0;
  const zohoSkipped = Number(stats.totals.completed_zoho_skipped) || 0;
  const cleanPct = totalCompleted > 0 ? Math.round((cleanCompleted / totalCompleted) * 100) : 0;
  const skippedPct = totalCompleted > 0 ? Math.max(0, 100 - cleanPct) : 0;

  const preflightFailed = Number(stats.totals.total_preflight_failed) || 0;
  const totalFailed = Number(stats.totals.total_failed) || 0;

  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-3.5">
      {/* Card 1: Client Coverage */}
      <div className="bg-[#111216] border border-white/[0.075] rounded-2xl p-4 sm:p-5 flex flex-col justify-between gap-2.5">
        <div className="flex items-center gap-2 text-[11.5px] font-medium text-zinc-400">
          <span className="w-1.5 h-1.5 rounded-full bg-blue-400/85 shrink-0" />
          <span>Client Coverage</span>
        </div>
        <div className="flex items-baseline justify-between gap-2 flex-wrap">
          <h3 className="text-2xl sm:text-[28px] font-semibold tracking-tight text-zinc-100 leading-none">
            {clientsCompleted}
            <span className="text-sm sm:text-base font-medium text-zinc-500 ml-1">/ {activeClients}</span>
          </h3>
          <span className="text-xs text-zinc-500">{coveragePct}% active</span>
        </div>
        <div className="h-[3px] w-full bg-white/[0.06] rounded-full overflow-hidden">
          <div className="h-full bg-blue-400/55 rounded-full transition-all" style={{ width: `${coveragePct}%` }} />
        </div>
      </div>

      {/* Card 2: Clean & Zoho Proof */}
      <div className="bg-[#111216] border border-white/[0.075] rounded-2xl p-4 sm:p-5 flex flex-col justify-between gap-2.5">
        <div className="flex items-center gap-2 text-[11.5px] font-medium text-zinc-400">
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-400/85 shrink-0" />
          <span>Clean &amp; Zoho Proof</span>
        </div>
        <div className="flex items-baseline justify-between gap-2 flex-wrap">
          <h3 className="text-2xl sm:text-[28px] font-semibold tracking-tight text-zinc-100 leading-none">
            {cleanCompleted}
            <span className="text-sm sm:text-base font-medium text-zinc-500 ml-1">/ {totalCompleted}</span>
          </h3>
          <span className="text-xs text-zinc-500">{zohoSkipped} skipped</span>
        </div>
        <div className="h-[3px] w-full bg-white/[0.06] rounded-full overflow-hidden flex">
          <div className="h-full bg-emerald-400/60 transition-all" style={{ width: `${cleanPct}%` }} />
          {zohoSkipped > 0 && (
            <div className="h-full bg-amber-400/50 transition-all" style={{ width: `${skippedPct}%` }} />
          )}
        </div>
      </div>

      {/* Card 3: Preflight Filtered */}
      <div className="bg-[#111216] border border-white/[0.075] rounded-2xl p-4 sm:p-5 flex flex-col justify-between gap-2.5">
        <div className="flex items-center gap-2 text-[11.5px] font-medium text-zinc-400">
          <span className="w-1.5 h-1.5 rounded-full bg-amber-400/85 shrink-0" />
          <span>Preflight Filtered</span>
        </div>
        <div className="flex items-baseline justify-between gap-2 flex-wrap">
          <h3 className="text-2xl sm:text-[28px] font-semibold tracking-tight text-zinc-100 leading-none">
            {preflightFailed}
          </h3>
          <span className="text-xs text-zinc-500">expired / external</span>
        </div>
        <p className="text-[11px] text-zinc-500">No apply button detected</p>
      </div>

      {/* Card 4: Execution Failures (clickable) */}
      <button
        type="button"
        onClick={onSelectErrors}
        className="text-left bg-[#111216] border border-white/[0.075] hover:border-white/[0.14] rounded-2xl p-4 sm:p-5 flex flex-col justify-between gap-2.5 transition-colors cursor-pointer"
        title="Inspect failed applications"
      >
        <div className="flex items-center gap-2 text-[11.5px] font-medium text-zinc-400">
          <span className="w-1.5 h-1.5 rounded-full bg-rose-400/85 shrink-0" />
          <span>Execution Failures</span>
        </div>
        <div className="flex items-baseline justify-between gap-2 flex-wrap">
          <h3 className="text-2xl sm:text-[28px] font-semibold tracking-tight text-zinc-100 leading-none">
            {totalFailed}
          </h3>
          <span className="text-xs text-zinc-500">Inspect &rarr;</span>
        </div>
        <p className="text-[11px] text-zinc-500">Execution errors in window</p>
      </button>
    </div>
  );
}
