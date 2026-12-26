import React, { useState, useRef, useEffect } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  ArrowUp, Square, Plus, ChevronDown, Sparkles, Copy, Check,
  Eye, Cpu, Rocket, Globe, X, Image as ImageIcon, KanbanSquare,
  FolderOpen, FileCode2,
} from 'lucide-react';
import { api } from '../lib/api.js';

function CodeBlock({ className, children }) {
  const [copied, setCopied] = useState(false);
  const lang = (className || '').replace('language-', '') || 'code';
  const code = String(children).replace(/\n$/, '');

  function copy() {
    navigator.clipboard.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  }

  return (
    <div className="my-3 rounded-xl overflow-hidden bg-[#171717] border border-white/[0.08]">
      <div className="px-3.5 py-2 bg-[#1c1c1c] border-b border-white/[0.06] flex items-center justify-between text-xs text-[#9b9b9b]">
        <span className="font-mono">{lang}</span>
        <button onClick={copy} className="flex items-center gap-1.5 hover:text-white transition cursor-pointer">
          {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <pre className="p-3.5 overflow-x-auto text-[13px] leading-relaxed text-[#e5e5e5]">
        <code>{code}</code>
      </pre>
    </div>
  );
}

const MODELS = [
  { id: 'workbench-auto', label: 'Auto (Fastest Idle GPU)', sub: 'Routes across Main, Dell & Laptop' },
  { id: 'workbench-code', label: 'Main · workbench-code', sub: 'RTX 3080 10GB — Fast coding & architecture' },
  { id: 'workbench-review', label: 'Dell · workbench-review', sub: 'RTX 2070 8GB — Code review & surgical fixes' },
  { id: 'workbench-vision', label: 'Laptop · workbench-vision', sub: 'RTX 2070 Max-Q 8GB — Multimodal Vision & Research', vision: true },
];

const SUGGESTIONS = [
  { title: 'Dispatch a 3-GPU Swarm', desc: 'Plan & code a feature across Main, Dell & Laptop in parallel worktrees', action: 'swarm', prompt: 'Add a neon speed-lines warp effect during nitro boost and verify with Playwright' },
  { title: 'Inspect UI with Vision GPU', desc: 'Attach or paste a screenshot to audit layout, overlap & 3D clipping locally', action: 'vision', prompt: 'Inspect this screenshot for any UI overlaps, visual defects, or clipping.' },
  { title: 'Run Browser Agent', desc: 'Open a local app or website via Playwright accessibility tree', action: 'browse', prompt: 'Open http://127.0.0.1:8080, select Alpine Switchback + Daylight, start race & screenshot.' },
  { title: 'Project Codebase Review', desc: 'Analyze files & exports in your currently focused project folder', action: 'chat', prompt: 'Review the current project structure from the Repo Map and suggest the highest-impact improvement.' },
];

export default function ChatView({
  chat,
  activeProject,
  onUpdateChat,
  agents,
  onCreateKanbanAndRun,
}) {
  const [model, setModel] = useState('workbench-auto');
  const [modelOpen, setModelOpen] = useState(false);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [projectFiles, setProjectFiles] = useState([]);
  const [pinnedFiles, setPinnedFiles] = useState([]); // [{ rel, content }]
  const [focusProject, setFocusProject] = useState(true);
  const [input, setInput] = useState('');
  const [fastMode, setFastMode] = useState(true);
  const [streaming, setStreaming] = useState(false);
  const [imageUrl, setImageUrl] = useState(null);
  const [imageName, setImageName] = useState('');
  const abortRef = useRef(null);
  const bottomRef = useRef(null);
  const fileRef = useRef(null);

  const messages = chat?.messages || [];

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, streaming]);

  // Load project's Repo Map files whenever activeProject changes
  useEffect(() => {
    setPinnedFiles([]);
    if (!activeProject?.path) { setProjectFiles([]); return; }
    api.getRepoMap(activeProject.path)
      .then((d) => setProjectFiles(d.files || []))
      .catch(() => setProjectFiles([]));
  }, [activeProject?.path]);

  async function togglePinFile(rel) {
    if (pinnedFiles.some((f) => f.rel === rel)) {
      setPinnedFiles((prev) => prev.filter((f) => f.rel !== rel));
      return;
    }
    if (!activeProject?.path) return;
    try {
      const data = await api.getFileContent(activeProject.path, rel);
      setPinnedFiles((prev) => [...prev, { rel, content: data.content }]);
    } catch {}
  }

  function handleFile(file) {
    if (!file || !file.type.startsWith('image/')) return;
    const reader = new FileReader();
    reader.onload = () => {
      setImageUrl(reader.result);
      setImageName(file.name || 'image.png');
    };
    reader.readAsDataURL(file);
  }

  function handlePaste(e) {
    for (const item of e.clipboardData?.items || []) {
      if (item.type.startsWith('image/')) handleFile(item.getAsFile());
    }
  }

  function stopStream() {
    abortRef.current?.abort();
    setStreaming(false);
  }

  async function sendMessage(overrideText = null) {
    const text = (overrideText ?? input).trim();
    if ((!text && !imageUrl) || streaming) return;
    if (overrideText == null) setInput('');

    const attachedImg = imageUrl;
    const attachedCodeFiles = [...pinnedFiles];
    setImageUrl(null);
    setImageName('');
    setAttachMenuOpen(false);

    const userMsg = {
      id: 'm_' + Date.now(),
      role: 'user',
      content: text || 'Inspect this image carefully.',
      image: attachedImg || null,
      files: attachedCodeFiles.map((f) => f.rel),
    };
    const asstId = 'm_' + (Date.now() + 1);
    const asstMsg = {
      id: asstId,
      role: 'assistant',
      content: '',
      node: attachedImg ? 'laptop' : model,
      vision: !!attachedImg,
    };

    const nextMsgs = [...messages, userMsg, asstMsg];
    const title = chat.title && chat.title !== 'New Chat' ? chat.title : (text || 'Vision Inspection').slice(0, 48);
    onUpdateChat({ ...chat, projectId: activeProject?.id || chat.projectId, title, messages: nextMsgs });

    setStreaming(true);
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    // Build project-focused system prompt when Focus Project is enabled
    const apiMsgs = [];
    if (focusProject && activeProject) {
      const mapLines = projectFiles.slice(0, 35).map((f) => `- ${f.rel} (${f.size})${f.exports ? ` -> ${f.exports}` : ''}`).join('\n');
      let sys = `You are Distragent, a helpful local AI engineering assistant focused on the project "${activeProject.name}" at ${activeProject.path}.\n`;
      if (mapLines) sys += `\nActive Project Repo Map:\n${mapLines}\n`;
      if (attachedCodeFiles.length > 0) {
        sys += '\nAttached Project Files:\n' + attachedCodeFiles.map((f) => `\n--- ${f.rel} ---\n${f.content}`).join('\n');
      }
      apiMsgs.push({ role: 'system', content: sys });
    }

    for (const m of [...messages, userMsg]) {
      if (m.role === 'user' && m.image) {
        apiMsgs.push({
          role: 'user',
          content: [
            { type: 'image_url', image_url: { url: m.image } },
            { type: 'text', text: m.content },
          ],
        });
      } else {
        apiMsgs.push({ role: m.role, content: m.content });
      }
    }

    const targetModel = attachedImg ? 'workbench-vision' : model;
    const payload = {
      model: targetModel,
      messages: apiMsgs,
      stream: true,
      temperature: 0.25,
      max_tokens: 2048,
      ...(fastMode ? { chat_template_kwargs: { enable_thinking: false } } : {}),
    };

    let accText = '';
    let routedNode = asstMsg.node;
    try {
      const res = await fetch('/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: ctrl.signal,
      });
      if (!res.ok) throw new Error((await res.text()).slice(0, 300));
      routedNode = res.headers.get('X-Workbench-Node') || routedNode;
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line.startsWith('data:')) continue;
          const raw = line.slice(5).trim();
          if (raw === '[DONE]') continue;
          try {
            const j = JSON.parse(raw);
            const d = j.choices?.[0]?.delta;
            if (d?.content) accText += d.content;
            else if (d?.reasoning_content && !fastMode) accText += d.reasoning_content;
            const updated = nextMsgs.map((m) => (m.id === asstId ? { ...m, content: accText, node: routedNode } : m));
            onUpdateChat({ ...chat, projectId: activeProject?.id || chat.projectId, title, messages: updated }, false);
          } catch {}
        }
      }
      const finalMsgs = nextMsgs.map((m) => (m.id === asstId ? { ...m, content: accText || '(empty response)', node: routedNode } : m));
      onUpdateChat({ ...chat, projectId: activeProject?.id || chat.projectId, title, messages: finalMsgs }, true);
    } catch (err) {
      if (err.name !== 'AbortError') {
        const errMsgs = nextMsgs.map((m) => (m.id === asstId ? { ...m, content: `**Error:** ${err.message}` } : m));
        onUpdateChat({ ...chat, projectId: activeProject?.id || chat.projectId, title, messages: errMsgs }, true);
      }
    } finally {
      setStreaming(false);
    }
  }

  const activeModelMeta = MODELS.find((m) => m.id === model) || MODELS[0];
  const isEmpty = messages.length === 0;

  const composer = (
    <div className="w-full max-w-3xl mx-auto relative">
      <div className="rounded-3xl bg-[#2f2f2f] border border-white/[0.08] shadow-xl px-4 pt-3 pb-2.5 transition focus-within:border-white/20">
        {(imageUrl || pinnedFiles.length > 0) && (
          <div className="mb-2.5 flex items-center gap-2 flex-wrap">
            {imageUrl && (
              <div className="inline-flex items-center gap-2 rounded-2xl bg-[#212121] border border-white/[0.08] p-1.5 pr-2.5">
                <img src={imageUrl} alt="attachment" className="w-10 h-10 rounded-xl object-cover" />
                <div className="text-xs">
                  <div className="text-white font-medium truncate max-w-[160px]">{imageName}</div>
                  <div className="text-fuchsia-300 text-[10.5px] flex items-center gap-1">
                    <Eye className="w-3 h-3" /> Laptop Vision
                  </div>
                </div>
                <button onClick={() => { setImageUrl(null); setImageName(''); }} className="p-1 rounded-lg hover:bg-white/10 text-[#9b9b9b] hover:text-white cursor-pointer">
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
            {pinnedFiles.map((f) => (
              <div key={f.rel} className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-[#212121] border border-white/[0.08] text-xs text-sky-200">
                <FileCode2 className="w-3.5 h-3.5 text-sky-400" />
                <span>{f.rel}</span>
                <button onClick={() => togglePinFile(f.rel)} className="hover:text-white text-[#8e8e8e] cursor-pointer">
                  <X className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        )}

        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onPaste={handlePaste}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              sendMessage();
            }
          }}
          rows={isEmpty ? 2 : 1}
          placeholder={
            activeProject
              ? `Ask about ${activeProject.name}, attach files/screenshots, or run a 3-GPU Swarm…`
              : 'Message Distragent… (paste or attach a screenshot for local Vision)'
          }
          className="w-full bg-transparent text-[15px] text-[#ececec] placeholder-[#8e8e8e] resize-none focus:outline-none max-h-44 leading-relaxed"
        />

        <div className="flex items-center justify-between pt-2">
          <div className="flex items-center gap-1.5 relative">
            <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(e) => handleFile(e.target.files?.[0])} />
            <button
              onClick={() => setAttachMenuOpen(!attachMenuOpen)}
              title="Attach project file or screenshot"
              className="p-2 rounded-full text-[#b4b4b4] hover:text-white hover:bg-white/[0.08] transition cursor-pointer"
            >
              <Plus className="w-4 h-4" />
            </button>

            {attachMenuOpen && (
              <div className="absolute left-0 bottom-11 w-72 rounded-2xl bg-[#262626] border border-white/[0.1] shadow-2xl p-1.5 z-50">
                <button
                  onClick={() => { setAttachMenuOpen(false); fileRef.current?.click(); }}
                  className="w-full px-3 py-2 rounded-xl hover:bg-white/[0.07] text-xs font-medium text-white flex items-center gap-2 cursor-pointer"
                >
                  <ImageIcon className="w-3.5 h-3.5 text-fuchsia-300" /> Upload Image (Laptop Vision)
                </button>
                {activeProject && projectFiles.length > 0 && (
                  <>
                    <div className="px-3 pt-2 pb-1 text-[10.5px] font-semibold uppercase tracking-wider text-[#7a7a7a] border-t border-white/[0.06] mt-1">
                      Pin File from {activeProject.name}
                    </div>
                    <div className="max-h-48 overflow-y-auto space-y-0.5">
                      {projectFiles.map((f) => {
                        const pinned = pinnedFiles.some((p) => p.rel === f.rel);
                        return (
                          <button
                            key={f.rel}
                            onClick={() => togglePinFile(f.rel)}
                            className={`w-full text-left px-3 py-1.5 rounded-lg text-xs flex items-center justify-between transition cursor-pointer ${
                              pinned ? 'bg-white/[0.1] text-white' : 'hover:bg-white/[0.05] text-[#c4c4c4]'
                            }`}
                          >
                            <span className="truncate flex items-center gap-1.5">
                              <FileCode2 className="w-3 h-3 text-[#8e8e8e] shrink-0" /> {f.rel}
                            </span>
                            {pinned && <Check className="w-3 h-3 text-emerald-400 shrink-0" />}
                          </button>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>
            )}

            {activeProject && (
              <button
                onClick={() => setFocusProject(!focusProject)}
                title="Include active project's Repo Map automatically in chat context"
                className={`px-2.5 py-1 rounded-full text-xs font-medium border flex items-center gap-1.5 transition cursor-pointer ${
                  focusProject
                    ? 'bg-sky-500/15 border-sky-500/30 text-sky-200'
                    : 'bg-transparent border-white/[0.06] text-[#8e8e8e] hover:text-white'
                }`}
              >
                <FolderOpen className="w-3 h-3" /> {activeProject.name}
              </button>
            )}

            <button
              onClick={() => setFastMode(!fastMode)}
              className={`px-2.5 py-1 rounded-full text-xs font-medium border transition cursor-pointer ${
                fastMode
                  ? 'bg-white/[0.08] border-white/[0.12] text-[#ececec]'
                  : 'bg-transparent border-white/[0.06] text-[#8e8e8e] hover:text-white'
              }`}
            >
              {fastMode ? 'Fast' : 'Deep Think'}
            </button>

            {input.trim() && (
              <button
                onClick={() => {
                  const p = input.trim();
                  setInput('');
                  onCreateKanbanAndRun({
                    title: p.slice(0, 72),
                    prompt: p,
                    mode: 'swarm',
                    files: pinnedFiles.map((f) => f.rel),
                  });
                }}
                title="Run this prompt as a 3-GPU Swarm Kanban card in the focused project"
                className="px-2.5 py-1 rounded-full text-xs font-medium bg-white/[0.06] hover:bg-white/[0.12] text-[#d4d4d4] hover:text-white flex items-center gap-1.5 transition cursor-pointer"
              >
                <Rocket className="w-3.5 h-3.5" /> 3-GPU Swarm
              </button>
            )}
          </div>

          {streaming ? (
            <button onClick={stopStream} className="w-8 h-8 rounded-full bg-white text-[#171717] flex items-center justify-center hover:bg-neutral-200 transition cursor-pointer" title="Stop generating">
              <Square className="w-3.5 h-3.5 fill-current" />
            </button>
          ) : (
            <button onClick={() => sendMessage()} disabled={!input.trim() && !imageUrl} className="w-8 h-8 rounded-full bg-white text-[#171717] disabled:bg-white/20 disabled:text-[#212121] flex items-center justify-center hover:bg-neutral-200 transition cursor-pointer" title="Send message">
              <ArrowUp className="w-4 h-4 stroke-[2.5]" />
            </button>
          )}
        </div>
      </div>
      <div className="text-center text-[11px] text-[#6e6e6e] mt-2">
        100% local inference · Focused folder: {activeProject ? activeProject.path : 'None'}
      </div>
    </div>
  );

  return (
    <div className="flex flex-col h-full bg-[#212121]">
      {/* Open WebUI Top Bar */}
      <header className="h-14 px-4 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2">
          <div className="relative">
            <button
              onClick={() => setModelOpen(!modelOpen)}
              className="flex items-center gap-2 px-3 py-1.5 rounded-xl hover:bg-white/[0.06] transition text-[15px] font-semibold text-[#ececec] cursor-pointer"
            >
              <span>{activeModelMeta.label}</span>
              <ChevronDown className="w-4 h-4 text-[#9b9b9b]" />
            </button>

            {modelOpen && (
              <div className="absolute left-0 mt-1.5 w-80 rounded-2xl bg-[#2a2a2a] border border-white/[0.09] shadow-2xl p-1.5 z-40">
                {MODELS.map((m) => (
                  <button
                    key={m.id}
                    onClick={() => { setModel(m.id); setModelOpen(false); }}
                    className={`w-full text-left px-3 py-2.5 rounded-xl transition cursor-pointer ${
                      model === m.id ? 'bg-white/[0.1] text-white' : 'hover:bg-white/[0.05] text-[#d4d4d4]'
                    }`}
                  >
                    <div className="flex items-center justify-between text-sm font-medium">
                      <span>{m.label}</span>
                      {m.vision && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-fuchsia-500/20 text-fuchsia-300 font-semibold">
                          VISION
                        </span>
                      )}
                    </div>
                    <div className="text-[11.5px] text-[#8e8e8e] mt-0.5">{m.sub}</div>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="hidden md:flex items-center gap-2">
          {agents.map((a) => (
            <div key={a.id} className="px-2.5 py-1 rounded-full bg-[#171717] border border-white/[0.06] flex items-center gap-1.5 text-[11.5px] text-[#b4b4b4]">
              <span className={`w-2 h-2 rounded-full ${a.status === 'idle' ? 'bg-emerald-400' : a.status === 'busy' ? 'bg-amber-400 animate-pulse' : 'bg-red-400'}`} />
              <span className="font-medium text-[#e5e5e5] capitalize">{a.id}</span>
              {a.capabilities?.vision && <Eye className="w-3 h-3 text-fuchsia-300" />}
              {a.pingMs != null && <span className="text-[#7a7a7a]">{a.pingMs}ms</span>}
            </div>
          ))}
        </div>
      </header>

      {/* Center Stage */}
      {isEmpty ? (
        <div className="flex-1 flex flex-col items-center justify-center px-4 pb-16">
          <div className="w-11 h-11 rounded-2xl bg-white/[0.08] border border-white/[0.08] flex items-center justify-center mb-4">
            <Sparkles className="w-5 h-5 text-white" />
          </div>
          <h2 className="text-2xl font-semibold text-white tracking-tight mb-1.5">
            {activeProject ? `Working on ${activeProject.name}` : 'What can your 3-GPU syndicate build?'}
          </h2>
          {activeProject && (
            <p className="text-xs text-[#8e8e8e] mb-6 font-mono">
              {activeProject.path} · {projectFiles.length} indexed files
            </p>
          )}

          {composer}

          <div className="w-full max-w-3xl grid grid-cols-1 sm:grid-cols-2 gap-2.5 mt-6">
            {SUGGESTIONS.map((s) => (
              <button
                key={s.title}
                onClick={() => {
                  if (s.action === 'swarm') onCreateKanbanAndRun({ title: s.title, prompt: s.prompt, mode: 'swarm' });
                  else if (s.action === 'browse') onCreateKanbanAndRun({ title: s.title, prompt: s.prompt, mode: 'browse' });
                  else if (s.action === 'vision') fileRef.current?.click();
                  else sendMessage(s.prompt);
                }}
                className="text-left p-3.5 rounded-2xl bg-[#1b1b1b] hover:bg-[#2a2a2a] border border-white/[0.06] transition cursor-pointer group"
              >
                <div className="text-[13.5px] font-medium text-[#ececec] group-hover:text-white flex items-center justify-between">
                  <span>{s.title}</span>
                  {s.action === 'swarm' && <KanbanSquare className="w-3.5 h-3.5 text-[#7a7a7a]" />}
                  {s.action === 'browse' && <Globe className="w-3.5 h-3.5 text-[#7a7a7a]" />}
                  {s.action === 'vision' && <ImageIcon className="w-3.5 h-3.5 text-[#7a7a7a]" />}
                  {s.action === 'chat' && <Cpu className="w-3.5 h-3.5 text-[#7a7a7a]" />}
                </div>
                <div className="text-xs text-[#8e8e8e] mt-1 line-clamp-2">{s.desc}</div>
              </button>
            ))}
          </div>
        </div>
      ) : (
        <>
          <div className="flex-1 overflow-y-auto px-4 py-4">
            <div className="max-w-3xl mx-auto space-y-6">
              {messages.map((m) => (
                <div key={m.id} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start gap-3.5'}`}>
                  {m.role === 'assistant' && (
                    <div className="w-8 h-8 rounded-full bg-[#171717] border border-white/[0.1] flex items-center justify-center shrink-0 mt-0.5">
                      {m.vision ? <Eye className="w-4 h-4 text-fuchsia-300" /> : <Sparkles className="w-4 h-4 text-white" />}
                    </div>
                  )}

                  {m.role === 'user' ? (
                    <div className="max-w-[80%] rounded-3xl bg-[#2f2f2f] px-4 py-3 text-[14.5px] text-[#ececec] leading-relaxed">
                      {m.image && (
                        <img src={m.image} alt="upload" className="max-w-xs rounded-2xl mb-2.5 border border-white/[0.08]" />
                      )}
                      {m.files?.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 mb-2">
                          {m.files.map((f) => (
                            <span key={f} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-[#212121] text-[11px] text-sky-300">
                              <FileCode2 className="w-3 h-3" /> {f}
                            </span>
                          ))}
                        </div>
                      )}
                      <div className="whitespace-pre-wrap">{m.content}</div>
                    </div>
                  ) : (
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-1">
                        <span className="text-xs font-semibold text-white uppercase tracking-wide">
                          {m.node || 'Local GPU'}
                        </span>
                        {m.vision && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-fuchsia-500/20 text-fuchsia-300 font-medium">
                            Vision
                          </span>
                        )}
                      </div>
                      <div className="prose-owui text-[14.5px] text-[#e5e5e5]">
                        <ReactMarkdown
                          remarkPlugins={[remarkGfm]}
                          components={{
                            code({ inline, className, children, ...props }) {
                              if (inline || !String(children).includes('\n')) {
                                return (
                                  <code className="px-1.5 py-0.5 rounded-md bg-white/[0.08] text-[13px] text-[#f3f4f6]" {...props}>
                                    {children}
                                  </code>
                                );
                              }
                              return <CodeBlock className={className}>{children}</CodeBlock>;
                            },
                          }}
                        >
                          {m.content || (streaming ? '▍' : '')}
                        </ReactMarkdown>
                      </div>
                    </div>
                  )}
                </div>
              ))}
              <div ref={bottomRef} />
            </div>
          </div>

          <div className="px-4 pb-4 pt-2 shrink-0">{composer}</div>
        </>
      )}
    </div>
  );
}
