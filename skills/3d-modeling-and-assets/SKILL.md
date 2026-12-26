---
name: 3D Modeling & Game Assets (glTF/GLB)
description: Build real binary .glb 3D game models (vehicles, props, terrain, architecture) using generate_3d_glb, low-poly proportions, PBR materials, and Three.js loading.
tags: [3d, modeling, glb, gltf, gamedev, threejs]
---

# 3D Modeling & Game Assets Playbook

## 1. Generating Real `.glb` Models Locally
- Use `generate_3d_glb` to emit genuine glTF 2.0 binary `.glb` files directly into `assets/models/*.glb`.
- **Built-in presets** for rapid prototyping: `sports_car`, `pine_tree`, `lowpoly_rock`, `arch_gate`, `grandstand`, `crate`, `trophy`.
- **Custom Parametric Modeling** (`parts` array): Build ANY custom low-poly asset by composing `box`, `cylinder`, `cone`, `sphere`, and `wedge` primitives with `pos: [x,y,z]`, `rot: [rx,ry,rz]` (radians), `scale: [sx,sy,sz]`, hex `color`, `metallic`, and `roughness`.

## 2. Low-Poly Game Proportions & Pivot Rules
- Always place the model's base flush on `y = 0` (bottom of wheels / trunk / foundation at `y = 0`) so spawning on terrain never sinks or floats.
- Face vehicles and characters forward along **`+Z`** so Three.js `rotation.y = heading` aligns with `forward = (Math.sin(h), 0, Math.cos(h))`.
- Use distinct PBR material contrast:
  - Car paint: `metallic: 0.45, roughness: 0.28`
  - Glass/cockpit: `color: '#1b263b', metallic: 0.75, roughness: 0.12`
  - Tires/asphalt: `metallic: 0.0, roughness: 0.88`
  - Chrome/gold: `metallic: 0.9, roughness: 0.18`

## 3. Performance Best Practices
- For repeated trackside props (trees, lampposts, barriers), use `THREE.InstancedMesh` or clone loaded glTF meshes sharing geometry/materials.
- Always inspect generated scenes with `browser_screenshot` + `vision_inspect` to verify scale, orientation, and lighting.
