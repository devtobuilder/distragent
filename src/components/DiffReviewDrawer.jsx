// src/components/DiffReviewDrawer.jsx — Modular Workspace Git Diff Review & Per-File Revert Drawer
import React, { useState, useEffect, useCallback } from 'react';
import { X, RefreshCw, RotateCcw, GitCompare, FileCode2, AlertCircle } from 'lucide-react';
import { api } from '../lib/api.js';

export default function DiffReviewDrawer({ open, onClose, cwd }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [data, setData] = useState(null);
  const [selectedFile, setSelectedFile] = useState('');
  const [reverting, setReverting] = useState('');

  const loadDiff = useCallback(async (file = selectedFile) => {
    if (!cwd) return;
    setLoading(true);
    setError('');
    try {
      const q = new URLSearchParams({ cwd });
      if (file) q.set('file', file);
      const res = await api.get(`/api/git/diff?${q.toString()}`);
      setData(res);
    } catch (err) {
      setError(err.message || 'Could not load workspace diff.');
    } finally {
      setLoading(false);
    }
  }, [cwd, selectedFile]);

  useEffect(() => {
    if (open) loadDiff(selectedFile);
  }, [open, cwd, selectedFile, loadDiff]);

  if (!open) return null;

  const handleRevert = async (relPath) => {
    if (!relPath || reverting) return;
    setReverting(relPath);
    setError('');
    try {
      await api.post('/api/git/revert', { cwd, file: relPath });
      if (selectedFile === relPath) setSelectedFile('');
      await loadDiff('');
    } catch (err) {
      setError(err.message || `Failed to revert ${relPath}`);
    } finally {
      setReverting('');
    }
  };

  const diffLines = String(data?.diff || '').split('\n');

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-[2px]" onClick={onClose}>
      <div
        className="w-full max-w-3xl h-full bg-[#1a1a1a] border-l border-white/[0.08] shadow-2xl flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="h-14 px-4 border-b border-white/[0.08] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <GitCompare className="w-4 h-4 text-emerald-400 shrink-0" />
            <span className="font-semibold text-sm text-[#ececec]">Workspace Changes</span>
            {data?.files?.length > 0 && (
              <span className="text-[11px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 font-medium">
                {data.files.length} file{data.files.length === 1 ? '' : 's'}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <button
              onClick={() => loadDiff(selectedFile)}
              disabled={loading}
              className="p-1.5 rounded-lg text-[#b4b4b4] hover:text-white hover:bg-white/[0.08] transition cursor-pointer"
              title="Refresh diff"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              onClick={onClose}
              className="p-1.5 rounded-lg text-[#b4b4b4] hover:text-white hover:bg-white/[0.08] transition cursor-pointer"
              title="Close diff viewer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {error && (
          <div className="px-4 py-2 bg-red-500/10 border-b border-red-500/20 text-xs text-red-300 flex items-center gap-2">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <div className="flex-1 min-h-0 flex flex-col md:flex-row">
          {/* Changed files sidebar */}
          <div className="w-full md:w-60 border-b md:border-b-0 md:border-r border-white/[0.07] overflow-y-auto p-2 shrink-0 max-h-48 md:max-h-none">
            <button
              onClick={() => setSelectedFile('')}
              className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs mb-1 transition cursor-pointer ${
                !selectedFile ? 'bg-white/[0.1] text-white font-medium' : 'text-[#b4b4b4] hover:bg-white/[0.05]'
              }`}
            >
              All changes ({data?.files?.length || 0})
            </button>
            {(data?.files || []).map((f) => (
              <div
                key={f.path}
                className={`group flex items-center justify-between gap-1 px-2 py-1.5 rounded-lg text-xs transition ${
                  selectedFile === f.path ? 'bg-white/[0.1] text-white' : 'text-[#cfcfcf] hover:bg-white/[0.05]'
                }`}
              >
                <button
                  onClick={() => setSelectedFile(f.path)}
                  className="flex items-center gap-1.5 min-w-0 flex-1 text-left cursor-pointer"
                  title={f.path}
                >
                  <span className={`font-mono text-[10px] px-1 rounded shrink-0 ${
                    f.status === '??' ? 'bg-emerald-500/20 text-emerald-300'
                      : f.status === 'D' ? 'bg-red-500/20 text-red-300'
                        : 'bg-amber-500/20 text-amber-300'
                  }`}>
                    {f.status}
                  </span>
                  <span className="truncate font-mono text-[11px]">{f.path}</span>
                </button>
                {f.status !== '??' && (
                  <button
                    onClick={() => handleRevert(f.path)}
                    disabled={reverting === f.path}
                    title={`Revert ${f.path}`}
                    className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-red-500/20 text-red-300 transition cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                  </button>
                )}
              </div>
            ))}
            {data && !data.isGitRepo && (
              <div className="p-2 text-xs text-[#888]">This workspace is not initialized as a git repository.</div>
            )}
          </div>

          {/* Unified diff panel */}
          <div className="flex-1 min-w-0 overflow-auto p-3 font-mono text-[12px] leading-relaxed bg-[#141414]">
            {loading && !data ? (
              <div className="text-[#888] text-xs p-4">Loading workspace diff…</div>
            ) : !data?.diff ? (
              <div className="text-[#888] text-xs p-4 flex items-center gap-2">
                <FileCode2 className="w-4 h-4" />
                <span>{data?.files?.length ? 'Select a file to inspect its changes.' : 'Working tree is clean — no uncommitted changes.'}</span>
              </div>
            ) : (
              <pre className="m-0 whitespace-pre-wrap break-all">
                {diffLines.map((line, idx) => {
                  let cls = 'text-[#d4d4d4]';
                  if (line.startsWith('+++') || line.startsWith('---')) cls = 'text-sky-300 font-semibold';
                  else if (line.startsWith('@@')) cls = 'text-fuchsia-300 bg-fuchsia-500/10 block px-1 rounded';
                  else if (line.startsWith('+')) cls = 'text-emerald-300 bg-emerald-500/10 block px-1';
                  else if (line.startsWith('-')) cls = 'text-red-300 bg-red-500/10 block px-1';
                  return <span key={idx} className={cls}>{line}{'\n'}</span>;
                })}
              </pre>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
