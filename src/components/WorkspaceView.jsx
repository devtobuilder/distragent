import React, { useState, useEffect } from 'react';
import { FolderGit2, RotateCcw, ShieldCheck, Globe, LogOut, RefreshCw } from 'lucide-react';
import { api } from '../lib/api.js';

export default function WorkspaceView({ cwd, onChangeCwd, authInfo, onRefreshAuth, onLogout }) {
  const [files, setFiles] = useState([]);
  const [snaps, setSnaps] = useState([]);
  const [username, setUsername] = useState(authInfo?.username || 'admin');
  const [password, setPassword] = useState('');
  const [msg, setMsg] = useState('');

  async function loadAll() {
    try {
      const [rm, sn] = await Promise.all([api.getRepoMap(cwd), api.getSnapshots(cwd)]);
      setFiles(rm.files || []);
      setSnaps(sn.snapshots || []);
    } catch {}
  }

  useEffect(() => { loadAll(); }, [cwd]);

  async function saveAuth(e) {
    e.preventDefault();
    setMsg('');
    try {
      await api.authSetup(username, password);
      setPassword('');
      setMsg('Remote login credentials saved! Distragent is protected for Cloudflare Tunnel access.');
      onRefreshAuth();
    } catch (err) {
      setMsg('Error: ' + err.message);
    }
  }

  async function restore(id) {
    try {
      const r = await api.undoSnapshot(cwd, id);
      setMsg(`Restored ${r.restored} files from ${r.id}`);
    } catch (e) {
      setMsg('Error: ' + e.message);
    }
  }

  return (
    <div className="h-full overflow-y-auto bg-[#212121] p-6">
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div>
            <h2 className="text-lg font-semibold text-white tracking-tight">Workspace, Snapshots &amp; Remote Access</h2>
            <p className="text-xs text-[#8e8e8e] mt-0.5">
              Inspect your project Repo Map, restore `.wb-snapshots`, and configure Cloudflare HTTPS login
            </p>
          </div>
          <div className="flex items-center gap-2">
            <input
              value={cwd}
              onChange={(e) => onChangeCwd(e.target.value)}
              className="w-64 rounded-xl bg-[#171717] border border-white/[0.08] px-3 py-1.5 text-xs text-white"
            />
            <button onClick={loadAll} className="p-2 rounded-xl bg-[#171717] hover:bg-[#2a2a2a] text-[#b4b4b4] cursor-pointer">
              <RefreshCw className="w-4 h-4" />
            </button>
          </div>
        </div>

        {msg && (
          <div className="rounded-xl bg-[#171717] border border-white/[0.1] px-4 py-2.5 text-xs text-emerald-300">
            {msg}
          </div>
        )}

        {/* Remote HTTPS Access + Auth */}
        <div className="rounded-2xl bg-[#171717] border border-white/[0.07] p-5 grid grid-cols-1 md:grid-cols-2 gap-6">
          <form onSubmit={saveAuth} className="space-y-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
              Remote Login Security ({authInfo?.initialized ? 'Password Set' : 'Not Configured'})
            </div>
            <p className="text-xs text-[#8e8e8e] leading-relaxed">
              Whenever Distragent is accessed remotely (Cloudflare Tunnel / external IP), login is strictly required. Set your username &amp; password below before starting the tunnel.
            </p>
            <div className="grid grid-cols-2 gap-2.5">
              <input
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Username"
                className="rounded-xl bg-[#262626] border border-white/[0.08] px-3 py-2 text-xs text-white"
              />
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="New password (6+ chars)"
                className="rounded-xl bg-[#262626] border border-white/[0.08] px-3 py-2 text-xs text-white"
              />
            </div>
            <div className="flex items-center gap-2">
              <button type="submit" className="px-4 py-1.5 rounded-full bg-white text-[#171717] hover:bg-neutral-200 text-xs font-semibold cursor-pointer">
                Save Password
              </button>
              <button type="button" onClick={onLogout} className="px-3.5 py-1.5 rounded-full bg-[#262626] hover:bg-[#333] text-xs text-[#d4d4d4] flex items-center gap-1.5 cursor-pointer">
                <LogOut className="w-3.5 h-3.5" /> Lock Session
              </button>
            </div>
          </form>

          <div className="space-y-2.5">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <Globe className="w-4 h-4 text-sky-400" /> Cloudflare HTTPS Website Access
            </div>
            <p className="text-xs text-[#8e8e8e] leading-relaxed">
              Run <code className="px-1.5 py-0.5 rounded bg-white/[0.08] text-white">Start-Remote-Tunnel.cmd</code> in <code className="px-1 py-0.5 rounded bg-white/[0.06]">C:\Users\pickl\Distragent</code> to publish your local Distragent instance over encrypted HTTPS — zero router port forwarding.
            </p>
            <div className="rounded-xl bg-[#212121] border border-white/[0.06] p-3 font-mono text-[11.5px] text-[#c4c4c4] space-y-1">
              <div># Instant public HTTPS URL (free):</div>
              <div className="text-white">cloudflared tunnel --url http://127.0.0.1:18000</div>
              <div className="pt-1 text-[#8e8e8e]"># Or permanent custom domain:</div>
              <div className="text-white">Start-Remote-Tunnel.cmd &lt;YOUR_CF_TOKEN&gt;</div>
            </div>
          </div>
        </div>

        {/* Repo Map & Snapshots */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="rounded-2xl bg-[#171717] border border-white/[0.07] p-5">
            <div className="flex items-center gap-2 text-sm font-semibold text-white mb-3">
              <FolderGit2 className="w-4 h-4 text-[#b4b4b4]" /> Repo Map ({files.length} files)
            </div>
            <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
              {files.map((f) => (
                <div key={f.rel} className="p-2.5 rounded-xl bg-[#212121] border border-white/[0.05]">
                  <div className="text-xs font-medium text-white flex justify-between">
                    <span>{f.rel}</span>
                    <span className="text-[#7a7a7a] font-normal">{f.size}</span>
                  </div>
                  {f.exports && <div className="text-[11px] text-[#8e8e8e] mt-1 font-mono break-all">{f.exports}</div>}
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-2xl bg-[#171717] border border-white/[0.07] p-5">
            <div className="flex items-center gap-2 text-sm font-semibold text-white mb-3">
              <RotateCcw className="w-4 h-4 text-[#b4b4b4]" /> Undo Checkpoints ({snaps.length})
            </div>
            <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
              {snaps.length === 0 ? (
                <div className="text-xs text-[#7a7a7a] py-6 text-center">Snapshots are created automatically before agent runs.</div>
              ) : (
                snaps.map((s) => (
                  <div key={s.id} className="p-2.5 rounded-xl bg-[#212121] border border-white/[0.05] flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-white truncate">{s.id}</div>
                      <div className="text-[11px] text-[#7a7a7a]">{s.files?.length || 0} files</div>
                    </div>
                    <button onClick={() => restore(s.id)} className="px-3 py-1 rounded-full bg-white/[0.08] hover:bg-white text-xs text-white hover:text-[#171717] font-medium transition cursor-pointer shrink-0">
                      Restore
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
