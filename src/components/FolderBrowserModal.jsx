import React, { useState, useEffect } from 'react';
import {
  Folder, FolderPlus, ArrowUp, ChevronRight, X, Check, Loader2, HardDrive,
} from 'lucide-react';
import { api } from '../lib/api.js';

export default function FolderBrowserModal({ open, initialPath = '', onClose, onSelect }) {
  const [currentPath, setCurrentPath] = useState(initialPath || '');
  const [parentPath, setParentPath] = useState(null);
  const [quickRoots, setQuickRoots] = useState([]);
  const [folders, setFolders] = useState([]);
  const [showHidden, setShowHidden] = useState(false);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [creating, setCreating] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');

  async function browse(target = '') {
    setLoading(true);
    setErr('');
    try {
      const d = await api.listFs(target);
      setCurrentPath(d.currentPath || target);
      setParentPath(d.parentPath || null);
      setQuickRoots(d.quickRoots || []);
      setFolders(d.folders || []);
    } catch (e) {
      setErr(e.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (open) {
      setCreating(false);
      setNewFolderName('');
      browse(initialPath || '');
    }
  }, [open, initialPath]);

  if (!open) return null;

  const visibleFolders = folders.filter((f) => showHidden || !f.hidden);

  async function handleCreateFolder(e) {
    e.preventDefault();
    const trimmed = newFolderName.trim();
    if (!trimmed || !currentPath) return;
    setErr('');
    try {
      const r = await api.mkdirFs(currentPath, trimmed);
      setNewFolderName('');
      setCreating(false);
      // Enter the newly created folder immediately so user can select it in 1 tap
      await browse(r.path);
    } catch (e2) {
      setErr(e2.message);
    }
  }

  return (
    <div
      className="fixed inset-0 bg-black/75 backdrop-blur-xs z-[60] flex items-center justify-center p-3 sm:p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl rounded-3xl bg-[#212121] border border-white/[0.1] shadow-2xl overflow-hidden flex flex-col max-h-[88dvh]"
      >
        {/* Header */}
        <div className="px-4 sm:px-5 py-3.5 border-b border-white/[0.07] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <HardDrive className="w-4 h-4 text-sky-300 shrink-0" />
            <h3 className="text-sm font-semibold text-white truncate">Select or Create Project Folder</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-xl hover:bg-white/10 text-[#9b9b9b] hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Quick Roots + Current Path Bar */}
        <div className="px-4 sm:px-5 py-3 border-b border-white/[0.06] bg-[#1a1a1a] space-y-2.5 shrink-0">
          {quickRoots.length > 0 && (
            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
              {quickRoots.map((r) => (
                <button
                  key={r.path}
                  type="button"
                  onClick={() => browse(r.path)}
                  className={`px-2.5 py-1 rounded-full text-[11px] font-medium shrink-0 transition cursor-pointer ${
                    currentPath.toLowerCase() === r.path.toLowerCase()
                      ? 'bg-white text-[#171717]'
                      : 'bg-[#262626] hover:bg-[#323232] text-[#c4c4c4]'
                  }`}
                >
                  {r.label}
                </button>
              ))}
            </div>
          )}

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!parentPath || loading}
              onClick={() => parentPath && browse(parentPath)}
              title="Go up one folder"
              className="p-2 rounded-xl bg-[#262626] hover:bg-[#333] text-[#d4d4d4] disabled:opacity-35 cursor-pointer shrink-0"
            >
              <ArrowUp className="w-4 h-4" />
            </button>
            <div className="flex-1 min-w-0 rounded-xl bg-[#141414] border border-white/[0.07] px-3 py-2 text-xs font-mono text-[#e5e5e5] truncate" title={currentPath}>
              {currentPath || 'Loading…'}
            </div>
            <button
              type="button"
              onClick={() => setCreating((v) => !v)}
              title="Create new folder here"
              className={`px-3 py-2 rounded-xl text-xs font-medium flex items-center gap-1.5 shrink-0 transition cursor-pointer ${
                creating
                  ? 'bg-sky-500/20 text-sky-200 border border-sky-500/35'
                  : 'bg-[#262626] hover:bg-[#333] text-white'
              }`}
            >
              <FolderPlus className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">New Folder</span>
            </button>
          </div>

          {creating && (
            <form onSubmit={handleCreateFolder} className="flex items-center gap-2 pt-0.5">
              <input
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                placeholder="New folder name (e.g. my-space-game)"
                autoFocus
                className="flex-1 min-w-0 rounded-xl bg-[#2a2a2a] border border-white/[0.1] px-3 py-1.5 text-xs text-white placeholder-[#7a7a7a] focus:outline-none focus:border-sky-400/50"
              />
              <button
                type="submit"
                className="px-3.5 py-1.5 rounded-xl bg-white text-[#171717] hover:bg-neutral-200 text-xs font-semibold shrink-0 cursor-pointer"
              >
                Create
              </button>
            </form>
          )}

          {err && (
            <div className="rounded-xl bg-red-500/10 border border-red-500/25 px-3 py-2 text-xs text-red-300">
              {err}
            </div>
          )}
        </div>

        {/* Folder List */}
        <div className="flex-1 overflow-y-auto p-2.5 sm:p-3 space-y-0.5 min-h-[220px]">
          {loading ? (
            <div className="py-12 flex items-center justify-center gap-2 text-xs text-[#8e8e8e]">
              <Loader2 className="w-4 h-4 animate-spin" /> Loading folders…
            </div>
          ) : visibleFolders.length === 0 ? (
            <div className="py-10 text-center text-xs text-[#7a7a7a]">
              No subfolders here — click <span className="text-[#c4c4c4]">Select This Folder</span> below or create a new folder above.
            </div>
          ) : (
            visibleFolders.map((f) => (
              <button
                key={f.path}
                type="button"
                onClick={() => browse(f.path)}
                className="w-full px-3 py-2.5 rounded-xl hover:bg-white/[0.06] flex items-center justify-between gap-2 text-left transition cursor-pointer group"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <Folder className={`w-4 h-4 shrink-0 ${f.hasGit || f.hasPkg ? 'text-sky-300' : 'text-[#9b9b9b]'}`} />
                  <span className={`text-sm truncate ${f.hidden ? 'text-[#8a8a8a]' : 'text-[#ececec] group-hover:text-white'}`}>
                    {f.name}
                  </span>
                  {f.hasGit && (
                    <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 text-[10px] font-medium shrink-0">
                      git
                    </span>
                  )}
                  {f.hasPkg && (
                    <span className="px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 text-[10px] font-medium shrink-0">
                      node
                    </span>
                  )}
                </div>
                <ChevronRight className="w-4 h-4 text-[#6e6e6e] group-hover:text-[#b4b4b4] shrink-0" />
              </button>
            ))
          )}
        </div>

        {/* Footer */}
        <div className="px-4 sm:px-5 py-3.5 border-t border-white/[0.07] bg-[#1a1a1a] flex items-center justify-between gap-3 flex-wrap shrink-0">
          <label className="flex items-center gap-1.5 text-xs text-[#9b9b9b] cursor-pointer select-none">
            <input type="checkbox" checked={showHidden} onChange={(e) => setShowHidden(e.target.checked)} />
            Show hidden folders
          </label>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-full bg-[#2a2a2a] hover:bg-[#353535] text-xs text-[#ececec] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!currentPath}
              onClick={() => onSelect(currentPath)}
              className="px-4 py-2 rounded-full bg-white text-[#171717] hover:bg-neutral-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
            >
              <Check className="w-3.5 h-3.5" /> Select This Folder
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
