import React, { useState, useEffect } from 'react';
import { Globe, Eye, Play, RefreshCw, Sparkles } from 'lucide-react';
import { api } from '../lib/api.js';

export default function VisionBrowserView({ cwd, onLaunchBrowse }) {
  const [url, setUrl] = useState('http://127.0.0.1:8080');
  const [goal, setGoal] = useState('Inspect the page, interact with the main controls, capture a screenshot, and check for console errors or visual issues.');
  const [headed, setHeaded] = useState(true);
  const [shots, setShots] = useState([]);
  const [inspecting, setInspecting] = useState(null);
  const [visionResult, setVisionResult] = useState(null);

  async function loadShots() {
    try {
      const d = await api.getScreenshots();
      setShots(d.screenshots || []);
    } catch {}
  }

  useEffect(() => { loadShots(); }, []);

  async function runVision(shot) {
    setInspecting(shot.path);
    setVisionResult(null);
    try {
      const r = await api.visionInspect({ imagePath: shot.path, cwd });
      setVisionResult({ shot, ...r });
    } catch (e) {
      setVisionResult({ shot, text: 'Error: ' + e.message, sec: '0' });
    } finally {
      setInspecting(null);
    }
  }

  return (
    <div className="h-full overflow-y-auto bg-[#212121] p-4 md:p-6">
      <div className="max-w-5xl mx-auto space-y-5 md:space-y-6">
        <div>
          <h2 className="text-base md:text-lg font-semibold text-white tracking-tight">Browser Automation &amp; Local Vision QA</h2>
          <p className="text-xs text-[#8e8e8e] mt-0.5">
            Run Playwright accessibility-tree browser tasks and inspect screenshots locally on Laptop&apos;s Vision GPU
          </p>
        </div>

        {/* Browser Launcher */}
        <div className="rounded-2xl bg-[#171717] border border-white/[0.07] p-4 md:p-5 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Globe className="w-4 h-4 text-[#b4b4b4]" /> Launch Local Browser Agent
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://example.com or http://127.0.0.1:8080"
              className="rounded-xl bg-[#262626] border border-white/[0.08] px-3.5 py-2 text-sm text-white focus:outline-none focus:border-white/25"
            />
            <input
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              placeholder="What should the browser agent do?"
              className="md:col-span-2 rounded-xl bg-[#262626] border border-white/[0.08] px-3.5 py-2 text-sm text-white focus:outline-none focus:border-white/25"
            />
          </div>
          <div className="flex items-center justify-between gap-2 flex-wrap pt-1">
            <label className="flex items-center gap-2 text-xs text-[#b4b4b4] cursor-pointer">
              <input type="checkbox" checked={headed} onChange={(e) => setHeaded(e.target.checked)} />
              Show visible Chromium window (--headed)
            </label>
            <button
              onClick={() => onLaunchBrowse({ title: `Browse ${url}`, prompt: `Open ${url}. ${goal}`, mode: 'browse', headed })}
              className="px-4 py-2 rounded-full bg-white text-[#171717] hover:bg-neutral-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Play className="w-3.5 h-3.5 fill-current" /> Launch Browser Task
            </button>
          </div>
        </div>

        {/* Vision Result Banner */}
        {visionResult && (
          <div className="rounded-2xl bg-[#171717] border border-fuchsia-500/30 p-5 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <Sparkles className="w-4 h-4 text-fuchsia-300" /> Laptop Vision QA Report ({visionResult.sec}s)
              </div>
              <span className="text-xs text-[#8e8e8e]">{visionResult.shot.name}</span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-start">
              <img
                src={`/api/image?path=${encodeURIComponent(visionResult.shot.path)}`}
                alt="inspected"
                className="rounded-xl border border-white/[0.08] w-full"
              />
              <div className="md:col-span-2 text-sm text-[#e5e5e5] whitespace-pre-wrap leading-relaxed bg-[#212121] p-4 rounded-xl border border-white/[0.06]">
                {visionResult.text}
              </div>
            </div>
          </div>
        )}

        {/* Screenshot Gallery */}
        <div>
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-semibold text-white">Captured Screenshots ({shots.length})</h3>
            <button onClick={loadShots} className="px-3 py-1 rounded-lg bg-[#171717] hover:bg-[#2a2a2a] text-xs text-[#b4b4b4] flex items-center gap-1.5 cursor-pointer">
              <RefreshCw className="w-3.5 h-3.5" /> Refresh
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {shots.map((s) => (
              <div key={s.path} className="rounded-2xl bg-[#171717] border border-white/[0.07] overflow-hidden flex flex-col">
                <img
                  src={`/api/image?path=${encodeURIComponent(s.path)}&t=${s.mtime}`}
                  alt={s.name}
                  className="w-full h-40 object-cover bg-black"
                />
                <div className="p-3 flex items-center justify-between gap-2">
                  <span className="text-xs text-[#d4d4d4] truncate" title={s.path}>{s.name}</span>
                  <button
                    onClick={() => runVision(s)}
                    disabled={inspecting === s.path}
                    className="px-2.5 py-1 rounded-full bg-white/[0.08] hover:bg-white text-[#ececec] hover:text-[#171717] text-[11px] font-semibold flex items-center gap-1 transition shrink-0 cursor-pointer disabled:opacity-50"
                  >
                    <Eye className="w-3 h-3" /> {inspecting === s.path ? 'Analyzing…' : 'Vision QA'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
