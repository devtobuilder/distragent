import React, { useState, useEffect, useCallback } from 'react';
import { Menu, Sparkles, SlidersHorizontal } from 'lucide-react';
import { api } from './lib/api.js';
import LoginScreen from './components/LoginScreen.jsx';
import Sidebar from './components/Sidebar.jsx';
import ChatView from './components/ChatView.jsx';
import KanbanView from './components/KanbanView.jsx';
import AgentsView from './components/AgentsView.jsx';
import VisionBrowserView from './components/VisionBrowserView.jsx';
import WorkspaceView from './components/WorkspaceView.jsx';
import PersonalizationModal from './components/PersonalizationModal.jsx';

function makeEmptyChat(projectId = null) {
  return { id: 'chat_' + Date.now().toString(36), projectId, title: 'New Chat', messages: [], updatedAt: new Date().toISOString() };
}

export default function App() {
  const [authInfo, setAuthInfo] = useState(null);
  const [collapsed, setCollapsed] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [activeView, setActiveView] = useState('chat');
  const [projects, setProjects] = useState([]);
  const [activeProjectId, setActiveProjectId] = useState(null);
  const [cwd, setCwd] = useState('C:\\Users\\pickl\\racing-game');
  const [agents, setAgents] = useState([]);
  const [cards, setCards] = useState([]);
  const [selectedCardId, setSelectedCardId] = useState(null);
  const [chats, setChats] = useState([]);
  const [activeChatId, setActiveChatId] = useState(null);
  const [voiceStatus, setVoiceStatus] = useState({ sttReady: false, ttsReady: false, voices: [] });
  const [personalization, setPersonalization] = useState({ enabled: true, preset: 'balanced', voiceId: 'af_heart', speechSpeed: 1.0 });
  const [personaOpen, setPersonaOpen] = useState(false);

  const activeProject = projects.find((p) => p.id === activeProjectId) || projects[0] || null;

  const loadAuth = useCallback(async () => {
    try {
      const a = await api.authStatus();
      setAuthInfo(a);
      if (a.defaultWorkspace) setCwd(a.defaultWorkspace);
    } catch {
      setAuthInfo({ authenticated: true, initialized: false, remote: false });
    }
  }, []);

  const loadProjects = useCallback(async () => {
    try {
      const d = await api.getProjects();
      const list = d.projects || [];
      setProjects(list);
      if (list.length > 0) {
        const savedId = localStorage.getItem('distragent_active_project');
        const chosen = list.find((p) => p.id === savedId) || list[0];
        setActiveProjectId(chosen.id);
        setCwd(chosen.path);
      }
    } catch {}
  }, []);

  const refreshAgents = useCallback(async () => {
    try {
      const d = await api.getAgents();
      setAgents(d.agents || []);
    } catch {}
  }, []);

  const refreshCards = useCallback(async () => {
    try {
      const d = await api.getCards();
      setCards(d.cards || []);
    } catch {}
  }, []);

  const loadChats = useCallback(async () => {
    try {
      const d = await api.getChats();
      const list = (d.chats || []).map((c) => ({
        ...c,
        messages: (c.messages || []).map((m) =>
          m.inProgress || m.isThinking || m.finalizing
            ? { ...m, inProgress: false, isThinking: false, finalizing: false }
            : m
        ),
      }));
      if (list.length === 0) {
        const fresh = makeEmptyChat();
        setChats([fresh]);
        setActiveChatId(fresh.id);
      } else {
        setChats(list);
        setActiveChatId((cur) => cur || list[0].id);
      }
    } catch {
      const fresh = makeEmptyChat();
      setChats([fresh]);
      setActiveChatId(fresh.id);
    }
  }, []);

  useEffect(() => { loadAuth(); }, [loadAuth]);

  useEffect(() => {
    if (!authInfo?.authenticated) return;
    loadProjects();
    refreshAgents();
    refreshCards();
    loadChats();
    api.getVoiceStatus().then(setVoiceStatus).catch(() => {});
    api.getPersonalization().then((d) => { if (d.personalization) setPersonalization(d.personalization); }).catch(() => {});
    const timer = setInterval(refreshAgents, 2500);

    const ev = new EventSource('/api/events');
    ev.addEventListener('card', (e) => {
      const card = JSON.parse(e.data);
      setCards((prev) => {
        const idx = prev.findIndex((c) => c.id === card.id);
        if (idx >= 0) { const copy = [...prev]; copy[idx] = card; return copy; }
        return [card, ...prev];
      });
    });
    ev.addEventListener('card_deleted', (e) => {
      const { id } = JSON.parse(e.data);
      setCards((prev) => prev.filter((c) => c.id !== id));
    });
    ev.addEventListener('log', (e) => {
      const { cardId, entry, screenshots } = JSON.parse(e.data);
      setCards((prev) => prev.map((c) => {
        if (c.id !== cardId) return c;
        return { ...c, logs: [...(c.logs || []), entry], screenshots: screenshots || c.screenshots };
      }));
    });
    return () => { clearInterval(timer); ev.close(); };
  }, [authInfo?.authenticated, loadProjects, refreshAgents, refreshCards, loadChats]);

  if (!authInfo) {
    return <div className="h-screen bg-[#212121] flex items-center justify-center text-sm text-[#8e8e8e]">Connecting to Distragent…</div>;
  }

  if (!authInfo.authenticated) {
    return <LoginScreen initialized={authInfo.initialized} remote={authInfo.remote} onSuccess={loadAuth} />;
  }

  const activeChat = chats.find((c) => c.id === activeChatId) || makeEmptyChat(activeProject?.id || null);
  const runningCount = cards.filter((c) => c.status === 'running').length;

  function handleSelectProject(proj) {
    if (!proj) return;
    setActiveProjectId(proj.id);
    setCwd(proj.path);
    localStorage.setItem('distragent_active_project', proj.id);
    // Focus an existing chat in this project, or start a fresh one
    const match = chats.find((c) => c.projectId === proj.id);
    if (match) {
      setActiveChatId(match.id);
    } else {
      const fresh = makeEmptyChat(proj.id);
      setChats((prev) => [fresh, ...prev]);
      setActiveChatId(fresh.id);
    }
  }

  function handleProjectsChanged(nextList, focusProj) {
    setProjects(nextList);
    if (focusProj) handleSelectProject(focusProj);
  }

  function handleNewChat() {
    const fresh = makeEmptyChat(activeProject?.id || null);
    setChats((prev) => [fresh, ...prev]);
    setActiveChatId(fresh.id);
  }

  function handleUpdateChat(updated, persist = true) {
    setChats((prev) => {
      const exists = prev.some((c) => c.id === updated.id);
      return exists ? prev.map((c) => (c.id === updated.id ? updated : c)) : [updated, ...prev];
    });
    if (persist) {
      const slim = {
        ...updated,
        updatedAt: new Date().toISOString(),
        messages: updated.messages.map((m) => {
          const { inProgress, isThinking, finalizing, liveStatus, ...rest } = m;
          return rest.image?.startsWith('data:') ? { ...rest, image: null } : rest;
        }),
      };
      api.saveChat(slim).catch(() => {});
    }
  }

  function handleDeleteChat(id) {
    api.deleteChat(id).catch(() => {});
    setChats((prev) => {
      const rest = prev.filter((c) => c.id !== id);
      if (rest.length === 0) {
        const fresh = makeEmptyChat(activeProject?.id || null);
        setActiveChatId(fresh.id);
        return [fresh];
      }
      if (activeChatId === id) setActiveChatId(rest[0].id);
      return rest;
    });
  }

  async function handleCreateKanbanAndRun(payload) {
    const { card } = await api.createCard({ ...payload, cwd, runNow: true });
    await refreshCards();
    setActiveView('kanban');
    if (card) setSelectedCardId(card.id);
  }

  async function handleInspectScreenshot(imagePath) {
    setActiveView('browser');
    try {
      const r = await api.visionInspect({ imagePath, cwd });
      const fresh = makeEmptyChat(activeProject?.id || null);
      fresh.title = 'Vision QA: ' + imagePath.split(/[\\/]/).pop();
      fresh.messages = [
        { id: 'u1', role: 'user', content: `Inspect screenshot: ${imagePath}`, image: `/api/image?path=${encodeURIComponent(imagePath)}` },
        { id: 'a1', role: 'assistant', node: 'laptop', vision: true, content: r.text },
      ];
      handleUpdateChat(fresh, true);
      setActiveChatId(fresh.id);
      setActiveView('chat');
    } catch {}
  }

  async function handleSavePersonalization(next) {
    setPersonalization(next);
    try {
      const r = await api.savePersonalization(next);
      if (r.personalization) setPersonalization(r.personalization);
    } catch {}
  }

  async function handleLogout() {
    await api.authLogout();
    setAuthInfo({ ...authInfo, authenticated: false });
  }

  const onlineCount = agents.filter((a) => a.status !== 'offline').length;
  const viewTitles = {
    kanban: 'Kanban Board',
    agents: 'Cluster & Agents',
    browser: 'Browser & Vision',
    workspace: 'Skills, Tools & Remote',
  };

  return (
    <div className="h-[100dvh] w-full flex bg-[#212121] text-[#ececec] overflow-hidden">
      <Sidebar
        collapsed={collapsed}
        onToggleCollapse={() => setCollapsed(!collapsed)}
        mobileOpen={mobileNavOpen}
        onCloseMobile={() => setMobileNavOpen(false)}
        activeView={activeView}
        onSelectView={(v) => { setActiveView(v); setMobileNavOpen(false); }}
        projects={projects}
        activeProject={activeProject}
        onSelectProject={(p) => { handleSelectProject(p); setMobileNavOpen(false); }}
        onProjectsChanged={handleProjectsChanged}
        chats={chats}
        activeChatId={activeChatId}
        onNewChat={() => { handleNewChat(); setMobileNavOpen(false); }}
        onSelectChat={(id) => { setActiveChatId(id); setMobileNavOpen(false); }}
        onDeleteChat={handleDeleteChat}
        agents={agents}
        runningCount={runningCount}
        onOpenSecurity={() => { setActiveView('workspace'); setMobileNavOpen(false); }}
        onOpenPersonalization={() => { setPersonaOpen(true); setMobileNavOpen(false); }}
      />

      <main className="flex-1 min-w-0 h-full overflow-hidden flex flex-col">
        {activeView !== 'chat' && (
          <div className="md:hidden h-13 px-3 border-b border-white/[0.07] bg-[#171717] flex items-center justify-between shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                onClick={() => setMobileNavOpen(true)}
                aria-label="Open menu"
                className="p-2 rounded-xl text-[#b4b4b4] hover:text-white hover:bg-white/[0.08] cursor-pointer"
              >
                <Menu className="w-5 h-5" />
              </button>
              <span className="text-sm font-semibold text-white truncate">{viewTitles[activeView] || 'Distragent'}</span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <span className="px-2 py-0.5 rounded-full bg-[#242424] border border-white/[0.06] text-[11px] text-[#c4c4c4] flex items-center gap-1.5">
                <span className={`w-2 h-2 rounded-full ${onlineCount > 0 ? 'bg-emerald-400' : 'bg-red-400'}`} />
                {onlineCount}/{agents.length || 3}
              </span>
              <button
                onClick={() => setPersonaOpen(true)}
                aria-label="Personalization & Voice"
                className="p-2 rounded-xl text-[#b4b4b4] hover:text-white hover:bg-white/[0.08] cursor-pointer"
              >
                <SlidersHorizontal className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        <div className="flex-1 min-h-0 overflow-hidden">
          {activeView === 'chat' && (
            <ChatView
              chat={activeChat}
              activeProject={activeProject}
              personalization={personalization}
              voiceStatus={voiceStatus}
              onSavePersonalization={handleSavePersonalization}
              onOpenPersonalization={() => setPersonaOpen(true)}
              onOpenMobileMenu={() => setMobileNavOpen(true)}
              onUpdateChat={handleUpdateChat}
              agents={agents}
              cards={cards}
              onRefreshCards={refreshCards}
              onCreateKanbanAndRun={handleCreateKanbanAndRun}
              onOpenKanbanCard={(id) => { setSelectedCardId(id); setActiveView('kanban'); }}
            />
          )}
          {activeView === 'kanban' && (
            <KanbanView
              cards={cards}
              cwd={cwd}
              onChangeCwd={setCwd}
              onRefreshCards={refreshCards}
              selectedCardId={selectedCardId}
              onSelectCard={setSelectedCardId}
              onInspectScreenshot={handleInspectScreenshot}
            />
          )}
          {activeView === 'agents' && (
            <AgentsView
              agents={agents}
              cards={cards}
              onSelectCard={(id) => { setSelectedCardId(id); setActiveView('kanban'); }}
            />
          )}
          {activeView === 'browser' && (
            <VisionBrowserView cwd={cwd} onLaunchBrowse={handleCreateKanbanAndRun} />
          )}
          {activeView === 'workspace' && (
            <WorkspaceView
              cwd={cwd}
              onChangeCwd={setCwd}
              authInfo={authInfo}
              onRefreshAuth={loadAuth}
              onLogout={handleLogout}
            />
          )}
        </div>
      </main>

      <PersonalizationModal
        open={personaOpen}
        onClose={() => setPersonaOpen(false)}
        settings={personalization}
        voices={voiceStatus?.voices || []}
        voiceStatus={voiceStatus}
        onSave={handleSavePersonalization}
      />
    </div>
  );
}
