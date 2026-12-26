---
name: Debugging & Verification
description: Scientific root-cause debugging loop, Windows cmd.exe safety, git diff checks, and mandatory runtime verification before finishing.
tags: [debugging, testing, git, windows]
---

# Debugging & Verification Playbook

## 1. Scientific Debugging Loop
1. **Reproduce First**: Call `verify_project` or run the failing command/test before editing so you have the exact file, line number, and stack trace.
2. **Read Context**: Batch `read_file` and `search_text` calls in parallel (1–2 turns max) to confirm exact variable names, exports, and units.
3. **Minimal Surgical Fix**: Patch only the root cause with `patch_file` / `edit_file` (never rewrite working unrelated code).
4. **Check Diff**: Use `git_diff` if unsure what changed.
5. **Prove the Fix**: Re-run `verify_project` (or `node --check` + targeted test) and confirm **0 errors** before concluding.

## 2. Windows Environment Rules
- `run_cmd` executes under **Windows `cmd.exe`**, NOT bash!
- NEVER run `ls`, `cat`, `rm -rf`, `grep`, or `sed` — use the native `list_files`, `read_file`, `search_text`, and `patch_file` tools instead.
- `node`, `npm`, `git`, `rg` (ripgrep), `fd`, and `ruff` are pre-installed on `PATH`.
- Never use `python -m http.server` for ES module apps on Windows.
