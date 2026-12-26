import React, { useState } from 'react';
import {
  SquarePen, MessageSquare, KanbanSquare, Cpu, Globe, FolderGit2,
  PanelLeftClose, PanelLeftOpen, Search, Trash2, Lock, Sparkles,
} from 'lucide-react';

export default function Sidebar({
  collapsed,
  onToggleCollapse,
  activeView,
  onSelectView,
  chats,
  activeChatId,
  onNewChat,
  onSelectChat,
  onDeleteChat,
  agents,
  runningCount,
  onOpenSecurity,
}) {
  const [search, setSearch] = useState('');

  const filteredChats = chats.filter((c) =>
    !search.trim() || (c.title || '').toLowerCase().includes(search.toLowerCase())
  );

  const navItems = [
    { id: 'chat', label: 'Chat', icon: MessageSquare },
    { id: 'kanban', label: 'Kanban Board', icon: KanbanSquare, badge: runningCount || null },
    { id: 'agents', label: 'Cluster & Agents', icon: Cpu },
    { id: 'browser', label: 'Browser & Vision', icon: Globe },
    { id: 'workspace', label: 'Workspace & Remote', icon: FolderGit2 },
  ];

  if (collapsed) {
    return (
      <aside className="w-14 shrink-0 bg-[#171717] border-r border-white/[0.06] flex flex-col items-center py-3 gap-2">
        <button
          onClick={onToggleCollapse}
          title="Expand sidebar"
          className="p-2 rounded-xl text-[#9b9b9b] hover:text-white hover:bg-white/[0.07] transition cursor-pointer"
        >
          <PanelLeftOpen className="w-5 h-5" />
        </button>
        <button
          onClick={() => { onNewChat(); onSelectView('chat'); }}
          title="New Chat"
          className="p-2 rounded-xl text-[#9b9b9b] hover:text-white hover:bg-white/[0.07] transition cursor-pointer"
        >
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
    <aside className="w-[260px] shrink-0 bg-[#171717] border-r border-white/[0.06] flex flex-col h-full select-none">
      {/* Header (Open WebUI style) */}
      <div className="px-3 pt-3 pb-2 flex items-center justify-between">
        <button
          onClick={() => { onNewChat(); onSelectView('chat'); }}
          className="flex items-center gap-2.5 px-2.5 py-2 rounded-xl hover:bg-white/[0.07] transition flex-1 text-left cursor-pointer"
        >
          <div className="w-7 h-7 rounded-full bg-white text-[#171717] flex items-center justify-center shrink-0">
            <Sparkles className="w-4 h-4" />
          </div>
          <span className="font-semibold text-[15px] text-white tracking-tight">Distragent</span>
        </button>
        <div className="flex items-center gap-0.5">
          <button
            onClick={() => { onNewChat(); onSelectView('chat'); }}
            title="New Chat"
            className="p-2 rounded-xl text-[#9b9b9b] hover:text-white hover:bg-white/[0.07] transition cursor-pointer"
          >
            <SquarePen className="w-4 h-4" />
          </button>
          <button
            onClick={onToggleCollapse}
            title="Collapse sidebar"
            className="p-2 rounded-xl text-[#9b9b9b] hover:text-white hover:bg-white/[0.07] transition cursor-pointer"
          >
            <PanelLeftClose className="w-4 h-4" />
          </button>
        </div>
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
                active
                  ? 'bg-[#2a2a2a] text-white'
                  : 'text-[#b4b4b4] hover:text-white hover:bg-white/[0.05]'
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

      {/* Search + Chat History */}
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
        <div className="px-2.5 py-1.5 text-[11px] font-medium text-[#7a7a7a]">Recent Chats</div>
        {filteredChats.length === 0 ? (
          <div className="px-2.5 py-2 text-xs text-[#676767]">No conversations yet</div>
        ) : (
          filteredChats.map((c) => {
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
            <span className="text-xs font-medium text-[#d4d4d4]">
              {onlineCount}/{agents.length || 3} GPUs Online
            </span>
          </div>
          <span className="text-[10px] font-medium text-[#8e8e8e]">:18000</span>
        </button>

        <button
          onClick={onOpenSecurity}
          className="w-full px-3 py-1.5 rounded-xl hover:bg-white/[0.05] flex items-center justify-between text-xs text-[#9b9b9b] hover:text-white transition cursor-pointer"
        >
          <span className="flex items-center gap-2">
            <Lock className="w-3.5 h-3.5" /> Remote HTTPS &amp; Auth
          </span>
        </button>
      </div>
    </aside>
  );
}
