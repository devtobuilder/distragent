---
name: Audio, SFX & Voice Asset Creation
description: Synthesize .wav game SFX (engine, nitro, skid, impacts, chimes), generate neural Kokoro-82M character/announcer voice lines, and wire dynamic Web Audio mixing.
tags: [audio, sfx, tts, voice, gamedev, webaudio]
---

# Audio, SFX & Voice Asset Creation Playbook

## 1. Generating Local `.wav` Assets
- **Game Sound Effects (`generate_sfx_wav`)**: ALWAYS use `generate_sfx_wav` (never hand-write RIFF/WAV binary headers in Node/Python scripts!). It generates valid 24 kHz 16-bit PCM `.wav` assets with a guaranteed smooth fade-to-zero ending (`fadeOutSec`, `fadeInSec`, `decay`, `volume`, `durationSec`, `freqStart`, `freqEnd`) for `engine_loop`, `nitro_boost`, `tire_skid`, `countdown_beep`, `countdown_go`, `ui_click`, `pickup_chime`, `crash_impact`, `laser`, `explosion`, and `victory_fanfare`.
- **Announcer & NPC Voiceovers (`generate_voice_asset`)**: Generate studio-quality neural spoken `.wav` lines on Laptop's RTX 2070 CUDA Kokoro-82M engine (`am_michael` / `am_fenrir` for race announcers, `af_heart` / `af_bella` / `bf_emma` for co-drivers & UI guides).

## 2. Dynamic Game Audio Wiring
- Load `.wav` assets once via `fetch` → `audioCtx.decodeAudioData()` and trigger overlapping one-shots via lightweight `AudioBufferSourceNode`s.
- For continuous engine loops, modulate `source.playbackRate.setTargetAtTime(0.75 + speedRatio * 1.4, now, 0.05)` alongside a `BiquadFilterNode` lowpass sweep so the engine rises smoothly through RPM gears.
- Always guard `AudioContext` creation/resume behind the first user interaction and clean up loops on race end / mute.
