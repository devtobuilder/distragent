# Distragent

**100% local multi-GPU distributed AI agent workspace** — combining a sleek Open WebUI-inspired chat & vision interface with a live **Kanban board**, **parallel multi-node sub-agent orchestration**, **Playwright browser automation**, **local VLM Computer Vision QA**, and **remote HTTPS web access** via Cloudflare Tunnel.

> Licensed under the **MIT License**. Zero cloud LLM dependencies. Designed specifically for consumer multi-GPU clusters running `llama-server` (or any OpenAI-compatible local runtime).

## Key Features
- **Open WebUI-Inspired Chat & Multimodal Vision**: Streaming chat with Markdown/GFM rendering, code blocks with 1-click copy, drag-and-drop / Ctrl+V screenshot uploads automatically routed to your local Vision GPU (`llama-server --mmproj`).
- **Visual Kanban Board & Sub-Agent Monitor**: Organize coding, research, swarm, and browser tasks across `Backlog → Running → Review → Done`. Each card streams real-time color-coded logs per node (`MAIN`, `DELL`, `LAPTOP`, `VERIFY`, `VISION`) with isolated worktrees and 1-click snapshot rollback.
- **Unified OpenAI-Compatible Router + A2A Agent Cards**: Single endpoint (`http://127.0.0.1:18000/v1`) with idle-aware `/slots` routing (`workbench-auto`), automatic multimodal routing (`workbench-vision`), and `GET /.well-known/agent.json`.
- **Browser Automation + Local Vision QA**: Filtered accessibility-tree Playwright toolset (headless or visible `--headed` mode) paired with local screenshot inspection.
- **Remote HTTPS Web Access + Built-in Auth**: Protected by scrypt password hashing + signed `HttpOnly` session cookies and a 1-click Cloudflare Tunnel launcher (`Start-Remote-Tunnel.cmd`) — no router port forwarding required.

## Quick Start
```bash
npm install
npm run build
npm start
```
Open `http://127.0.0.1:18000` (or double-click `Start-Distragent.cmd`).

### Remote Website Access (Cloudflare Tunnel)
Run `Start-Remote-Tunnel.cmd` to expose Distragent over an encrypted public HTTPS URL (quick tunnel or your own Cloudflare domain). Remote visitors are always required to sign in with the Distragent password you set on first launch.

## Configure Your GPU Nodes
Edit `server/config.json` to map your local `llama-server`, Ollama, or vLLM endpoints:
```json
{
  "port": 18000,
  "defaultWorkspace": "C:\\Users\\pickl\\racing-game",
  "nodes": [
    { "id": "main",   "name": "Main Coder",    "gpu": "RTX 3080 10GB",       "host": "127.0.0.1", "port": 18080, "model": "workbench-code",     "vision": false },
    { "id": "dell",   "name": "Dell Reviewer", "gpu": "RTX 2070 8GB",        "host": "127.0.0.1", "port": 18081, "model": "workbench-review",   "vision": false },
    { "id": "laptop", "name": "Laptop Vision", "gpu": "RTX 2070 Max-Q 8GB",  "host": "127.0.0.1", "port": 18082, "model": "workbench-research", "vision": true }
  ]
}
```
