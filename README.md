# Distragent

Distragent is a local-first workspace for orchestrating distributed LLM systems and multi-GPU coding agents. It combines chat and vision with project plans, Kanban, isolated worker assignments, verification, and workflow recovery.

Start with one OpenAI-compatible local endpoint, then add worker endpoints or set up a supported GPU pool. See the [installation guide](INSTALL.md) for setup, configuration, and Windows packaging, and [AGENTIC-ARCHITECTURE.md](AGENTIC-ARCHITECTURE.md) for Distragent's core ecosystem-agnostic agentic design rules. Cloud manager and remote access integrations are optional.

## Key Features
- **Open WebUI-Inspired Chat & Multimodal Vision**: Streaming chat with Markdown/GFM rendering, code blocks with 1-click copy, drag-and-drop / Ctrl+V screenshot uploads automatically routed to your local Vision GPU (`llama-server --mmproj`).
- **Visual Kanban Board & Sub-Agent Monitor**: Organize coding, research, swarm, and browser tasks across `Backlog → Running → Review → Done`. Each card streams real-time color-coded logs per node (`MAIN`, `DELL`, `LAPTOP`, `VERIFY`, `VISION`) with isolated worktrees and 1-click snapshot rollback.
- **Unified OpenAI-Compatible Router + A2A Agent Cards**: Single endpoint (`http://127.0.0.1:18000/v1`) with idle-aware `/slots` routing (`workbench-auto`), automatic multimodal routing (`workbench-vision`), and `GET /.well-known/agent.json`.
- **Browser Automation + Local Vision QA**: Filtered accessibility-tree Playwright toolset (headless or visible `--headed` mode) paired with local screenshot inspection.
- **Remote HTTPS Web Access + Built-in Auth**: Protected by scrypt password hashing + signed `HttpOnly` session cookies and a 1-click Cloudflare Tunnel launcher (`Start-Remote-Tunnel.cmd`) — no router port forwarding required.

## Quick Start
```bash
npm ci
npm run build
npm start
```
Open `http://127.0.0.1:18000` (or double-click `Start-Distragent.cmd`).

### Run a local workflow

Ask for work in the chat composer. A local model chooses the tools for the request. For example, “Draft a plan to improve navigation” saves a draft. “Start the current plan” starts the next unfinished milestone for this chat. **Run Next** does the same directly. Check the plan's Auto-Run setting before starting if you want subsequent milestones to run automatically.

While a task is active, type an update and press **Steer** or Enter to change direction. Workers receive updates at a safe step. An operation already in progress may finish first. **Queue** saves a separate text follow-up until the current task settles. Queued messages stay in this browser tab and wait for the same chat and project to be selected. Reloading clears them. **Cancel** removes a queued message. **Stop** clears that chat's queue and requests cancellation of active work.

Check the tool results and worker cards for evidence. **Dispatched** means the server created a worker card. **Files changed** identifies a recorded edit. **Incomplete** means the requested action or final response could not be confirmed. Automated checks cover the commands shown. For appearance changes, request a screenshot and inspect the rendered page.

Pooled GPUs run one shared model. Independent nodes can take separate assignments with disjoint file ownership. The server saves dispatched work, runs configured verification and queues targeted repairs when checks fail.

### Inspect a website

Ask “Compare my website’s rendered page with the source and explain what looks unfinished.” Distragent can open a local production build in hidden Chromium, inspect visible controls and layout, trace static imports from the HTML entry point, and check its draft against those observations. A build can differ from the current source. Provide the running preview URL when investigating a specific deployment or a site that needs server routes.

**DOM inspected** covers measured page structure and resources. **Layout and pixels measured** adds local screenshot statistics such as low-contrast bands. Neither confirms interactions that were never exercised. **DOM and vision inspected** requires successful vision analysis on the same screenshot. Captures are saved in the selected project's screenshots folder.

For a local static build without a running API, you can put public test responses in `.distragent/preview-api.json` in the project folder. For example, `{"routes":{"/api/items":{"items":[]}}}` supplies a read-only GET response for that exact path. Keep private data out of this file. Distragent labels snapshots in the inspection results. Supplied URLs use their own live endpoints.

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
