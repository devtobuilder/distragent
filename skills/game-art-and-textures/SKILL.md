---
name: Game Art, Textures & Visual Polish
description: Generate seamless tileable PNG game textures (asphalt, grass, carbon fiber, neon grid, checker, brick, wood, sky gradients) and coordinate lighting & HUD contrast.
tags: [art, textures, png, lighting, gamedev, ui]
---

# Game Art, Textures & Visual Polish Playbook

## 1. Local Tileable Texture Generation
- Use `generate_texture_png` to create instant, seamless tileable `.png` textures (`asphalt_road`, `grass_terrain`, `checker_flag`, `neon_grid`, `carbon_fiber`, `brick_wall`, `wood_planks`, `sky_gradient`) at `64–1024 px` with custom `primaryColor` and `accentColor`.
- In Three.js, enable tiling with:
  ```js
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1, 24);
  tex.colorSpace = THREE.SRGBColorSpace;
  ```

## 2. Lighting & Readability
- Pair a `HemisphereLight` (sky + warm ground bounce) with a directional sun light and subtle atmospheric `THREE.FogExp2` for depth separation.
- Keep HUD overlays transparent (`background: transparent; pointer-events: none`), anchored cleanly in the 4 screen corners with high-contrast typography so the 3D center viewport stays unobstructed.
- Visually audit changes with `browser_screenshot` + `vision_inspect`.
