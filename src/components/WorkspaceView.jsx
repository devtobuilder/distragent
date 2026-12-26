import React, { useState, useEffect } from 'react';
import {
  FolderGit2, RotateCcw, ShieldCheck, Globe, LogOut, RefreshCw,
  BookOpen, Wrench, Plus, X, CheckCircle2, Sparkles,
} from 'lucide-react';
import { api } from '../lib/api.js';

export default function WorkspaceView({ cwd, onChangeCwd, authInfo, onRefreshAuth, onLogout }) {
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

          <div className="space-y-2.5">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <Globe className="w-4 h-4 text-sky-400" /> Mobile &amp; Cloudflare HTTPS Access
            </div>
            <p className="text-xs text-[#8e8e8e] leading-relaxed">
              Run <code className="px-1.5 py-0.5 rounded bg-white/[0.08] text-white">Start-Remote-Tunnel.cmd</code> to open Distragent on your phone over encrypted HTTPS — add it to your Home Screen for a full-screen mobile app experience.
            </p>
            <div className="rounded-xl bg-[#212121] border border-white/[0.06] p-3 font-mono text-[11px] text-[#c4c4c4] space-y-1 overflow-x-auto">
              <div># Instant public HTTPS URL (free):</div>
              <div className="text-white">cloudflared tunnel --url http://127.0.0.1:18000</div>
              <div className="pt-1 text-[#8e8e8e]"># Or permanent custom domain:</div>
              <div className="text-white">Start-Remote-Tunnel.cmd &lt;YOUR_CF_TOKEN&gt;</div>
            </div>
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
