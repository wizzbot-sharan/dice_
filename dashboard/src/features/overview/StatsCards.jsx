import { AlertOctagon, AlertTriangle, Layers, ShieldCheck, UserCheck, Users, XCircle } from 'lucide-react';

export default function StatsCards({ stats, loading, error }) {
  if (error) {
    return <div role="alert" className="rounded-xl border border-rose-800/60 bg-rose-950/40 px-4 py-3 text-sm text-rose-300">{error}</div>;
  }

  if (loading) {
    return <div role="status" className="rounded-xl border border-zinc-800 bg-[#000000] px-4 py-8 text-center text-sm text-zinc-400">Loading overview statistics...</div>;
  }

  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-7 gap-3 lg:gap-4">

              {/* Card 1: Active Clients */}
              <div className="bg-[#000000] border border-zinc-800 rounded-2xl p-4 flex items-center justify-between shadow-xl relative overflow-hidden group hover:border-blue-500/40 transition-all">
                <div>
                  <p className="text-[11px] font-medium text-zinc-400 uppercase tracking-wider">Active Clients</p>
                  <h3 className="text-2xl font-bold tracking-tight text-white mt-1">
                    {stats.totals.active_clients || 0}
                  </h3>
                  <p className="text-[10px] text-zinc-500 mt-0.5">from CRM info</p>
                </div>
                <div className="w-10 h-10 rounded-xl bg-blue-500/10 border border-blue-500/20 text-blue-400 flex items-center justify-center shrink-0">
                  <Users className="w-5 h-5" />
                </div>
              </div>

              {/* Card 2: Clients with >=1 Completed Job */}
              <div className="bg-[#000000] border border-zinc-800 rounded-2xl p-4 flex items-center justify-between shadow-xl relative overflow-hidden group hover:border-cyan-500/40 transition-all">
                <div>
                  <p className="text-[11px] font-medium text-zinc-400 uppercase tracking-wider">Clients Completed</p>
                  <h3 className="text-2xl font-bold tracking-tight text-cyan-400 mt-1">
                    {stats.totals.clients_with_completed !== undefined
                      ? stats.totals.clients_with_completed
                      : stats.clients.filter(c => (Number(c.completed_count) || 0) > 0).length}
                  </h3>
                  <p className="text-[10px] text-zinc-500 mt-0.5">&ge;1 completed today</p>
                </div>
                <div className="w-10 h-10 rounded-xl bg-cyan-500/10 border border-cyan-500/20 text-cyan-400 flex items-center justify-center shrink-0">
                  <UserCheck className="w-5 h-5" />
                </div>
              </div>

              {/* Card 3: Total Completed Jobs */}
              <div className="bg-[#000000] border border-zinc-800 rounded-2xl p-4 flex items-center justify-between shadow-xl relative overflow-hidden group hover:border-indigo-500/40 transition-all">
                <div>
                  <p className="text-[11px] font-medium text-zinc-400 uppercase tracking-wider">Completed Jobs</p>
                  <h3 className="text-2xl font-bold tracking-tight text-white mt-1">
                    {stats.totals.total_completed || 0}
                  </h3>
                  <p className="text-[10px] text-zinc-500 mt-0.5">in selected date</p>
                </div>
                <div className="w-10 h-10 rounded-xl bg-indigo-500/10 border border-indigo-500/20 text-indigo-400 flex items-center justify-center shrink-0">
                  <Layers className="w-5 h-5" />
                </div>
              </div>

              {/* Card 4: Completed with Zoho Skipped / Failed */}
              <div className="bg-[#000000] border border-zinc-800 rounded-2xl p-4 flex items-center justify-between shadow-xl relative overflow-hidden group hover:border-amber-500/40 transition-all">
                <div>
                  <p className="text-[11px] font-medium text-zinc-400 uppercase tracking-wider">Zoho Skipped</p>
                  <h3 className="text-2xl font-bold tracking-tight text-amber-400 mt-1">
                    {stats.totals.completed_zoho_skipped || 0}
                  </h3>
                  <p className="text-[10px] text-zinc-500 mt-0.5">completed &bull; no proof</p>
                </div>
                <div className="w-10 h-10 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-400 flex items-center justify-center shrink-0">
                  <AlertTriangle className="w-5 h-5" />
                </div>
              </div>

              {/* Card 5: Properly Completed (Clean / Nothing in reason) */}
              <div className="bg-[#000000] border border-zinc-800 rounded-2xl p-4 flex items-center justify-between shadow-xl relative overflow-hidden group hover:border-emerald-500/40 transition-all">
                <div>
                  <p className="text-[11px] font-medium text-zinc-400 uppercase tracking-wider">Clean Completed</p>
                  <h3 className="text-2xl font-bold tracking-tight text-emerald-400 mt-1">
                    {stats.totals.properly_completed || 0}
                  </h3>
                  <p className="text-[10px] text-zinc-500 mt-0.5">verified Zoho receipt</p>
                </div>
                <div className="w-10 h-10 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 flex items-center justify-center shrink-0">
                  <ShieldCheck className="w-5 h-5" />
                </div>
              </div>

              {/* Card 6: Preflight Failed */}
              <div className="bg-[#000000] border border-zinc-800 rounded-2xl p-4 flex items-center justify-between shadow-xl relative overflow-hidden group hover:border-amber-500/40 transition-all">
                <div>
                  <p className="text-[11px] font-medium text-zinc-400 uppercase tracking-wider">Preflight Failed</p>
                  <h3 className="text-2xl font-bold tracking-tight text-amber-400 mt-1">
                    {stats.totals.total_preflight_failed || 0}
                  </h3>
                  <p className="text-[10px] text-zinc-500 mt-0.5">no apply button / expired</p>
                </div>
                <div className="w-10 h-10 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-400 flex items-center justify-center shrink-0">
                  <AlertOctagon className="w-5 h-5" />
                </div>
              </div>

              {/* Card 7: Failed Jobs */}
              <div className="bg-[#000000] border border-zinc-800 rounded-2xl p-4 flex items-center justify-between shadow-xl relative overflow-hidden group hover:border-rose-500/40 transition-all">
                <div>
                  <p className="text-[11px] font-medium text-zinc-400 uppercase tracking-wider">Failed Jobs</p>
                  <h3 className="text-2xl font-bold tracking-tight text-rose-400 mt-1">
                    {stats.totals.total_failed || 0}
                  </h3>
                  <p className="text-[10px] text-zinc-500 mt-0.5">execution errors</p>
                </div>
                <div className="w-10 h-10 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-400 flex items-center justify-center shrink-0">
                  <XCircle className="w-5 h-5" />
                </div>
              </div>

            </div>
  );
}
