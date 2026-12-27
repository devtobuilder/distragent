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

### Run a local workflow

Use **Agent** for file operations and delegation, or create a **3-GPU Swarm** card. The server saves the assignments and keeps running them when the chat closes. It schedules disjoint assignments across available nodes, runs the project's configured verification, and queues targeted repairs when checks fail.

To change an existing plan, select its project and click **Use 3-GPU Swarm** on the plan card, or send “Update the plan so that it uses a swarm.” in Chat. Pause any running milestone first. This changes unfinished milestones only and leaves Auto-Run unchanged. **Run Next** starts the earliest unfinished milestone, including a paused one. Check the worker cards in Kanban for the actual assignments.

Use **3-GPU Swarm** beside the chat composer or begin a message with `/swarm` to queue a tracked run immediately. Explicit requests to execute with Main, Dell, and Laptop also start a tracked run. A direct chat edit that has no successful check queues a verification card automatically.

A three-GPU launch waits for all three GPU slots and requires an independent assignment for each worker. If the planner cannot produce that split, the workflow reports the blocker. Later repair rounds use as many workers as the remaining changes can safely share.

### Three-worker Kanban runs

Choose a 3-GPU Swarm and select **Assign tasks and files to each GPU** to run a known Main, Dell, and Laptop split without model-generated planning. File ownership is validated before dispatch. The workflow saves the accepted plan once, keeps successful lanes completed, and resumes only unfinished lanes from their isolated workspace. The server runs the project verification after integration.

### Project context

Distragent creates `distra.md` in project folders when you add them or start working in them. It refreshes the generated section from the workspace layout, package scripts, documentation headings, and the latest recorded project check. The chat agent, swarm planner, and local workers load it automatically. Keep conventions, decisions, and handoff notes outside the generated markers to retain them across updates.

Open the workflow card to see the current phase and verification output. Use **Pause workflow** to stop its workers and **Resume workflow** to continue a paused or blocked run from the project on disk. The server recovers newly tracked workflows on startup. Recovery is bounded to six rounds per resume, and an offline cluster leaves work queued until a GPU is available.

### Automatic recovery

The coordinator checks the failing diagnostic, tries narrowly scoped corrections, and reruns verification. A TypeScript delimiter change requires a matching parser error and a clean parse of the proposed file. Missing pinned npm dependencies can be restored with lifecycle scripts disabled. The coordinator can also provision shared TypeScript and Prettier CLIs or the Chromium version requested by an installed Playwright CLI. Workers can request other tools through the existing tool manager.

When a fix stalls, workers can look up technical references, try a different approach and rerun the check. Automatic lookup matches diagnostic text locally to public documentation. If no reference is available, it searches Bing using recognized technical terms. The workflow card lists coordinator recovery actions and reference URLs. Repeated identical failures stop after two repair attempts, even if timing information changed. Successful original assignments stay complete.

Set `DISTRAGENT_RESEARCH=0` to disable documentation lookup and the dedicated web tools, or `DISTRAGENT_AUTO_INSTALL=0` to disable the automatic installer and `install_tool`. Restart the backend after changing these settings. These switches do not sandbox shell commands, browser sessions or project scripts. Use trusted workspaces.

For JavaScript and TypeScript projects, define an `npm run verify` script that covers the build and tests. Distragent prefers this script for the final check.

Run the controller regression checks with `node --test server/engine/Workflow.test.cjs`.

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
