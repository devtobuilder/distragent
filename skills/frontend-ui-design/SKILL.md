---
name: Frontend UI Design & React
description: Modern React + Vite + Tailwind CSS conventions, dark-theme polish, sticky auto-scroll, and zero-error frontend builds.
tags: [react, tailwind, ui, vite, frontend]
---

# Frontend UI Design & React Playbook

## 1. Visual Polish & Layout
- Prefer clean, high-contrast dark surfaces (`#171717` sidebar/panels, `#212121` main canvas, `#2f2f2f` elevated inputs, crisp `white/[0.08]` hairlines) over cluttered borders or heavy drop shadows.
- Keep secondary metadata/trace lines understated (`text-[13px] text-[#8e8e8e]`) and collapsible by default so the primary content stays focused.
- Always implement **sticky auto-scroll** on streaming containers: auto-scroll only while within `48–80px` of bottom; pause immediately when the user scrolls up.

## 2. React State Reliability
- When async callbacks (SSE readers, timers, Web Audio recorders) update state across renders, read latest state from `useRef` to avoid stale closures.
- Never persist transient UI flags (`inProgress`, `isThinking`, `finalizing`) to disk so `Ctrl+R` reloads never leave zombie spinners.
- Always run `npm run build` (via `verify_project` or `run_cmd`) and verify 0 console/page errors in headless Playwright.
