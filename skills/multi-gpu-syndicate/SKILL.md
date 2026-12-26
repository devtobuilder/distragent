---
name: Multi-GPU Syndicate Orchestration
description: How to decompose large projects across Main (RTX 3080), Dell (RTX 2070), and Laptop (RTX 2070 Max-Q + Vision) with disjoint files and zero conflicts.
tags: [syndicate, multi-gpu, delegation, architecture]
---

# Multi-GPU Syndicate Orchestration Playbook

## 1. Cluster Hardware Roles
- **Main (`main`, RTX 3080 10 GB)**: Fastest GPU — assign core systems, physics, state engines, architecture, or complex multi-function modules.
- **Dell (`dell`, RTX 2070 8 GB)**: Fast direct responder — assign AI/logic modules, refactors, API handlers, and surgical fixes.
- **Laptop (`laptop`, RTX 2070 Max-Q 8 GB + VLM Vision)**: Assign audio/UI/research modules AND visual QA (`vision_inspect`) on screenshots.

## 2. Disjoint File Ownership Rule (Zero Conflicts)
- Before dispatching parallel `delegate_node` calls, inspect the Repo Map and assign **strictly disjoint `files` arrays** to each GPU (never assign the same file to two parallel nodes).
- State exact shared interface/export names in every worker's prompt (e.g. `"Export updateAIState(car, trackData, dt); trackData has trackCenterpoints, halfWidth, boostPads"`).
- Keep each `delegate_node` prompt crisp (3–6 sentences, concrete acceptance criteria) so JSON arguments stay compact and fast.

## 3. Big Project Workflow (Whole Apps / Games)
1. **Plan & Contract**: Identify 3 clean modules with clear boundaries.
2. **Parallel Fan-Out**: Dispatch `main`, `dell`, and `laptop` simultaneously via `delegate_node` (or `dispatch_swarm` for worktree-isolated multi-file features).
3. **Auto-Heal + Post-Run Verification**: Let workers finish; Distragent automatically runs syntax checks, Auto-Heals transient/turn-limit failures, and runs `verify_project` in the final wrap-up.
4. **Follow-Up QA**: If `verify_project` reports any runtime error, dispatch a focused fix card to the owning node with the exact stack trace.
