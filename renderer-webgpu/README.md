# Exoplanet renderer (WebGPU)

A browser port of the Vulkan renderer in `renderer\` (`Vk.cpp` and its GLSL shaders). It draws one
exoplanet from `data\planets.json` with a procedural surface or gas bands, an atmosphere and cloud shell,
its host star with a glow, a procedural starfield and a text HUD. The code follows the style of the
ARTR WebGPU series: one `Canvas.js`, WGSL embedded as strings, no modules or build step.

## How to run

The page loads `../data/planets.json` with `fetch`, so it must be served over HTTP (`file://` will not work).
From `C:\MyProjects\Exoplanet`:

```
python -m http.server 8000
```

Then open http://localhost:8000/renderer-webgpu/Canvas.html in a browser with WebGPU enabled
(a recent Chrome or Edge, for example).

## Controls

| Input | Action |
|---|---|
| Left / Right arrow | Previous / next planet |
| Left mouse drag | Orbit the camera |
| Mouse wheel | Zoom in / out |
| Q / E (hold) | Spin the planet one way / the other |
| L | Toggle lighting |
| C | Toggle the atmosphere and clouds |
| R | Reload `planets.json` (keeps the old data if the reload fails) |
| F | Toggle fullscreen |
| Esc | Release the WebGPU resources and stop rendering |

## Files

| File | Contents |
|---|---|
| `Canvas.html` | Page with a canvas that fills the browser window; loads the scripts below |
| `Canvas.js` | Everything else: planet data loader, shaders, pipelines, rendering, input |
| `Mesh.js`, `Sphere.js` | Sphere mesh generator from the ARTR series (unmodified) |
| `gl_matrix_min.js` | gl-matrix 2.3.2 |
| `PLAN.md` | Migration plan and design decisions |

## Known differences from the Vulkan renderer

- The sphere mesh comes from `Sphere.js` instead of `Sphere.dll`. It has the same radius but a different
  tessellation (its poles lie on Z). Shading is procedural in object space, so only the triangle pattern differs.
- The HUD font atlas is drawn with the browser's 2D canvas instead of GDI. Glyph metrics, cell size and
  antialiasing differ slightly, and Consolas falls back to another monospace font where it is not installed.
  Characters outside ASCII 32..126 count once per UTF-16 unit rather than once per UTF-8 byte.
- Esc cannot close the browser tab (most browsers ignore `window.close()` here); it releases the GPU
  resources and rendering stops. Reload the page to start again.
- Each wheel event zooms one step, so a touchpad that sends many small wheel events zooms faster than a mouse wheel.
