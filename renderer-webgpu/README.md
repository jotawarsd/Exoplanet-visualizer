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
| T | Show / hide the GPU time of the scene and post passes (bottom left) |
| Esc | Release the WebGPU resources and stop rendering |

## Rendering passes

The canvas is rendered at device resolution (`devicePixelRatio`, at most `MAX_PIXEL_RATIO` = 2).

1. **Scene pass.** Skybox, planet, atmosphere, star and glow are drawn in linear HDR into a 4x MSAA
   `rgba16float` target with a 4x MSAA depth buffer, and resolved to a single sample `rgba16float` texture.
2. **Post pass.** A fullscreen triangle reads that texture and writes the canvas: exposure, ACES filmic tone
   curve (Narkowicz fit), sRGB encoding and a dither of half an 8 bit step. The HUD text is drawn on top,
   after tone mapping, so it keeps its colour and sharpness.

The exposure is `EXPOSURE_EV` at the top of `Canvas.js`, in stops (the scene is multiplied by 2^EV).

**GPU timing (T)** needs the optional `timestamp-query` feature; without it the readout says that timing is
not available and everything else works as usual. Browsers round the timestamps (Chrome to 0.1 ms by
default), and the readout is smoothed over several frames.

The uniform struct `MyUniformData` is defined once, in `MY_UNIFORM_FIELDS`; the WGSL text and the offsets
used on the CPU are both built from that list.

## Terrain of solid planets

Terrestrial and "unknown" planets are drawn from the `genome` block of `planets.json` (40 parameters,
`GENOME_PARAM_NAMES`, uploaded as `genome0`..`genome9`; `genomeExtra.x` is `atmosphere_factor`, not used
yet). A planet without a genome gets `GENOME_DEFAULTS`, with liquid and ice taken from its `surface` block.
Noise offsets are hashed from the integer seed on the CPU (`seedToOffset`). Gas giants are drawn as before.

**Bake, once per planet** (`updateTerrain`, compute shaders, submitted before the frame that needs it):

1. Height and masks in 3D gradient noise on the unit sphere: domain warped continents, ridged mountains,
   craters (3D cells, five sizes), dunes along a flow axis, tint noise.
2. A solid angle weighted histogram of the heights gives the sea level which covers `liquid_level` of the
   surface; a second one gives the threshold at which ice covers `ice_coverage`. All on the GPU.
3. Normals from central differences (a one texel border around each face keeps the edges seamless), then
   the mip chains.

| Resource | Contents |
|---|---|
| `texture_terrainNormal`, rgba16float cube | xyz = object space normal, w = height: 0 at sea level, in units of the planet's height range |
| `texture_terrainMask`, rgba16float cube | x = mountain ridge, y = crater (- floor, + rim and ejecta), z = dune sand, w = tint noise |
| `buffer_terrainLevels` | x = low, y = sea level, z = high, w = ice threshold |

Each cube has `TERRAIN_FACE_SIZE` (1024) texels per face side and a full mip chain (64 MiB each); the
height work buffer takes 48 MiB and the detail tiles 11 MiB.

**Shading, per frame:** the two cube maps, fine coast noise, detail from `DETAIL_LAYERS` (16) Wang corner
tiles of `DETAIL_SIZE` (256) texels generated at startup and projected along the three axes
(`DETAIL_TILES` per planet radius), land colour from height, slope and masks, ice by latitude, noise and
altitude (`iceField`, shared with the bake), and GGX specular with specular anti-aliasing. Detail fades out
as it gets smaller than a pixel. Liquids are still flat colours (lava glows a little), and the genome's crack
parameters are not drawn yet; a further cube map for those belongs in the final bake pass.

The host star's light is white balanced: only `STAR_LIGHT_TINT` (0.35) of the star's tint reaches the
lighting. The visible star keeps its colour.

## Files

| File | Contents |
|---|---|
| `Canvas.html` | Page with a canvas that fills the browser window; loads the scripts below |
| `Canvas.js` | Everything else: planet data loader, shaders, pipelines, rendering, input |
| `Sphere.js` | `makeIndexedSphere()`, which builds the sphere mesh, and the generator from the ARTR series |
| `Mesh.js` | Mesh helper of the ARTR generator (unmodified, no longer used by the renderer) |
| `gl_matrix_min.js` | gl-matrix 2.3.2 |
| `PLAN.md` | Migration plan and design decisions |

## Known differences from the Vulkan renderer

- The scene is rendered in HDR with MSAA and tone mapped (see above), whereas the Vulkan renderer writes
  its linear values to the screen as they are. The picture is therefore brighter.
- The sphere mesh comes from `Sphere.js` instead of `Sphere.dll`. It has the same radius but a different,
  finer tessellation (256 x 128, poles on Z). Shading is procedural in object space, so only the triangle pattern differs.
- The HUD font atlas is drawn with the browser's 2D canvas instead of GDI. Glyph metrics, cell size and
  antialiasing differ slightly, and Consolas falls back to another monospace font where it is not installed.
  Characters outside ASCII 32..126 count once per UTF-16 unit rather than once per UTF-8 byte.
- Esc cannot close the browser tab (most browsers ignore `window.close()` here); it releases the GPU
  resources and rendering stops. Reload the page to start again.
- Each wheel event zooms one step, so a touchpad that sends many small wheel events zooms faster than a mouse wheel.
