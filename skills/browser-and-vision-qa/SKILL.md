---
name: Browser & Vision Visual QA
description: Drive headless Chromium via Playwright tools and audit rendered UI/3D screenshots with Laptop's local VLM Vision GPU.
tags: [playwright, browser, vision, qa, screenshots]
---

# Browser & Vision Visual QA Playbook

## 1. End-to-End Live Inspection Workflow
1. Ensure the target local server is running (e.g. `node serve.cjs 8080` or `http://127.0.0.1:18000`).
2. Call `browser_open({ url })` to open the live page in headless Chromium/Edge.
3. Call `browser_snapshot()` to inspect the accessibility tree, visible buttons, inputs, and any console/page errors.
4. Interact using `browser_act({ action: "click" | "fill" | "press" | "wait", ... })` (e.g. click Start Race, press keys, fill forms).
5. Capture a visual screenshot with `browser_screenshot({ filename: "qa-check.png" })`.
6. Pass the saved screenshot path to `vision_inspect({ imagePath, prompt: "Audit for layout overlap, clipped text, black/empty viewport, or visual glitches." })` to get a real visual audit from Laptop's local Qwen3.5-4B VLM.
7. Always call `browser_close()` when finished to free browser resources cleanly.
