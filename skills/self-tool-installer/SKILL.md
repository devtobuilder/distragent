---
name: Self-Service Tool & Package Installation
description: Check what runtimes/CLIs/browsers exist locally and install npm packages, persistent CLI tools, winget apps, pip packages, or direct binaries on demand.
tags: [tools, npm, winget, pip, playwright, setup, autonomy]
---

# Self-Service Tool Installation Playbook

Whenever a writable task needs a library, test runner, compiler, browser, or CLI binary that is not yet installed, DO NOT give up or ask the user to install it manually — install it yourself using `check_tools` and `install_tool` (unless you are in a read-only/QA role or an isolated lane where `install_tool` is restricted).

## 1. Always Check First
Call `check_tools({ names: ["three", "vite", "vitest", "tsc"] })` to see:
- Which runtimes and package managers are ready (`node`, `npm`, `git`, `winget`, `python`).
- Which system browsers are already installed locally (Google Chrome / Microsoft Edge — zero download required!).
- Whether Playwright or requested packages are already present in the project or Distragent's shared tool prefix.

## 2. Choose the Right `install_tool` Source
| Need | Call |
| :--- | :--- |
| **Project library / build / test deps** (`three`, `vite`, `vitest`, `typescript`, `@playwright/test`) | `install_tool({ source: "npm_project", packages: ["three"], dev: false })` or `dev: true` for devDependencies (auto-runs `npm init -y` if needed). |
| **Reusable Node CLI / runtime across ALL projects** (`playwright-core`, `tsx`, `esbuild`, `http-server`) | `install_tool({ source: "npm_global", packages: ["playwright-core"], description: "..." })` — persists in `Distragent/data/tools/npm-tools` and is automatically added to `PATH` and `NODE_PATH`. |
| **Windows system CLI** (e.g. `Gyan.FFmpeg`, `jqlang.jq`, `Python.Python.3.12`, `Git.Git`) | `install_tool({ source: "winget", packages: ["Gyan.FFmpeg"] })` |
| **Python packages** (`pillow`, `numpy`, `scipy`) | `install_tool({ source: "pip", packages: ["pillow"] })` (if Python is missing, install `Python.Python.3.12` via `winget` first). |
| **Standalone CLI binary / GitHub release `.exe` or `.zip`** | `install_tool({ source: "url_binary", url: "https://...", binName: "tool.zip" })` — extracts into `Distragent/data/tools/` and puts `.exe` on `PATH`. |
| **Headless WebGL Browser for Playwright** | `install_tool({ source: "playwright_browser" })` — reuses local Chrome/Edge automatically without downloading 200MB unless `forceDownload: true`. |

## 3. Persist Knowledge for Future Agents
After installing a specialized tool or discovering a useful setup workflow, call `save_skill({ id, name, description, tags, content })` so future local agent runs immediately know how to use it.
