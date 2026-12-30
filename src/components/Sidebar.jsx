import React, { useState } from 'react';
import {
  SquarePen, MessageSquare, KanbanSquare, Cpu, Globe, FolderGit2,
  PanelLeftClose, PanelLeftOpen, Search, Trash2, Lock, Sparkles,
  FolderOpen, ChevronDown, Plus, Check, X, FolderPlus, SlidersHorizontal,
} from 'lucide-react';
import { api } from '../lib/api.js';
import FolderBrowserModal from './FolderBrowserModal.jsx';

export default function Sidebar({
  collapsed,
  onToggleCollapse,
  mobileOpen = false,
  onCloseMobile,
  activeView,
  onSelectView,
  projects,
  activeProject,
  onSelectProject,
  onProjectsChanged,
  chats,
  activeChatId,
  onNewChat,
  onSelectChat,
  onDeleteChat,
  agents,
  clusterStatus,
  tunnelStatus,
  onSwitchCluster,
  runningCount,
  onOpenSecurity,
  onOpenPersonalization,
}) {
  const [search, setSearch] = useState('');
  const [projOpen, setProjOpen] = useState(false);
  const [addingProj, setAddingProj] = useState(false);
  const [folderBrowserOpen, setFolderBrowserOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newPath, setNewPath] = useState('');
  const [createDir, setCreateDir] = useState(false);
  const [projErr, setProjErr] = useState('');

  // Scope chats to active project (plus legacy unscoped chats)
  const scopedChats = chats.filter((c) => {
    const matchProj = !activeProject || !c.projectId || c.projectId === activeProject.id;
    const matchSearch = !search.trim() || (c.title || '').toLowerCase().includes(search.toLowerCase());
    return matchProj && matchSearch;
  });

  const navItems = [
    { id: 'chat', label: 'Chat', icon: MessageSquare },
    { id: 'kanban', label: 'Kanban Board', icon: KanbanSquare, badge: runningCount || null },
    { id: 'agents', label: 'Cluster & Agents', icon: Cpu },
    { id: 'browser', label: 'Browser & Vision', icon: Globe },
    { id: 'workspace', label: 'Skills, Tools & Remote', icon: FolderGit2 },
  ];

  function handleBrowseFolder() {
    setProjErr('');
    setFolderBrowserOpen(true);
  }

  function handleFolderPicked(pickedPath) {
    setFolderBrowserOpen(false);
    if (!pickedPath) return;
    setNewPath(pickedPath);
    if (!newName.trim()) {
      const base = pickedPath.replace(/[\\/]+$/, '').split(/[\\/]/).pop();
      if (base) setNewName(base);
    }
  }

  async function handleAddProject(e) {
    e.preventDefault();
    setProjErr('');
    try {
      const r = await api.createProject({ name: newName.trim(), path: newPath.trim(), createIfMissing: createDir });
      onProjectsChanged(r.projects, r.project);
      setAddingProj(false);
      setProjOpen(false);
      setNewName('');
      setNewPath('');
      setCreateDir(false);
    } catch (err) {
      setProjErr(err.message);
    }
  }

  async function handleRemoveProject(e, id) {
    e.stopPropagation();
    const r = await api.deleteProject(id);
    onProjectsChanged(r.projects, r.projects[0] || null);
  }

  if (collapsed && !mobileOpen) {
    return (
      <aside className="hidden md:flex w-14 shrink-0 bg-[#171717] border-r border-white/[0.06] flex-col items-center py-3 gap-2">
        <button onClick={onToggleCollapse} title="Expand sidebar" className="p-2 rounded-xl text-[#9b9b9b] hover:text-white hover:bg-white/[0.07] transition cursor-pointer">
          <PanelLeftOpen className="w-5 h-5" />
        </button>
        <button onClick={() => { onNewChat(); onSelectView('chat'); }} title="New Chat" className="p-2 rounded-xl text-[#9b9b9b] hover:text-white hover:bg-white/[0.07] transition cursor-pointer">
          <SquarePen className="w-5 h-5" />
        </button>
        <div className="w-6 h-px bg-white/[0.08] my-1" />
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = activeView === item.id;
          return (
            <button
              key={item.id}
              onClick={() => onSelectView(item.id)}
              title={item.label}
              className={`relative p-2 rounded-xl transition cursor-pointer ${
                active ? 'bg-white/[0.1] text-white' : 'text-[#9b9b9b] hover:text-white hover:bg-white/[0.06]'
              }`}
            >
              <Icon className="w-5 h-5" />
              {item.badge ? (
                <span className="absolute -top-0.5 -right-0.5 w-4 h-4 rounded-full bg-amber-400 text-[#171717] text-[10px] font-bold flex items-center justify-center">
                  {item.badge}
                </span>
              ) : null}
            </button>
          );
        })}
      </aside>
    );
  }

  const onlineCount = agents.filter((a) => a.status !== 'offline').length;

  return (
    <>
      {mobileOpen && (
        <div
          onClick={onCloseMobile}
          className="fixed inset-0 bg-black/65 backdrop-blur-xs z-40 md:hidden"
        />
      )}
      <aside
        className={`${
          mobileOpen ? 'fixed inset-y-0 left-0 z-50 flex w-[280px] max-w-[85vw] shadow-2xl' : 'hidden md:flex w-[264px]'
        } shrink-0 bg-[#171717] border-r border-white/[0.06] flex-col h-full select-none relative`}
      >
      {/* Header */}
      <div className="px-3 pt-3 pb-2 flex items-center justify-between">
        <button
          onClick={() => { onNewChat(); onSelectView('chat'); }}
          className="flex items-center gap-2.5 px-2 py-1.5 rounded-xl hover:bg-white/[0.07] transition flex-1 text-left cursor-pointer"
        >
          <div className="w-7 h-7 rounded-full bg-white text-[#171717] flex items-center justify-center shrink-0">
            <Sparkles className="w-4 h-4" />
          </div>
          <span className="font-semibold text-[15px] text-white tracking-tight">Distragent</span>
        </button>
        <div className="flex items-center gap-0.5">
          <button onClick={() => { onNewChat(); onSelectView('chat'); }} title="New Chat" className="p-2 rounded-xl text-[#9b9b9b] hover:text-white hover:bg-white/[0.07] transition cursor-pointer">
            <SquarePen className="w-4 h-4" />
          </button>
          <button onClick={onToggleCollapse} title="Collapse sidebar" className="hidden md:inline-flex p-2 rounded-xl text-[#9b9b9b] hover:text-white hover:bg-white/[0.07] transition cursor-pointer">
            <PanelLeftClose className="w-4 h-4" />
          </button>
          {mobileOpen && (
            <button onClick={onCloseMobile} title="Close menu" className="md:hidden p-2 rounded-xl text-[#9b9b9b] hover:text-white hover:bg-white/[0.07] transition cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Antigravity-Style Active Project Selector */}
      <div className="px-2.5 pb-2 relative">
        <button
          onClick={() => setProjOpen(!projOpen)}
          className="w-full px-3 py-2 rounded-xl bg-[#212121] hover:bg-[#2a2a2a] border border-white/[0.07] flex items-center justify-between gap-2 transition cursor-pointer"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <FolderOpen className="w-4 h-4 text-sky-300 shrink-0" />
            <div className="min-w-0 text-left">
              <div className="text-[12.5px] font-semibold text-white truncate">
                {activeProject ? activeProject.name : 'No Project'}
              </div>
              <div className="text-[10.5px] text-[#7a7a7a] truncate">
                {activeProject ? activeProject.path : 'Click to focus a folder'}
              </div>
            </div>
          </div>
          <ChevronDown className={`w-3.5 h-3.5 text-[#8e8e8e] shrink-0 transition ${projOpen ? 'rotate-180' : ''}`} />
        </button>

        {projOpen && (
          <div className="absolute left-2.5 right-2.5 mt-1.5 rounded-2xl bg-[#262626] border border-white/[0.1] shadow-2xl p-1.5 z-50">
            <div className="px-2.5 py-1 text-[10.5px] font-semibold uppercase tracking-wider text-[#7a7a7a]">
              Projects
            </div>
            <div className="max-h-52 overflow-y-auto space-y-0.5">
              {projects.map((p) => {
                const isActive = activeProject?.id === p.id;
                return (
                  <div
                    key={p.id}
                    onClick={() => { onSelectProject(p); setProjOpen(false); }}
                    className={`group flex items-center justify-between gap-1.5 px-2.5 py-2 rounded-xl cursor-pointer transition ${
                      isActive ? 'bg-white/[0.1] text-white' : 'hover:bg-white/[0.05] text-[#d4d4d4]'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-medium flex items-center gap-1.5 truncate">
                        {isActive && <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />}
                        <span className="truncate">{p.name}</span>
                      </div>
                      <div className="text-[10.5px] text-[#8e8e8e] truncate">{p.path}</div>
                    </div>
                    {projects.length > 1 && (
                      <button
                        onClick={(e) => handleRemoveProject(e, p.id)}
                        className="opacity-0 group-hover:opacity-100 p-1 rounded-lg hover:bg-white/10 text-[#8e8e8e] hover:text-red-300 cursor-pointer"
                        title="Remove project"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
            <div className="border-t border-white/[0.07] mt-1.5 pt-1.5">
              <button
                onClick={() => { setAddingProj(true); setProjOpen(false); }}
                className="w-full px-2.5 py-2 rounded-xl hover:bg-white/[0.07] text-xs font-medium text-white flex items-center gap-2 transition cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> Add Project Folder…
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Primary Workspace Navigation */}
      <nav className="px-2.5 py-1 space-y-0.5">
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = activeView === item.id;
          return (
            <button
              key={item.id}
              onClick={() => onSelectView(item.id)}
              className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-[13.5px] font-medium transition cursor-pointer ${
                active ? 'bg-[#2a2a2a] text-white' : 'text-[#b4b4b4] hover:text-white hover:bg-white/[0.05]'
              }`}
            >
              <span className="flex items-center gap-2.5">
                <Icon className="w-4 h-4 opacity-85" />
                {item.label}
              </span>
              {item.badge ? (
                <span className="px-1.5 py-0.5 rounded-full bg-amber-400/20 text-amber-300 text-[11px] font-semibold">
                  {item.badge}
                </span>
              ) : null}
            </button>
          );
        })}
      </nav>

      {/* Search + Project-Scoped Chat History */}
      <div className="px-3 pt-3 pb-2">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-[#7a7a7a] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search chats"
            className="w-full rounded-xl bg-[#212121] border border-white/[0.06] pl-8 pr-3 py-1.5 text-xs text-[#ececec] placeholder-[#7a7a7a] focus:outline-none focus:border-white/20"
          />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-2.5 pb-2 space-y-0.5">
        <div className="px-2.5 py-1.5 text-[11px] font-medium text-[#7a7a7a] flex items-center justify-between">
          <span>{activeProject ? `${activeProject.name} Chats` : 'Recent Chats'}</span>
          <span>{scopedChats.length}</span>
        </div>
        {scopedChats.length === 0 ? (
          <div className="px-2.5 py-2 text-xs text-[#676767]">No chats in this project yet</div>
        ) : (
          scopedChats.map((c) => {
            const active = activeView === 'chat' && activeChatId === c.id;
            return (
              <div
                key={c.id}
                onClick={() => { onSelectChat(c.id); onSelectView('chat'); }}
                className={`group flex items-center justify-between gap-1 px-2.5 py-2 rounded-xl text-[13px] cursor-pointer transition ${
                  active ? 'bg-[#2a2a2a] text-white' : 'text-[#b4b4b4] hover:bg-white/[0.05] hover:text-white'
                }`}
              >
                <span className="truncate">{c.title || 'New Chat'}</span>
                <button
                  onClick={(e) => { e.stopPropagation(); onDeleteChat(c.id); }}
                  className="opacity-0 group-hover:opacity-100 p-1 rounded-lg hover:bg-white/10 text-[#8e8e8e] hover:text-red-300 transition cursor-pointer"
                  title="Delete chat"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })
        )}
      </div>

      {/* Bottom 3-GPU Status Pulse + Auth */}
      <div className="p-2.5 border-t border-white/[0.06] space-y-1.5">
        <button
          onClick={() => onSelectView('agents')}
          className="w-full px-3 py-2 rounded-xl bg-[#212121] hover:bg-[#2a2a2a] border border-white/[0.06] flex items-center justify-between transition cursor-pointer"
        >
          <div className="flex items-center gap-2">
            <div className="flex items-center -space-x-0.5">
              {agents.map((a) => (
                <span
                  key={a.id}
                  title={`${a.name}: ${a.status}`}
                  className={`w-2.5 h-2.5 rounded-full ring-2 ring-[#212121] ${
                    a.status === 'idle' ? 'bg-emerald-400' : a.status === 'busy' ? 'bg-amber-400 animate-pulse' : 'bg-red-400'
                  }`}
                />
              ))}
            </div>
            <span className="text-xs font-medium text-[#d4d4d4] truncate">
              {clusterStatus?.switching
                ? clusterStatus.phase === 'loading_model' ? 'Loading model…' : `Switching (${clusterStatus.progress || 0}%)…`
                : agents.some((a) => a.id === 'pool' && a.status !== 'offline')
                ? '27B Pool + Vision'
                : `${onlineCount}/${agents.length || 3} GPUs Online`}
            </span>
          </div>
          <span className="text-[10px] font-medium text-[#8e8e8e]">
            {clusterStatus?.speed?.genTokPerSec ? `${clusterStatus.speed.genTokPerSec} t/s` : ':18000'}
          </span>
        </button>

        {onSwitchCluster && (
          <div className="flex gap-1.5">
            <button
              onClick={() => onSwitchCluster('pool2')}
              disabled={clusterStatus?.switching || clusterStatus?.activeMode === 'pool2'}
              title="Switch to the 2-GPU pool and keep Laptop Vision available"
              className={`flex-1 px-2 py-1 rounded-lg text-[10.5px] font-medium border transition cursor-pointer disabled:opacity-50 ${
                clusterStatus?.activeMode === 'pool2'
                  ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                  : 'bg-[#212121] border-white/[0.07] text-[#b4b4b4] hover:text-white hover:bg-[#2a2a2a]'
              }`}
            >
              {clusterStatus?.switching && clusterStatus?.targetMode === 'pool2' ? 'Loading 27B…' : '27B Pool'}
            </button>
            <button
              onClick={() => onSwitchCluster('daily')}
              disabled={clusterStatus?.switching || clusterStatus?.activeMode === 'daily'}
              title="Switch to 3 separate daily GPU models"
              className={`flex-1 px-2 py-1 rounded-lg text-[10.5px] font-medium border transition cursor-pointer disabled:opacity-50 ${
                clusterStatus?.activeMode === 'daily'
                  ? 'bg-sky-500/15 border-sky-500/35 text-sky-300'
                  : 'bg-[#212121] border-white/[0.07] text-[#b4b4b4] hover:text-white hover:bg-[#2a2a2a]'
              }`}
            >
              {clusterStatus?.switching && clusterStatus?.targetMode === 'daily' ? 'Loading…' : '3-GPU Daily'}
            </button>
          </div>
        )}

        <button
          onClick={onOpenPersonalization}
          className="w-full px-3 py-1.5 rounded-xl hover:bg-white/[0.05] flex items-center justify-between text-xs text-[#b4b4b4] hover:text-white transition cursor-pointer"
        >
          <span className="flex items-center gap-2">
            <SlidersHorizontal className="w-3.5 h-3.5" /> Personalization &amp; Voice
          </span>
        </button>

        <button
          onClick={onOpenSecurity}
          className="w-full px-3 py-1.5 rounded-xl hover:bg-white/[0.05] flex items-center justify-between text-xs text-[#9b9b9b] hover:text-white transition cursor-pointer"
        >
          <span className="flex items-center gap-2">
            <Lock className="w-3.5 h-3.5" /> Remote HTTPS &amp; Auth
          </span>
          {tunnelStatus?.running && (
            <span className="px-1.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 text-[9.5px] font-semibold flex items-center gap-1">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" /> LIVE
            </span>
          )}
        </button>
      </div>

      {/* Add Project Modal */}
      {addingProj && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-xs z-50 flex items-center justify-center p-4" onClick={() => setAddingProj(false)}>
          <form onSubmit={handleAddProject} className="w-full max-w-md rounded-3xl bg-[#212121] border border-white/[0.1] p-6 shadow-2xl space-y-4" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <FolderPlus className="w-4 h-4 text-sky-300" />
                <h3 className="text-base font-semibold text-white">Add Project Folder</h3>
              </div>
              <button type="button" onClick={() => setAddingProj(false)} className="p-1 rounded-lg hover:bg-white/10 text-[#9b9b9b] cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs text-[#9b9b9b] mb-1">Folder Path</label>
                <div className="flex gap-2">
                  <input
                    value={newPath}
                    onChange={(e) => setNewPath(e.target.value)}
                    placeholder="C:\Users\pickl\my-project"
                    required
                    className="flex-1 rounded-xl bg-[#2f2f2f] border border-white/[0.08] px-3 py-2 text-sm text-white placeholder-[#7a7a7a] focus:outline-none focus:border-white/25"
                  />
                  <button
                    type="button"
                    onClick={handleBrowseFolder}
                    className="px-3 py-2 rounded-xl bg-[#2f2f2f] hover:bg-[#3a3a3a] border border-white/[0.08] text-xs font-medium text-white shrink-0 cursor-pointer"
                  >
                    Browse…
                  </button>
                </div>
              </div>
              <div>
                <label className="block text-xs text-[#9b9b9b] mb-1">Project Name</label>
                <input
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Optional (defaults to folder name)"
                  className="w-full rounded-xl bg-[#2f2f2f] border border-white/[0.08] px-3 py-2 text-sm text-white placeholder-[#7a7a7a] focus:outline-none focus:border-white/25"
                />
              </div>
              <label className="flex items-center gap-2 text-xs text-[#b4b4b4] cursor-pointer">
                <input type="checkbox" checked={createDir} onChange={(e) => setCreateDir(e.target.checked)} />
                Create folder if it doesn&apos;t exist yet
              </label>
              {projErr && <div className="rounded-xl bg-red-500/10 border border-red-500/25 px-3 py-2 text-xs text-red-300">{projErr}</div>}
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setAddingProj(false)} className="px-4 py-2 rounded-full bg-[#2f2f2f] hover:bg-[#3a3a3a] text-xs text-[#ececec] cursor-pointer">
                Cancel
              </button>
              <button type="submit" className="px-4 py-2 rounded-full bg-white text-[#171717] hover:bg-neutral-200 text-xs font-semibold cursor-pointer">
                Add &amp; Focus Project
              </button>
            </div>
          </form>
        </div>
      )}
      <FolderBrowserModal
        open={folderBrowserOpen}
        initialPath={newPath || activeProject?.path || ''}
        onClose={() => setFolderBrowserOpen(false)}
        onSelect={handleFolderPicked}
      />
      </aside>
    </>
  );
}
