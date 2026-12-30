import { clusterProgressLabel } from './lib/clusterProgress';
import React, { useState, useEffect, useCallback } from 'react';
import { Menu, Sparkles, SlidersHorizontal, ShieldAlert, Loader2, AlertCircle, X, Cpu } from 'lucide-react';
import { api } from './lib/api.js';
import { resolveChatProject } from './lib/chatProject.js';
import { hydrateSwarm, recordSwarmWorker } from './lib/swarmWorkers.js';
import LoginScreen from './components/LoginScreen.jsx';
import Sidebar from './components/Sidebar.jsx';
import ChatView from './components/ChatView.jsx';
import KanbanView from './components/KanbanView.jsx';
import AgentsView from './components/AgentsView.jsx';
import VisionBrowserView from './components/VisionBrowserView.jsx';
import WorkspaceView from './components/WorkspaceView.jsx';
import PersonalizationModal from './components/PersonalizationModal.jsx';

function makeEmptyChat(projectId = null) {
  return { id: 'chat_' + crypto.randomUUID(), projectId, title: 'New Chat', messages: [], updatedAt: new Date().toISOString() };
}

function normalizeManagerStatus(data) {
  if (!data || typeof data !== 'object') return null;
  if (data.status && typeof data.status === 'object' && data.status.providers) return data.status;
  if (data.cloudManager && typeof data.cloudManager === 'object') return data.cloudManager;
  if (data.manager && typeof data.manager === 'object' && data.manager.providers) return data.manager;
  return data;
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
  const [plans, setPlans] = useState([]);
  const [selectedCardId, setSelectedCardId] = useState(null);
  const [chats, setChats] = useState([]);
  const [chatClientId] = useState(() => crypto.randomUUID());
  const [activeChatId, setActiveChatId] = useState(null);
  const [voiceStatus, setVoiceStatus] = useState({ sttReady: false, ttsReady: false, voices: [] });
  const [personalization, setPersonalization] = useState({ enabled: true, preset: 'balanced', voiceId: 'af_heart', speechSpeed: 1.0 });
  const [cloudManager, setCloudManager] = useState(null);
  const [clusterStatus, setClusterStatus] = useState(null);
  const [tunnelStatus, setTunnelStatus] = useState(null);
  const [clusterBannerDismissed, setClusterBannerDismissed] = useState(false);
  const [personaOpen, setPersonaOpen] = useState(false);

  const selectedChat = chats.find(c => c.id === activeChatId);
  const activeProject = resolveChatProject(projects, selectedChat, activeProjectId);
  useEffect(() => {
    if (!activeProject || activeProject.id === activeProjectId) return;
    setActiveProjectId(activeProject.id);
    setCwd(activeProject.path);
    localStorage.setItem('distragent_active_project', activeProject.id);
  }, [activeProject, activeProjectId]);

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
      setCards(current => (d.cards || []).map(card => hydrateSwarm(card, current.find(existing => existing.id === card.id))));
    } catch {}
  }, []);

  const refreshPlans = useCallback(async () => {
    try {
      const d = await api.getPlans();
      setPlans(d.plans || []);
    } catch {}
  }, []);

  const refreshCloudManager = useCallback(async (refresh = false) => {
    try {
      const d = await api.getManagerStatus(refresh);
      const norm = normalizeManagerStatus(d);
      if (norm) setCloudManager(norm);
      return norm;
    } catch {
      return null;
    }
  }, []);

  const refreshClusterStatus = useCallback(async (refresh = false) => {
    try {
      const d = await api.getClusterStatus(refresh);
      if (d?.cluster) setClusterStatus(prev =>
        Date.parse(prev?.updatedAt) > Date.parse(d.cluster.updatedAt) ? prev : d.cluster);
      return d?.cluster || null;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    if (!clusterStatus?.switching || !authInfo?.authenticated) return;
    let pending = false;
    const timer = setInterval(async () => {
      if (pending) return;
      pending = true;
      try { await refreshClusterStatus(); } finally { pending = false; }
    }, 3000);
    return () => clearInterval(timer);
  }, [clusterStatus?.switching, authInfo?.authenticated, refreshClusterStatus]);

  const handleRefreshAllNodes = useCallback(async () => {
    await Promise.all([refreshAgents(), refreshClusterStatus(true)]);
  }, [refreshAgents, refreshClusterStatus]);

  const handleReconnectNode = useCallback(async (nodeId) => {
    setClusterBannerDismissed(false);
    try {
      const d = await api.reconnectClusterNode(nodeId);
      if (d?.cluster) setClusterStatus(d.cluster);
      setTimeout(() => { refreshAgents(); }, 1500);
      return d;
    } catch (err) {
      setClusterStatus((prev) => ({
        ...(prev || {}),
        switching: false,
        phase: 'error',
        error: err.message || `Failed to reconnect ${nodeId}`,
        message: err.message || `Failed to reconnect ${nodeId}`,
      }));
      return null;
    }
  }, [refreshAgents]);

  const [clusterConfirmation, setClusterConfirmation] = useState(null);
  const [backendRestartStatus, setBackendRestartStatus] = useState(null);
  const clusterDialogRef = React.useRef(null);

  useEffect(() => {
    const dialog = clusterDialogRef.current;
    if (clusterConfirmation && dialog && !dialog.open) dialog.showModal();
  }, [clusterConfirmation]);

  function requestClusterSwitch(mode, { action = 'switch', modelLabel, ...opts } = {}) {
    if (clusterStatus?.switching) return;
    setClusterConfirmation({ mode, action, modelLabel, opts });
  }

  async function restartBackend() {
    setBackendRestartStatus({ pending: true, text: 'Restarting Distragent. Waiting to reconnect…' });
    try {
      let prevBootId = null;
      try {
        const res = await api.restartBackend();
        prevBootId = res?.bootId || null;
        if (!prevBootId) throw new Error('This backend predates in-app restart. Use Restart-Distragent.cmd once to load the update.');
      } catch (reqErr) {
        if (!/failed to fetch|networkerror|load failed/i.test(String(reqErr?.message || ''))) {
          throw reqErr;
        }
        // Socket may have closed mid-restart or backend may already be offline — poll briefly before failing.
        setBackendRestartStatus({ pending: true, text: 'Backend connection closed — waiting for Distragent to come back online…' });
      }
      const deadline = Date.now() + (prevBootId ? 45000 : 12000);
      while (Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 1000));
        let health;
        try {
          const response = await fetch('/health', { cache: 'no-store', signal: AbortSignal.timeout(3000) });
          health = await response.json();
        } catch {
          continue;
        }
        if (health.app === 'Distragent' && health.bootId && (!prevBootId || health.bootId !== prevBootId)) {
          window.location.reload();
          return;
        }
      }
      throw new Error(prevBootId
        ? 'Distragent has not reconnected yet. Refresh this page to check again.'
        : 'Distragent backend is not running. Double-click Restart-Distragent.cmd to start it.');
    } catch (err) {
      setBackendRestartStatus({ pending: false, text: err.message });
    }
  }

  const handleSwitchCluster = useCallback(async (mode, opts = {}) => {
    setClusterBannerDismissed(false);
    try {
      const d = await api.switchClusterMode(mode, opts);
      if (d?.cluster) setClusterStatus(d.cluster);
      return d;
    } catch (err) {
      setClusterStatus((prev) => ({
        ...(prev || {}),
        switching: false,
        phase: 'error',
        error: err.message || 'Failed to switch cluster mode',
        message: err.message || 'Failed to switch cluster mode',
      }));
      return null;
    }
  }, []);

  const handleOptimizeClusterNetwork = useCallback(async (sudoPassword = '') => {
    setClusterBannerDismissed(false);
    try {
      const d = await api.optimizeClusterNetwork(sudoPassword);
      if (d?.cluster) setClusterStatus(d.cluster);
      return d;
    } catch (err) {
      setClusterStatus((prev) => ({
        ...(prev || {}),
        phase: 'error',
        error: err.message || 'Network optimization failed',
        message: err.message || 'Network optimization failed',
      }));
      return null;
    }
  }, []);

  const handleDownloadPoolModel = useCallback(async (modelId) => {
    try {
      const d = await api.downloadPoolModel(modelId);
      if (d?.cluster) setClusterStatus(d.cluster);
      return d;
    } catch (err) {
      setClusterStatus((prev) => ({
        ...(prev || {}),
        error: err.message || 'Model download failed',
      }));
      return null;
    }
  }, []);

  const handleBenchmarkCluster = useCallback(async () => {
    try {
      const d = await api.benchmarkCluster();
      if (d?.cluster) setClusterStatus(d.cluster);
      refreshAgents();
      return d;
    } catch (err) {
      setClusterStatus((prev) => ({
        ...(prev || {}),
        error: err.message || 'Benchmark failed',
      }));
      return null;
    }
  }, [refreshAgents]);

  const handleUpdateCloudManager = useCallback(async (patch) => {
    setCloudManager((prev) => {
      const base = prev || { mode: 'on_stuck', manager: 'gemini-neon', effort: 'medium', totalCalls: 0, providers: {} };
      const nextManager = patch.manager || base.manager;
      const managerLabel = nextManager === 'astra-6.3' ? 'Astra 6.3' : 'Gemini Neon';
      return { ...base, ...patch, managerLabel };
    });
    try {
      const d = await api.updateManagerConfig(patch);
      const norm = normalizeManagerStatus(d);
      if (norm) setCloudManager(norm);
      return norm;
    } catch {
      return null;
    }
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
    refreshPlans();
    loadChats();
    api.getVoiceStatus().then(setVoiceStatus).catch(() => {});
    api.getPersonalization().then((d) => { if (d.personalization) setPersonalization(d.personalization); }).catch(() => {});
    refreshCloudManager(false);
    refreshClusterStatus();
    api.getTunnelStatus().then((d) => { if (d?.tunnel) setTunnelStatus(d.tunnel); }).catch(() => {});
    const timer = setInterval(refreshAgents, 2500);
    const cardsFallbackTimer = setInterval(refreshCards, 5000);

    const ev = new EventSource('/api/events');
    let initialBuildVersion = null;
    ev.addEventListener('hello', (e) => {
      refreshClusterStatus();
      try {
        const d = JSON.parse(e.data || '{}');
        if (d.buildVersion) {
          if (initialBuildVersion === null) initialBuildVersion = d.buildVersion;
          else if (initialBuildVersion !== d.buildVersion) {
            window.location.reload();
            return;
          }
        }
      } catch {}
      refreshCards();
      refreshPlans();
    });
    ev.onerror = () => { refreshCards(); refreshPlans(); };
    ev.addEventListener('cloud_manager', (e) => {
      try {
        const norm = normalizeManagerStatus(JSON.parse(e.data));
        if (norm) setCloudManager(norm);
      } catch {}
    });
    ev.addEventListener('cluster_status', (e) => {
      try {
        const next = JSON.parse(e.data);
        setClusterStatus(next);
        if (next.switching || next.phase === 'awaiting_uac') setClusterBannerDismissed(false);
        if (next.phase === 'ready') refreshAgents();
      } catch {}
    });
    ev.addEventListener('tunnel_status', (e) => {
      try {
        setTunnelStatus(JSON.parse(e.data));
      } catch {}
    });
    ev.addEventListener('chat_saved', (e) => {
      const { chat, clientId } = JSON.parse(e.data);
      if (!chat?.id || clientId === chatClientId) return;
      setChats(previous => previous.some(item => item.id === chat.id)
        ? previous.map(item => item.id === chat.id ? chat : item)
        : [chat, ...previous]);
    });
    ev.addEventListener('chat_deleted', (e) => {
      const { id } = JSON.parse(e.data);
      setChats(previous => previous.filter(chat => chat.id !== id));
    });
    ev.addEventListener('card', (e) => {
      const card = JSON.parse(e.data);
      setCards((prev) => {
        const idx = prev.findIndex((c) => c.id === card.id);
        if (idx >= 0) { const copy = [...prev]; copy[idx] = hydrateSwarm(card, prev[idx]); return copy; }
        return [hydrateSwarm(card), ...prev];
      });
    });
    ev.addEventListener('card_deleted', (e) => {
      const { id } = JSON.parse(e.data);
      setCards((prev) => prev.filter((c) => c.id !== id));
    });
    ev.addEventListener('plan', (e) => {
      const plan = JSON.parse(e.data);
      setPlans((prev) => {
        const idx = prev.findIndex((p) => p.id === plan.id);
        if (idx >= 0) { const copy = [...prev]; copy[idx] = plan; return copy; }
        return [plan, ...prev];
      });
    });
    ev.addEventListener('plan_deleted', (e) => {
      const { id } = JSON.parse(e.data);
      setPlans((prev) => prev.filter((p) => p.id !== id));
    });
    ev.addEventListener('log', (e) => {
      const { cardId, entry, screenshots } = JSON.parse(e.data);
      setCards((prev) => prev.map((c) => {
        if (c.id !== cardId) return c;
        const next = { ...c, logs: [...(c.logs || []).slice(-599), entry], screenshots: screenshots || c.screenshots };
        if (c.mode === 'swarm') next.swarmProgress = recordSwarmWorker(c.swarmProgress || {}, entry);
        return next;
      }));
    });
    return () => { clearInterval(timer); clearInterval(cardsFallbackTimer); ev.close(); };
  }, [authInfo?.authenticated, loadProjects, refreshAgents, refreshCards, refreshPlans, refreshCloudManager, refreshClusterStatus, loadChats]);

  if (!authInfo) {
    return <div className="h-screen bg-[#212121] flex items-center justify-center text-sm text-[#8e8e8e]">Connecting to Distragent…</div>;
  }

  if (!authInfo.authenticated) {
    return <LoginScreen initialized={authInfo.initialized} remote={authInfo.remote} onSuccess={loadAuth} />;
  }

  const activeChat = selectedChat || makeEmptyChat(activeProject?.id || null);
  const runningCount = cards.filter((c) =>
    !c.lane && (
      c.status === 'running' ||
      (c.workflow && ['collecting', 'queued', 'running', 'verifying', 'waiting'].includes(c.workflow.status))
    )
  ).length;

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
    api.saveChat(fresh, chatClientId).catch(() => {});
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
      api.saveChat(slim, chatClientId).catch(() => {});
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
        { id: 'a1', role: 'assistant', node: r.node || 'vision', vision: true, content: r.text },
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
        clusterStatus={clusterStatus}
        tunnelStatus={tunnelStatus}
        onSwitchCluster={requestClusterSwitch}
        runningCount={runningCount}
        onOpenSecurity={() => { setActiveView('workspace'); setMobileNavOpen(false); }}
        onOpenPersonalization={() => { setPersonaOpen(true); setMobileNavOpen(false); }}
      />

      <main className="flex-1 min-w-0 h-full overflow-hidden flex flex-col">
        {clusterStatus && !clusterBannerDismissed && (clusterStatus.switching || clusterStatus.phase === 'awaiting_uac' || clusterStatus.phase === 'error') && (
          <div className={`px-4 py-2.5 border-b shrink-0 flex items-center justify-between gap-3 ${
            clusterStatus.phase === 'error'
              ? 'bg-red-950/50 border-red-500/30 text-red-200'
              : clusterStatus.phase === 'awaiting_uac'
              ? 'bg-amber-950/60 border-amber-500/35 text-amber-100'
              : 'bg-[#1a1f2e] border-sky-500/25 text-sky-100'
          }`}>
            <div className="flex items-center gap-3 min-w-0 flex-1">
              {clusterStatus.phase === 'awaiting_uac' ? (
                <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 animate-pulse" />
              ) : clusterStatus.phase === 'error' ? (
                <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
              ) : (
                <Loader2 className="w-4 h-4 text-sky-400 shrink-0 animate-spin" />
              )}
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 text-xs font-medium">
                  <span className="truncate">{clusterStatus.message || 'Switching GPU cluster…'}</span>
                  {clusterStatus.switching && (
                    <span className="tabular-nums text-[11px] opacity-80 shrink-0">{clusterProgressLabel(clusterStatus)}</span>
                  )}
                </div>
                {clusterStatus.switching && (
                  <div className="mt-1.5 h-1.5 w-full max-w-md rounded-full bg-white/10 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-500 ${
                        clusterStatus.phase === 'awaiting_uac' ? 'bg-amber-400' : 'bg-sky-400'
                      }`}
                      style={{ width: `${Math.max(4, clusterStatus.progress || 0)}%` }}
                    />
                  </div>
                )}
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {activeView !== 'agents' && (
                <button
                  onClick={() => setActiveView('agents')}
                  className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/15 text-[11px] font-medium flex items-center gap-1.5 transition cursor-pointer"
                >
                  <Cpu className="w-3 h-3" /> Details
                </button>
              )}
              {!clusterStatus.switching && (
                <button
                  onClick={() => setClusterBannerDismissed(true)}
                  className="p-1 rounded-lg hover:bg-white/10 transition cursor-pointer"
                  aria-label="Dismiss cluster status"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        )}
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
          <div className={activeView === 'chat' ? 'h-full' : 'hidden'}>
            <ChatView
              chat={activeChat}
              activeProject={activeProject}
              cwd={cwd}
              personalization={personalization}
              cloudManager={cloudManager}
              onUpdateCloudManager={handleUpdateCloudManager}
              onRefreshCloudManager={refreshCloudManager}
              voiceStatus={voiceStatus}
              onSavePersonalization={handleSavePersonalization}
              onOpenPersonalization={() => setPersonaOpen(true)}
              onOpenMobileMenu={() => setMobileNavOpen(true)}
              onUpdateChat={handleUpdateChat}
              agents={agents}
              clusterStatus={clusterStatus}
              cards={cards}
              plans={plans}
              onRefreshCards={refreshCards}
              onRefreshPlans={refreshPlans}
              onCreateKanbanAndRun={handleCreateKanbanAndRun}
              onOpenKanbanCard={(id) => { setSelectedCardId(id); setActiveView('kanban'); }}
            />
          </div>
          {activeView === 'kanban' && (
            <KanbanView
              cards={cards}
              activeProject={activeProject}
              poolActive={agents.some(agent => agent.id === 'pool' && agent.status !== 'offline')}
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
              clusterStatus={clusterStatus}
              onRefreshNodes={handleRefreshAllNodes}
              onRestartBackend={() => {
                if (!backendRestartStatus?.pending) setClusterConfirmation({ action: 'backend' });
              }}
              onReconnectNode={(id) => id === 'laptop'
                ? handleReconnectNode(id)
                : requestClusterSwitch(id === 'pool' ? 'pool2' : 'daily')}
              onSwitchCluster={requestClusterSwitch}
              onDownloadModel={handleDownloadPoolModel}
              onBenchmarkCluster={handleBenchmarkCluster}
              onOptimizeNetwork={handleOptimizeClusterNetwork}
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
              tunnelStatus={tunnelStatus}
              onTunnelStatusChange={setTunnelStatus}
              onRefreshAuth={loadAuth}
              onLogout={handleLogout}
            />
          )}
        </div>
      </main>

      {backendRestartStatus && (
        <div role="status" className="fixed inset-x-4 bottom-4 z-50 mx-auto flex max-w-lg items-center justify-between gap-3 rounded-xl border border-white/15 bg-[#242424] px-4 py-3 text-sm text-white shadow-xl">
          <span>{backendRestartStatus.text}</span>
          {backendRestartStatus.update && (
            <button type="button" className="shrink-0 font-semibold underline" onClick={() => setClusterConfirmation({ action: 'backend' })}>Restart</button>
          )}
          {!backendRestartStatus.pending && (
            <button type="button" aria-label="Dismiss" onClick={() => setBackendRestartStatus(null)}><X className="h-4 w-4" /></button>
          )}
        </div>
      )}

      {clusterConfirmation && (
        <dialog
          ref={clusterDialogRef}
          aria-labelledby="cluster-confirmation-title"
          onClose={() => setClusterConfirmation(null)}
          className="m-auto w-[calc(100%-2rem)] max-w-md rounded-2xl border border-white/15 bg-[#1d1d1d] p-5 text-white shadow-xl backdrop:bg-black/65"
        >
          <h2 id="cluster-confirmation-title" className="text-base font-semibold">
            {clusterConfirmation.action === 'backend' ? 'Restart the Distragent backend?'
              : clusterConfirmation.action === 'reload' ? 'Reload the pool?'
              : clusterConfirmation.modelLabel ? `Load ${clusterConfirmation.modelLabel}?`
              : clusterConfirmation.mode === 'daily' ? 'Switch to Daily mode?'
              : `Switch to the ${clusterConfirmation.mode === 'pool3' ? 'three' : 'two'}-GPU pool?`}
          </h2>
          <p className="mt-2 text-sm text-[#b4b4b4]">
            {clusterConfirmation.action === 'backend'
              ? 'Distragent will briefly disconnect. Model servers stay running. A temporary Cloudflare link may change, so restart locally if you rely on that link.'
              : 'Distragent will restart the affected model servers. Inference on those servers will be unavailable during startup.'}
          </p>
          <form method="dialog" className="mt-5 flex flex-wrap justify-end gap-2">
            <button autoFocus className="rounded-lg bg-white/10 px-4 py-2 text-sm">Cancel</button>
            <button
              type="button"
              disabled={clusterStatus?.switching}
              onClick={() => {
                const { mode, opts, action } = clusterConfirmation;
                clusterDialogRef.current?.close();
                setClusterConfirmation(null);
                if (action === 'backend') void restartBackend();
                else void handleSwitchCluster(mode, opts);
              }}
              className="rounded-lg bg-sky-500 px-4 py-2 text-sm font-semibold text-slate-950 disabled:opacity-50"
            >
              {clusterConfirmation.action === 'backend' ? 'Restart Backend'
                : clusterConfirmation.action === 'reload' ? 'Reload Pool'
                : clusterConfirmation.modelLabel ? 'Load Model' : 'Switch Mode'}
            </button>
          </form>
        </dialog>
      )}
      <PersonalizationModal
        open={personaOpen}
        onClose={() => setPersonaOpen(false)}
        settings={personalization}
        cloudManager={cloudManager}
        onUpdateCloudManager={handleUpdateCloudManager}
        onRefreshCloudManager={refreshCloudManager}
        voices={voiceStatus?.voices || []}
        voiceStatus={voiceStatus}
        onSave={handleSavePersonalization}
      />
    </div>
  );
}
