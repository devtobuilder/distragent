import React, { useState, useEffect } from 'react';
import QRCode from 'qrcode';
import {
  FolderGit2, RotateCcw, ShieldCheck, Globe, LogOut, RefreshCw,
  BookOpen, Wrench, Plus, X, CheckCircle2, Sparkles,
  Play, Square, Copy, Check, ExternalLink, Loader2, AlertCircle,
} from 'lucide-react';
import { api } from '../lib/api.js';

function liveTunnelUrl(status) {
  const raw = status?.running && (status.url || status.customHostname);
  if (!raw) return '';
  try {
    const url = new URL(raw.includes('://') ? raw : `https://${raw}`);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
  } catch {
    return '';
  }
}

function TunnelQr({ url }) {
  const modules = React.useMemo(() => QRCode.create(url, { errorCorrectionLevel: 'M' }).modules, [url]);
  const size = modules.size + 8;
  const darkModules = [];
  for (let row = 0; row < modules.size; row++) {
    for (let col = 0; col < modules.size; col++) {
      if (modules.get(row, col)) darkModules.push(`M${col + 4} ${row + 4}h1v1h-1z`);
    }
  }
  return (
    <svg role="img" aria-label="Scan to open Distragent" viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges" className="h-36 w-36 shrink-0 rounded-lg">
      <rect width={size} height={size} fill="white" />
      <path d={darkModules.join('')} fill="black" />
    </svg>
  );
}

export default function WorkspaceView({
  cwd,
  onChangeCwd,
  authInfo,
  tunnelStatus,
  onTunnelStatusChange,
  onRefreshAuth,
  onLogout,
}) {
  const [files, setFiles] = useState([]);
  const [snaps, setSnaps] = useState([]);
  const [skills, setSkills] = useState([]);
  const [tools, setTools] = useState([]);
  const [previewSkill, setPreviewSkill] = useState(null);
  const [creatingSkill, setCreatingSkill] = useState(false);
  const [skName, setSkName] = useState('');
  const [skDesc, setSkDesc] = useState('');
  const [skTags, setSkTags] = useState('');
  const [skBody, setSkBody] = useState('');
  const [username, setUsername] = useState(authInfo?.username || 'admin');
  const [password, setPassword] = useState('');
  const [msg, setMsg] = useState('');
  const [tunnelMode, setTunnelMode] = useState(tunnelStatus?.mode || 'quick');
  const [cfToken, setCfToken] = useState('');
  const [cfHost, setCfHost] = useState(tunnelStatus?.customHostname || '');
  const [tunnelBusy, setTunnelBusy] = useState(false);
  const [tunnelErr, setTunnelErr] = useState('');
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [showTunnelLogs, setShowTunnelLogs] = useState(false);
  const tunnelUrl = liveTunnelUrl(tunnelStatus);

  useEffect(() => {
    if (tunnelStatus?.customHostname && !cfHost) setCfHost(tunnelStatus.customHostname);
  }, [tunnelStatus?.customHostname]);

  async function handleStartTunnel() {
    setTunnelErr('');
    setTunnelBusy(true);
    try {
      const r = await api.startTunnel({
        mode: tunnelMode,
        token: tunnelMode === 'named' ? cfToken.trim() : '',
        customHostname: tunnelMode === 'named' ? cfHost.trim() : '',
        saveToken: true,
      });
      if (r?.tunnel) onTunnelStatusChange?.(r.tunnel);
      if (cfToken) setCfToken('');
    } catch (err) {
      setTunnelErr(err.message || 'Could not start Cloudflare Tunnel');
    } finally {
      setTunnelBusy(false);
    }
  }

  async function handleStopTunnel() {
    setTunnelErr('');
    setTunnelBusy(true);
    try {
      const r = await api.stopTunnel();
      if (r?.tunnel) onTunnelStatusChange?.(r.tunnel);
    } catch (err) {
      setTunnelErr(err.message || 'Could not stop Cloudflare Tunnel');
    } finally {
      setTunnelBusy(false);
    }
  }

  async function handleCopyTunnelUrl() {
    if (!tunnelUrl) return;
    try {
      await navigator.clipboard.writeText(tunnelUrl);
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 1800);
    } catch {
      setTunnelErr('Could not copy the tunnel link. You can select the address and copy it manually.');
    }
  }

  async function loadAll() {
    try {
      const [rm, sn, sk] = await Promise.all([
        api.getRepoMap(cwd).catch(() => ({ files: [] })),
        api.getSnapshots(cwd).catch(() => ({ snapshots: [] })),
        api.getSkills().catch(() => ({ skills: [], tools: [] })),
      ]);
      setFiles(rm.files || []);
      setSnaps(sn.snapshots || []);
      setSkills(sk.skills || []);
      setTools(sk.tools || []);
    } catch {}
  }

  useEffect(() => { loadAll(); }, [cwd]);

  async function handleToggleSkill(sk) {
    try {
      const r = await api.toggleSkill(sk.id, !sk.enabled);
      setSkills(r.skills || []);
    } catch (e) {
      setMsg('Error: ' + e.message);
    }
  }

  async function handleCreateSkill(e) {
    e.preventDefault();
    try {
      const r = await api.saveSkill({ name: skName, description: skDesc, tags: skTags, content: skBody });
      setSkills(r.skills || []);
      setCreatingSkill(false);
      setSkName(''); setSkDesc(''); setSkTags(''); setSkBody('');
      setMsg('Custom skill saved and immediately available to all 3 GPUs!');
    } catch (err) {
      setMsg('Error: ' + err.message);
    }
  }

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
    <div className="h-full overflow-y-auto bg-[#212121] p-4 md:p-6">
      <div className="max-w-5xl mx-auto space-y-5 md:space-y-6">
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div>
            <h2 className="text-base md:text-lg font-semibold text-white tracking-tight">Skills, Tools, Workspace &amp; Remote Access</h2>
            <p className="text-xs text-[#8e8e8e] mt-0.5">
              Manage local LLM skills (`SKILL.md`), built-in 3D/audio/texture tools, snapshots, and Cloudflare HTTPS login
            </p>
          </div>
          <div className="flex items-center gap-2 w-full sm:w-auto">
            <input
              value={cwd}
              onChange={(e) => onChangeCwd(e.target.value)}
              className="flex-1 sm:w-64 min-w-0 rounded-xl bg-[#171717] border border-white/[0.08] px-3 py-1.5 text-xs text-white"
            />
            <button onClick={loadAll} className="p-2 rounded-xl bg-[#171717] hover:bg-[#2a2a2a] text-[#b4b4b4] cursor-pointer shrink-0">
              <RefreshCw className="w-4 h-4" />
            </button>
          </div>
        </div>

        {msg && (
          <div className="rounded-xl bg-[#171717] border border-white/[0.1] px-4 py-2.5 text-xs text-emerald-300">
            {msg}
          </div>
        )}

        {/* Built-in Agent Skills Library */}
        <div className="rounded-2xl bg-[#171717] border border-white/[0.07] p-4 md:p-5 space-y-4">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <BookOpen className="w-4 h-4 text-sky-300" />
              <div>
                <h3 className="text-sm font-semibold text-white">Agent Skills ({skills.filter((s) => s.enabled).length}/{skills.length} active)</h3>
                <p className="text-[11px] text-[#8e8e8e]">Progressive-disclosure playbooks loaded on demand via `load_skill` by Main, Dell &amp; Laptop</p>
              </div>
            </div>
            <button
              onClick={() => setCreatingSkill(true)}
              className="px-3 py-1.5 rounded-full bg-white text-[#171717] hover:bg-neutral-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> New Skill
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {skills.map((sk) => (
              <div
                key={sk.id}
                onClick={() => setPreviewSkill(sk)}
                className={`p-3 rounded-xl border transition cursor-pointer flex flex-col justify-between gap-2 ${
                  sk.enabled
                    ? 'bg-[#212121] border-white/[0.08] hover:border-white/20'
                    : 'bg-[#1a1a1a] border-white/[0.04] opacity-60'
                }`}
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-white truncate">{sk.name}</span>
                    <input
                      type="checkbox"
                      checked={sk.enabled}
                      onClick={(e) => e.stopPropagation()}
                      onChange={() => handleToggleSkill(sk)}
                      className="accent-white cursor-pointer shrink-0"
                    />
                  </div>
                  <div className="text-[11px] text-[#8e8e8e] mt-1 line-clamp-2">{sk.description}</div>
                </div>
                <div className="flex items-center gap-1 flex-wrap">
                  {(sk.tags || []).slice(0, 4).map((t) => (
                    <span key={t} className="px-1.5 py-0.5 rounded bg-white/[0.05] text-[10px] text-[#a8a8a8]">{t}</span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Local Power-Tools & Creative Engines */}
        <div className="rounded-2xl bg-[#171717] border border-white/[0.07] p-4 md:p-5 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Wrench className="w-4 h-4 text-emerald-400" />
            Installed Local Tools &amp; Game-Dev Engines
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {[
              { id: 'glb', name: '3D Modeler (glTF/GLB)', category: '3D Assets', installed: true, desc: 'generate_3d_glb — binary .glb vehicles, props & custom PBR parts' },
              { id: 'sfx', name: 'SFX & Voice Studio', category: 'Audio', installed: true, desc: 'generate_sfx_wav + generate_voice_asset (Laptop CUDA Kokoro-82M)' },
              { id: 'tex', name: 'Texture Generator', category: '2D Art', installed: true, desc: 'generate_texture_png — tileable road, grass, neon grid, carbon, sky' },
              ...tools,
            ].map((t) => (
              <div key={t.id} className="p-3 rounded-xl bg-[#212121] border border-white/[0.06] flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-white flex items-center gap-1.5">
                    <CheckCircle2 className={`w-3.5 h-3.5 shrink-0 ${t.installed ? 'text-emerald-400' : 'text-zinc-500'}`} />
                    <span className="truncate">{t.name}</span>
                  </div>
                  <div className="text-[11px] text-[#8e8e8e] mt-1">{t.desc}</div>
                </div>
                <span className="px-1.5 py-0.5 rounded bg-white/[0.06] text-[10px] text-[#a8a8a8] shrink-0">{t.category}</span>
              </div>
            ))}
          </div>
        </div>

        {/* Remote HTTPS Access + Auth */}
        <div className="rounded-2xl bg-[#171717] border border-white/[0.07] p-4 md:p-5 grid grid-cols-1 md:grid-cols-2 gap-6">
          <form onSubmit={saveAuth} className="space-y-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
              Remote Login Security ({authInfo?.initialized ? 'Password Set' : 'Not Configured'})
            </div>
            <p className="text-xs text-[#8e8e8e] leading-relaxed">
              Whenever Distragent is accessed remotely (Cloudflare Tunnel / phone / external IP), login is strictly required. Set your username &amp; password below before starting the tunnel.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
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
            <div className="flex items-center gap-2 flex-wrap">
              <button type="submit" className="px-4 py-1.5 rounded-full bg-white text-[#171717] hover:bg-neutral-200 text-xs font-semibold cursor-pointer">
                Save Password
              </button>
              <button type="button" onClick={onLogout} className="px-3.5 py-1.5 rounded-full bg-[#262626] hover:bg-[#333] text-xs text-[#d4d4d4] flex items-center gap-1.5 cursor-pointer">
                <LogOut className="w-3.5 h-3.5" /> Lock Session
              </button>
            </div>
          </form>

          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <Globe className="w-4 h-4 text-sky-400" /> Cloudflare HTTPS Tunnel
              </div>
              <span className={`px-2 py-0.5 rounded-full text-[10.5px] font-semibold flex items-center gap-1.5 ${
                tunnelStatus?.running
                  ? 'bg-emerald-500/15 text-emerald-300'
                  : tunnelStatus?.status === 'starting' || tunnelStatus?.status === 'stopping'
                  ? 'bg-amber-500/15 text-amber-300'
                  : 'bg-white/[0.06] text-[#8e8e8e]'
              }`}>
                <span className={`w-1.5 h-1.5 rounded-full ${
                  tunnelStatus?.running
                    ? 'bg-emerald-400 animate-pulse'
                    : tunnelStatus?.status === 'starting' || tunnelStatus?.status === 'stopping'
                    ? 'bg-amber-400 animate-pulse'
                    : 'bg-zinc-500'
                }`} />
                {tunnelStatus?.running
                  ? 'LIVE · HTTPS'
                  : tunnelStatus?.status === 'starting'
                  ? 'STARTING…'
                  : tunnelStatus?.status === 'stopping'
                  ? 'STOPPING…'
                  : 'STOPPED'}
              </span>
            </div>

            <p className="text-xs text-[#8e8e8e] leading-relaxed">
              Start or stop a Cloudflare Tunnel right here to log into Distragent securely from your phone or any browser over HTTPS.
            </p>

            {/* Mode Toggle: Instant Quick Tunnel vs Named Cloudflare Domain */}
            <div className="flex gap-1.5">
              <button
                type="button"
                disabled={tunnelStatus?.running || tunnelBusy}
                onClick={() => setTunnelMode('quick')}
                className={`flex-1 px-2.5 py-1.5 rounded-xl text-[11px] font-medium border transition cursor-pointer disabled:opacity-50 ${
                  tunnelMode === 'quick'
                    ? 'bg-sky-500/15 border-sky-400/40 text-sky-200'
                    : 'bg-[#212121] border-white/[0.07] text-[#9b9b9b] hover:text-white'
                }`}
              >
                Instant Free HTTPS
              </button>
              <button
                type="button"
                disabled={tunnelStatus?.running || tunnelBusy}
                onClick={() => setTunnelMode('named')}
                className={`flex-1 px-2.5 py-1.5 rounded-xl text-[11px] font-medium border transition cursor-pointer disabled:opacity-50 ${
                  tunnelMode === 'named'
                    ? 'bg-sky-500/15 border-sky-400/40 text-sky-200'
                    : 'bg-[#212121] border-white/[0.07] text-[#9b9b9b] hover:text-white'
                }`}
              >
                Custom Domain (Token)
              </button>
            </div>

            {tunnelMode === 'named' && !tunnelStatus?.running && (
              <div className="space-y-2">
                <input
                  type="password"
                  value={cfToken}
                  onChange={(e) => setCfToken(e.target.value)}
                  placeholder={tunnelStatus?.hasSavedToken ? 'Saved Cloudflare token on file (leave blank to reuse)' : 'Cloudflare Tunnel Token (eyJ…)'}
                  className="w-full rounded-xl bg-[#262626] border border-white/[0.08] px-3 py-1.5 text-xs text-white"
                />
                <input
                  value={cfHost}
                  onChange={(e) => setCfHost(e.target.value)}
                  placeholder="Optional custom URL (e.g. https://distragent.yourdomain.com)"
                  className="w-full rounded-xl bg-[#262626] border border-white/[0.08] px-3 py-1.5 text-xs text-white"
                />
              </div>
            )}

            {/* Live Hosted URL Display */}
            {tunnelUrl && (
              <div className="flex flex-wrap items-center gap-4 rounded-xl border border-emerald-500/30 bg-emerald-950/30 p-3">
                <TunnelQr url={tunnelUrl} />
                <div className="min-w-0 flex-1 space-y-2">
                <div className="text-[10.5px] font-semibold uppercase tracking-wide text-emerald-300">
                  Scan with your phone
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <a
                    href={tunnelUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="break-all font-mono text-xs text-white underline hover:text-emerald-200"
                  >
                    {tunnelUrl}
                  </a>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={handleCopyTunnelUrl}
                      className="px-2 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-[11px] text-white flex items-center gap-1 cursor-pointer"
                    >
                      {copiedUrl ? <Check className="w-3 h-3 text-emerald-300" /> : <Copy className="w-3 h-3" />}
                      {copiedUrl ? 'Copied' : 'Copy'}
                    </button>
                    <a
                      href={tunnelUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white"
                      title="Open in new tab"
                    >
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                </div>
                </div>
              </div>
            )}

            {!authInfo?.initialized && !tunnelStatus?.running && (
              <div className="rounded-xl bg-amber-950/35 border border-amber-500/30 px-3 py-2 text-[11px] text-amber-200 flex items-center gap-2">
                <AlertCircle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                <span>Set a Remote Login password on the left before starting the Cloudflare Tunnel.</span>
              </div>
            )}

            {(tunnelErr || tunnelStatus?.error) && (
              <div className="rounded-xl bg-red-950/35 border border-red-500/30 px-3 py-2 text-[11px] text-red-200">
                {tunnelErr || tunnelStatus?.error}
              </div>
            )}

            {/* Start / Stop Actions */}
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                {tunnelStatus?.running || tunnelStatus?.status === 'starting' ? (
                  <button
                    type="button"
                    disabled={tunnelBusy}
                    onClick={handleStopTunnel}
                    className="px-4 py-1.5 rounded-full bg-red-500/20 hover:bg-red-500/30 border border-red-500/40 text-red-200 text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
                  >
                    {tunnelBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Square className="w-3 h-3 fill-current" />}
                    Stop Tunnel
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={tunnelBusy || !authInfo?.initialized || tunnelStatus?.cloudflaredInstalled === false}
                    onClick={handleStartTunnel}
                    className="px-4 py-1.5 rounded-full bg-sky-500 hover:bg-sky-400 text-[#0b1220] text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                  >
                    {tunnelBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3 h-3 fill-current" />}
                    {tunnelBusy ? 'Starting Tunnel…' : 'Start Cloudflare Tunnel'}
                  </button>
                )}
              </div>
              {(tunnelStatus?.logs?.length || 0) > 0 && (
                <button
                  type="button"
                  onClick={() => setShowTunnelLogs((v) => !v)}
                  className="text-[11px] text-sky-300 hover:text-sky-200 underline cursor-pointer"
                >
                  {showTunnelLogs ? 'Hide logs' : 'Tunnel logs'}
                </button>
              )}
            </div>

            {showTunnelLogs && (tunnelStatus?.logs?.length || 0) > 0 && (
              <div className="rounded-xl bg-black/40 border border-white/[0.06] p-2.5 font-mono text-[10.5px] max-h-32 overflow-y-auto space-y-0.5">
                {tunnelStatus.logs.map((entry, idx) => (
                  <div key={idx} className={entry.level === 'error' ? 'text-red-300' : entry.level === 'warn' ? 'text-amber-300' : 'text-[#c4c4c4]'}>
                    <span className="text-[#666] mr-2">{entry.ts}</span>
                    <span>{entry.text}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Repo Map & Snapshots */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="rounded-2xl bg-[#171717] border border-white/[0.07] p-4 md:p-5">
            <div className="flex items-center gap-2 text-sm font-semibold text-white mb-3">
              <FolderGit2 className="w-4 h-4 text-[#b4b4b4]" /> Repo Map ({files.length} files)
            </div>
            <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
              {files.map((f) => (
                <div key={f.rel} className="p-2.5 rounded-xl bg-[#212121] border border-white/[0.05]">
                  <div className="text-xs font-medium text-white flex justify-between gap-2">
                    <span className="truncate">{f.rel}</span>
                    <span className="text-[#7a7a7a] font-normal shrink-0">{f.size}</span>
                  </div>
                  {f.exports && <div className="text-[11px] text-[#8e8e8e] mt-1 font-mono break-all">{f.exports}</div>}
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-2xl bg-[#171717] border border-white/[0.07] p-4 md:p-5">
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

      {/* Skill Preview Modal */}
      {previewSkill && (
        <div className="fixed inset-0 bg-black/75 backdrop-blur-xs z-50 flex items-center justify-center p-4" onClick={() => setPreviewSkill(null)}>
          <div className="w-full max-w-xl rounded-3xl bg-[#212121] border border-white/[0.1] shadow-2xl overflow-hidden flex flex-col max-h-[85vh]" onClick={(e) => e.stopPropagation()}>
            <div className="px-5 py-4 border-b border-white/[0.07] flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Sparkles className="w-4 h-4 text-sky-300 shrink-0" />
                <h3 className="text-sm font-semibold text-white truncate">{previewSkill.name}</h3>
              </div>
              <button onClick={() => setPreviewSkill(null)} className="p-1.5 rounded-xl hover:bg-white/10 text-[#9b9b9b] cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 overflow-y-auto text-xs text-[#d4d4d4] whitespace-pre-wrap font-mono leading-relaxed">
              {previewSkill.content}
            </div>
          </div>
        </div>
      )}

      {/* Create Custom Skill Modal */}
      {creatingSkill && (
        <div className="fixed inset-0 bg-black/75 backdrop-blur-xs z-50 flex items-center justify-center p-4" onClick={() => setCreatingSkill(false)}>
          <form onSubmit={handleCreateSkill} className="w-full max-w-lg rounded-3xl bg-[#212121] border border-white/[0.1] p-5 shadow-2xl space-y-3" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-white">Create Custom Agent Skill</h3>
              <button type="button" onClick={() => setCreatingSkill(false)} className="p-1 rounded-lg hover:bg-white/10 text-[#9b9b9b] cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <input value={skName} onChange={(e) => setSkName(e.target.value)} required placeholder="Skill name (e.g. Godot GDScript)" className="w-full rounded-xl bg-[#2f2f2f] border border-white/[0.08] px-3 py-2 text-xs text-white" />
            <input value={skDesc} onChange={(e) => setSkDesc(e.target.value)} required placeholder="1-line description (when should LLMs load this?)" className="w-full rounded-xl bg-[#2f2f2f] border border-white/[0.08] px-3 py-2 text-xs text-white" />
            <input value={skTags} onChange={(e) => setSkTags(e.target.value)} placeholder="Tags (comma-separated, e.g. godot, 3d, shaders)" className="w-full rounded-xl bg-[#2f2f2f] border border-white/[0.08] px-3 py-2 text-xs text-white" />
            <textarea value={skBody} onChange={(e) => setSkBody(e.target.value)} required rows={6} placeholder="Markdown playbook rules & conventions..." className="w-full rounded-xl bg-[#2f2f2f] border border-white/[0.08] px-3 py-2 text-xs text-white font-mono resize-none" />
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setCreatingSkill(false)} className="px-4 py-1.5 rounded-full bg-[#2f2f2f] text-xs text-[#ececec] cursor-pointer">Cancel</button>
              <button type="submit" className="px-4 py-1.5 rounded-full bg-white text-[#171717] text-xs font-semibold cursor-pointer">Save Skill</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
