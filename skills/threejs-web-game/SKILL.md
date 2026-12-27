---
name: Three.js Web Game Engineering
description: Coordinate conventions, steering signs, 60Hz physics, closed spline tracks, Web Audio SFX, and Playwright WebGL testing for 3D browser games.
tags: [threejs, webgl, physics, audio, games]
---

# Three.js Web Game Engineering Playbook

## 1. Coordinate & Steering Conventions (Critical)
- Three.js uses a **right-handed Y-up** coordinate system.
- When forward direction is `fwd = (Math.sin(heading), 0, Math.cos(heading))` and a chase camera sits behind the car looking forward:
  - `up × fwd = (Math.cos(heading), 0, -Math.sin(heading))` points **LEFT on screen**.
  - Increasing `heading` (`+steer`) turns **LEFT**; decreasing `heading` (`-steer`) turns **RIGHT**.
  - Keep `heading` strictly in **radians** everywhere; wrap angle differences with `Math.atan2(Math.sin(diff), Math.cos(diff))`.
- Never mix degrees and radians in the same integrator.

## 2. Physics & Feel
- Use a fixed 60 Hz accumulator (`FIXED_DT = 1/60`) and execute `for (let s = 0; s < SUB_STEPS; s++)` with `physDt = FIXED_DT / SUB_STEPS`.
- Always include:
  - Stationary launch (`speed = 0, vel = {0,0}, throttle = 0, brake = 0, steer = 0` until input).
  - Natural rolling/aero coast drag when `throttle === 0 && brake === 0` (snap to `0` below `0.25`).
  - Real braking down to a complete dead stop (`speed = 0, vel = {0,0}`).
  - Gentle wall graze (`speed * 0.78`) rather than instant dead-stop bouncing.

## 3. Closed Track Splines & AI Racing
- Sample `THREE.CatmullRomCurve3(pts, true)` and always wrap waypoint indices with `(idx + offset) % points.length`.
- Steer AI toward a **lookahead point** `(nearest + 5) % len` plus a per-car lateral lane offset (`-2..+2`) so rivals race cleanly side-by-side instead of single-file or hitting barriers.
- Initialize each AI car's start `heading` from `curve.getTangentAt(t)`.

## 4. Web Audio Procedural SFX
- Lazy-initialize `AudioContext` on the first user gesture (`click`/`keydown`) and guard `ctx.resume()` in `try/catch`.
- Layer 2–3 detuned oscillators (sawtooth + triangle + sub-sine) through a speed-modulated `BiquadFilterNode` (lowpass) for rich engine sound, plus filtered pink/white noise bursts for tire skid and nitro.

## 5. Serving & Verification on Windows
- NEVER use `python -m http.server` (serves `.js` as `text/plain` and breaks ES modules). Always use `node C:\Users\pickl\Distragent\server\engine\Serve-Static.cjs <port>` (or Vite dev/preview).
- Always call `verify_project` after edits to catch real WebGL/runtime `pageerror` exceptions.
