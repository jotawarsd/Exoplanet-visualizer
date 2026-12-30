# Exoplanet Viewer — Project State

> **Note:** The repository was reorganized for open-source release: the
> renderer now lives at top-level `renderer/` (was `pipeline/renderer/`),
> vendored libraries moved to `renderer/third_party/` (was `Assets/`), and
> generated data lives in top-level `data/`. The Python test suite
> (`pipeline/tests/`) was removed pending a future testing system, so the
> "30 unit tests" references below are historical. See `README.md` for the
> authoritative current layout and build steps.

Compressed session notes. Read this before resuming work in a new session to
get the current architecture, decisions, and roadmap without re-reading the
full chat.

---

## TL;DR

A renderer that takes real NASA Exoplanet Archive entries and produces a
procedural 3D visualization per planet. Two-part system:

1. **Python pipeline** (`pipeline/`): fetches the NASA PS table, converts each
   planet's physical parameters into visualization parameters, and writes
   `planets.json`. Heuristics-based, no ML.
2. **C++/Vulkan renderer** (`renderer/`): hand-rolled Win32 +
   Vulkan. Now **six graphics pipelines** sharing one render pass + descriptor
   set/layout: planet, skybox, atmosphere(+clouds), star, star-glow, text.
   Reads `planets.json` and renders the selected planet in a full scene.

Currently working: ~6,291 planets loaded; terrestrial surfaces with
fBm continents/oceans/ice + bump mapping + per-surface specular + density-
driven land color; gas giants with multi-layer band shading; procedural
twinkling starfield; lit atmosphere shell with occluding clouds; emissive
host star (color/size/distance from real params) with additive bloom glow;
orbital mouse camera; and an in-scene glyph-atlas HUD (name / host / distance).
All roadmap steps (1–10) are implemented.

---

## Architecture

```
┌───────────────┐   ┌──────────────────┐   ┌──────────────┐   ┌──────────────────┐
│ ingest.py     │ → │ clean.py         │ → │ estimator/   │ → │ planets.json     │
│ NASA TAP API  │   │ coalesce per     │   │ heuristics   │   │ ~10 MB           │
│               │   │ pl_name          │   │              │   │ 6,291 planets    │
└───────────────┘   └──────────────────┘   └──────────────┘   └────────┬─────────┘
                                                                       │ reads
                                                                       ▼
                                                              ┌──────────────────┐
                                                              │ Vk.exe           │
                                                              │ Win32 + Vulkan   │
                                                              │ 6 pipelines      │
                                                              └──────────────────┘
```

Python writes JSON, C++ reads JSON. No process sharing. Draw order per frame:
skybox → planet → atmosphere(+clouds) → star → star-glow → text.

---

## File inventory

### Python pipeline (`pipeline/`)

| File                                       | Purpose                                                   |
|--------------------------------------------|-----------------------------------------------------------|
| `ingest.py`                                | TAP query → `data/ps_raw.parquet` (39,876 rows)           |
| `clean.py`                                 | Coalesce by `pl_name`, fill density from M/R when missing |
| `estimator/classify.py`                    | Terrestrial/gaseous/unknown + smooth gaseous_blend        |
| `estimator/colors.py`                      | Tanner-Helland Teff→linear sRGB + spectral fallback table |
| `estimator/atmosphere.py`                  | Atmo presence (escape-velocity test) + Teq palette        |
| `estimator/surface.py`                     | 5 climate regimes, seeded land/ice fractions, palettes; land color shifted by `pl_dens` (iron-dark vs silicate-pale) |
| `estimator/gas.py`                         | Band palettes + rotation-driven band count + turbulence   |
| `estimator/genome.py`                      | 40-parameter terrain genome + derived equilibrium temperature |
| `estimator/clouds.py`                      | Cloud coverage/opacity/color/reflectivity from Teq condensation ladder (Gao 2021) + metallicity; coverage capped 0.8 |
| `estimator/main.py`                        | Orchestrates everything → `data/planets.json`; also exports `distance_pc` (sy_dist) and `orbit_smax_au` (pl_orbsmax) |
| `tests/test_estimator.py`                  | 30 unit tests on synthetic planets, all passing           |
| `tests/spot_check.py`                      | Prints params for 10 well-known planets                   |
| `requirements.txt`                         | pandas, pyarrow, requests, numpy, pytest                  |

### Renderer (`renderer/`)

| File                                       | Purpose                                                   |
|--------------------------------------------|-----------------------------------------------------------|
| `Vk.cpp`                                   | Main file (~5500 lines). 6 pipelines, font atlas, all CPU logic |
| `Vk.h`, `Vk.rc`                            | Win32 boilerplate                                         |
| `Params.h`, `Params.cpp`                   | Loads `planets.json` → `std::vector<PlanetParams>` (incl. clouds, distance_pc, orbit_smax_au) |
| `build.bat`                                | Cl/rc/link sequence                                       |
| `Shaders/shader.{vert,frag}`               | Planet: object-pos + eye-space lighting; all planet shading |
| `Shaders/skybox.{vert,frag}`               | Fullscreen-tri procedural starfield (Step 7), twinkle via timeSeconds |
| `Shaders/atmosphere.{vert,frag}`           | Shell: lit clouds (occluding) + scattering glow, premultiplied-alpha (Step 8 + clouds) |
| `Shaders/star.{vert,frag}`                 | Host star: emissive flat sphere at starModelMatrix (Step 6) |
| `Shaders/starGlow.{vert,frag}`             | Enlarged additive sphere = fake bloom halo around the star |
| `Shaders/text.{vert,frag}`                 | HUD: pass-through NDC quads sampling the glyph atlas (Step 10) |
| `Shaders/buildShaders.bat`                 | glslangValidator → SPIR-V (compiles all 6 shader pairs)   |
| `third_party/cJSON/cJSON.{h,c}`                 | JSON parser (single-header, public domain)                |
| `third_party/Sphere/`, `third_party/glm/`            | Pre-existing user assets                                  |

### Other

| File                | Purpose                              |
|---------------------|--------------------------------------|
| `PLAN.md`           | Original design document (do not edit by accident) |
| `STATE.md`          | This file (session-resumption notes) |
| `run_pipeline.bat`  | Convenience wrapper                  |

---

## Key decisions (with rationale, so we don't relitigate)

1. **No ML.** There's no labeled ground truth for "what does this exoplanet
   actually look like" — every exoplanet is an unresolved point of light.
   An MLP would just memorize our hand-authored heuristics with worse
   interpretability. Revisit only if we ever get a labeled reference set
   (e.g., NASA "Exoplanet Travel Bureau" posters annotated).

   For terrain variety, hand-written archetype blending was chosen over ML
   (see "Terrain genome"); the `genome` block in `planets.json` is the
   interface a model could fill later.

2. **Heuristics + procedural variation.** Each visualization parameter has
   either a direct physical mapping (Teff → blackbody color), a class-based
   rule (terrestrial+cold → icy palette), or a seeded random (land
   fraction). Per-planet seed = `hash(planet name)`, so cycling planets is
   deterministic.

3. **POD structs, fixed char arrays** in `Params.h` rather than `std::string`
   — matches the existing C-style renderer code and makes the structs
   memcpy-safe for direct UBO use.

4. **Multiple pipelines (was single).** The planet is still ONE pipeline with
   a terrestrial/gaseous branch in `shader.frag` (the original Step-5 decision
   holds for that). But Steps 6–10 each needed fixed-function state the planet
   pipeline can't share, so there are now 6 pipelines total, all sharing the
   render pass + pipeline layout + descriptor set. The recurring reason a new
   pipeline is unavoidable: **blend + depth state are baked into the pipeline
   object** (no dynamic state enabled), e.g. skybox=opaque/no-depth, atmosphere=
   premultiplied-alpha/no-write, star=opaque, star-glow=additive, text=alpha.
   The 5 aux pipelines are built in `createAuxPipelines()` and destroyed in
   `resize()`/`uninitialize()` alongside the planet pipeline.

5. **`<math.h>` is included** at the top of `Vk.cpp` (for `expf` / `fabsf`
   used by the smooth rotation).

6. **`Log.txt` is unbuffered** (`setvbuf(_IONBF)`) so crash diagnostics
   work even when the process dies mid-fprintf.

7. **In-scene text now works (Step 10).** The three overlay attempts in
   "Abandoned approaches" all failed, so text is now a glyph-atlas-on-a-quad
   pipeline (the documented fallback). The title-bar `SetWindowTextA` diagnostic
   is still active in parallel as a cross-check.

8. **Per-frame UBO update ordering (race fix).** `updateUniformBuffer()` is
   called at the TOP of `display()` (before submit), NOT after present. The
   single UBO has no double-buffering, so writing it after submit raced the
   GPU read and showed up as intermittent noise glitches under high GPU load.
   The text VB (`updateTextGeometry`) is updated in the same spot for the same
   reason. `vkDeviceWaitIdle` at frame end makes single-frame-in-flight safe.

9. **Star is the light source.** `lightPosition` is set to the star's world
   position transformed into **eye space** on the CPU (was world-space, which
   only looked right with the old identity-view camera). Light diffuse/specular
   are tinted by the star's color. So the lit hemisphere always faces the
   visible star as the orbital camera moves.

---

## What's working (the current state of the renderer)

### Python pipeline ✅
- `ingest.py`/`clean.py`/`estimator.main` runs end-to-end in <30s
- Produces 8.6 MB JSON with 6,291 planets
- 30 unit tests pass
- Spot-check of 10 well-known planets (Kepler-22 b, TRAPPIST-1 e,
  HD 209458 b, 55 Cnc e, Proxima Cen b, Kepler-186 f, WASP-12 b,
  Kepler-16 b, GJ 1214 b, K2-18 b) all return plausible parameters.

### Renderer ✅
- Loads `planets.json` at startup (`LoadPlanets` from `Params.cpp`)
- Window title shows: `SDJ - Vulkan  |  <name>  [<class>]  (idx/total)`
- In-scene HUD (top-left): `<name> [<class>]` / `Host: <hostname>` /
  `Distance: <ly>` — multi-line glyph-atlas text, refreshed per frame
- **Left/Right arrows**: cycle to previous/next planet
- **R**: hot-reload `planets.json` (re-runs LoadPlanets without restart)
- **Q/E**: spin planet around Y axis (state-polled, eased, frame-rate indep.)
- **Mouse left-drag**: orbit camera (yaw/pitch, pitch clamped ±~86°)
- **Mouse wheel**: zoom (camera distance, clamped [1.05, 20]). Replaced the
  old W/S dolly, which has been removed.
- **L**: toggle Phong lighting on/off (debug)
- **C**: toggle the atmosphere shell + clouds (UBO flag `cloudParams.z`;
  `atmosphere.frag` discards when off — no command-buffer rebuild)
- **F**: toggle fullscreen
- **ESC**: exit

### New scene elements (Steps 6–10) ✅
- **Skybox** (`skybox.*`): fullscreen triangle, 3 hashed star layers + faint
  galactic band, twinkle from `timeSeconds`. Depth test off, drawn first.
- **Atmosphere + clouds** (`atmosphere.*`): sphere shell scaled ~1.5–5% over
  the planet. **Premultiplied-alpha** blend lets ONE shell carry occluding
  clouds (alpha) AND additive limb glow (rgb, no alpha). Clouds = object-space
  fBm thresholded by `coverage`×`opacity`, lit by N·L day/night, sheen tinted
  by `cloudColor` (×`reflectivity`) + tiny white glint. coverage==0 → reduces
  exactly to the old additive-only glow. Slow cloud drift via `timeSeconds`.
- **Host star** (`star.*`): emissive flat sphere at `starModelMatrix`. World
  position = fixed direction (`STAR_WORLD_POS`) × distance derived from orbit
  (`8 + 4·log10(AU)`, clamped [4,16]; fallback ~11.7). Visual radius scaled by
  `radius_solar` (clamped [0.4,2.5]×). Star color from `st_teff`.
- **Star glow** (`starGlow.*`): enlarged (`GLOW_FACTOR`) additive sphere with
  `pow(N·V, GLOW_FALLOFF)` falloff → fake bloom. Auto-tracks star size (recovers
  scale from `starModelMatrix[0]`).
- **Text/glyph atlas**: `createFontAtlas()` bakes printable ASCII via GDI
  (Consolas, white-on-black, antialiased) → RGBA8 (white + alpha=coverage) →
  uploaded through the repurposed `createTexture(buf,w,h)`. `g_glyphs[95]`
  holds UV rects + advances. Descriptor binding 1 = combined image sampler.

### Shader features (`Shaders/shader.frag`)
- 2D Simplex `snoise(vec2)` — copied verbatim from user's smoke-effect shader
- `fbm2()` — octave-controlled fBm, normalized so output stays roughly in [-1, 1]
- `fbm3(pos, normal, ...)` — triplanar wrapper, 3× cost but seam-free spherical noise
- `seedOffset(seed)` — per-planet variation via `fract(seed*c)` hash

**Terrestrial branch:**
- Continents/oceans from fBm height threshold using `land_fraction` parameter
- Ice mask from latitude scaled by `ice_fraction`
- Land hue variation via secondary high-freq fBm (uses `land_variation`)
- **Bump-mapped normal** for land only (water/ice stay smooth)
  - Analytical gradient via 2 extra fbm3 samples along orthonormal tangent frame
  - `bumpStrength = 0.30 * landMask * (1.0 - iceMask)` so water and ice
    bypass the bump path completely
  - Object-space perturbed normal → transformed to eye-space via
    re-derived `normalMatrix`
- **Per-surface specular**:
  - Water: spec 0.80, shininess ×2.0 (sharp sun-glint, mirror-like)
  - Land: spec 0.08, shininess ×0.1 (broad matte highlight)
  - Ice: spec 0.50, shininess ×1.5 (sharp, slightly broader than water)
  - Blended by `mix(water, land, landMask)` then `mix(_, ice, iceMask)`,
    same order as albedo composition

**Gaseous branch:**
- Latitude warp via low-freq fBm (broad wavy band edges)
- Main band sin wave at `band_count` frequency
- Sub-bands (second sin at 3.5× freq, smaller amp, attenuated by turbulence)
- Storm fBm added to band signal, heavily turbulence-scaled (user tuned ×2.8)
- Smooth 1D noise along latitude → per-band-ish brightness variation
  (continuous; previously used `floor()` hash but that produced visible
  horizontal scars cutting across uniform bands — see "Abandoned approaches")
- Soft `smoothstep(-0.6, 0.6, band)` for band edges (user tuned)
- Gas giants get `surfaceSpecMult = 0` (no specular — cloud-tops are diffuse)

### UBO layout (mirrored exactly between C++ and GLSL)

```c
struct MyUniformData {
    mat4 modelMatrix, viewMatrix, projectionMatrix;
    vec4 lightAmbient, lightDiffuse, lightSpecular, lightPosition; // lightPos is EYE-space
    vec4 materialAmbient, materialDiffuse, materialSpecular;
    float materialShininess;
    uint  lKeyPressed;
    float timeSeconds;       // wall-clock since start (skybox twinkle, cloud drift)
    float _pad_after_time;   // std140 alignment to 16B before next vec4

    // Planet block (all vec4 for std140 sanity)
    vec4 surfaceLandColor;   // .xyz = RGB,  .w = land_fraction
    vec4 surfaceWaterColor;  // .xyz = RGB,  .w = ice_fraction
    vec4 surfaceIceColor;    // .xyz = RGB,  .w = land_variation
    vec4 surfaceNoise;       // .x = scale,  .y = octaves
    vec4 atmosphereColor;    // .xyz = RGB,  .w = present (0/1)
    vec4 atmosphereParams;   // .x = thickness, .y = density
    vec4 gasBandColorA;      // .xyz = darker band, .w = band_count
    vec4 gasBandColorB;      // .xyz = lighter band, .w = turbulence
    vec4 starColor;          // .xyz = RGB,  .w = luminosity_relative
    vec4 planetScalars;      // .x = gaseousBlend, .y = seed, .z = class
    mat4 starModelMatrix;    // star sphere world transform (star + glow shaders)
    vec4 cloudColor;         // .xyz = cloud RGB, .w = coverage
    vec4 cloudParams;        // .x = opacity, .y = reflectivity, .z = atmosphere on/off ('C')
};
```

`classification` is encoded as a float in `planetScalars.z`:
0 = terrestrial, 1 = gaseous, 2 = unknown. Compared with `< 0.5`,
`< 1.5` to dodge float-equality fuzz.

**Append-only rule:** new fields go at the END so shaders that don't declare
them keep identical std140 offsets. `starModelMatrix` + cloud vec4s are only
declared by the shaders that use them (star/glow/atmosphere). Buffer size is
`sizeof(MyUniformData)`, so growing the struct auto-grows the buffer + range.

---

## Terrain genome (`pipeline/estimator/genome.py`)

Every planet with a surface (terrestrial, unknown) gets 40 terrain parameters;
gas giants get `"genome": null`. No ML.

```json
"genome": {"version": 1, "archetype": "desert", "atmosphere_factor": 0.0,
           "weights": {"airless_rock": 0.0, "desert": 0.0, ...},
           "params": [40 numbers, 4 significant digits]}
```

The top-level `genome_params` list names the `params` entries. Their order is
`genome.PARAM_NAMES`, uploaded as ten vec4s:

| vec4 | x | y | z | w |
|------|---|---|---|---|
| 0 | continent_scale | continent_octaves | continent_gain | continent_lacunarity |
| 1 | warp_strength | warp_scale | ridge_strength | ridge_scale |
| 2 | ridge_sharpness | mountain_coverage | height_contrast | bump_strength |
| 3 | crater_density | crater_scale | crater_depth | crater_erosion |
| 4 | dune_strength | dune_scale | flow_direction (rad) | flow_stretch |
| 5 | crack_amount | crack_scale | crack_width | crack_emission (0..4) |
| 6 | crack_color_r | crack_color_g | crack_color_b | volcanism |
| 7 | liquid_level | liquid_type | liquid_roughness | liquid_scatter |
| 8 | liquid_deep_r | liquid_deep_g | liquid_deep_b | shoreline_width |
| 9 | ice_coverage | ice_edge_noise | snow_line | detail_strength |

- Ranges are in `genome._TABLE`; colours are linear RGB.
- `liquid_type`: 0 none, 1 water, 2 lava, 3 cold hydrocarbon (never blended).
  `liquid_level` / `ice_coverage` are derived from `surface.land_fraction` /
  `ice_fraction` (rule in the module docstring). `snow_line`: 0 = snow
  everywhere, 1 = none.
- Archetypes: airless_rock, desert, temperate, ocean, ice, lava. Weights are
  smooth in temperature, atmosphere, density, size and a seeded roll, and sum
  to 1.
- `atmosphere_factor` (0..1) is the atmosphere strength used in the weights.
  Lightly bound, strongly irradiated planets (mostly around red dwarfs) get a
  low value even when `atmosphere.present` is true; the `atmosphere` and
  `clouds` blocks are not changed. A later renderer phase is to fade them by
  this factor.
- Seed: SHA-1 of `name + ":genome"`, separate from the surface/cloud streams.

**Derived temperature.** When `pl_eqt` is missing, `equilibrium_temperature`
derives it (`255 K * S^0.25`, S from `pl_insol`, else luminosity and orbit).
All estimators use the same value. `provenance.teq_K` / `teq_source`
("measured", "derived", "default") record it; `teq_K` is null for "default",
where each estimator keeps its own fallback (the genome uses 288 K).

`estimator.main` keeps the planet order of the existing `planets.json`, because
its first entries were arranged by hand.

---

## Abandoned approaches (don't redo these)

### Per-frame GDI text overlay
Drew planet name via `GetDC + TextOut + ReleaseDC` after every
`vkQueuePresentKHR`. Result: heavy flicker. Vulkan's Mailbox present mode
runs at uncapped FPS; each present overwrites the text before it's even
fully drawn.

### Layered child window (WS_CHILD + WS_EX_LAYERED + LWA_COLORKEY)
Should have composited above Vulkan via DWM. Result: invisible. Vulkan
with `VK_PRESENT_MODE_MAILBOX_KHR` uses DXGI flip-model presentation,
which bypasses DWM redirection. Layered child windows live in the
redirection layer that Vulkan never reaches.

### Layered top-level window + ClientToScreen + WM_WINDOWPOSCHANGED
Should have composited correctly on its own DWM surface. Result: still
invisible (user couldn't see it). Either driver-specific behaviour or
the layered window was Z-ordered behind despite the explicit z-order
setting.

### What DOES work
`SetWindowTextA(ghwnd, ...)` from inside `LogCurrentPlanet`. Writes to
the window title. Reliable, zero interaction with the swapchain.

### In-scene text — IMPLEMENTED (Step 10)
The glyph-atlas-on-a-quad approach (predicted here) is now done: GDI bakes the
atlas, `createTexture` uploads it, a `text` pipeline draws alpha-blended quads
last. Adding the combined-image-sampler at **descriptor binding 1** was the
first texture-sampling in the project — it touches the shared descriptor set
layout/pool (binding 0 = UBO, binding 1 = sampler); existing shaders ignore
binding 1 safely. The text VB is a fixed-capacity (128 glyphs) persistently-
mapped buffer; the command buffer always draws `TEXT_MAX_VERTS` and unused
glyphs are written as degenerate (zero) verts, so per-planet text changes need
no command-buffer rebuild. `updateTextGeometry` handles `\n` for multi-line.

---

## Per-planet brightness variation in gas branch
The original floor-based per-band hash created horizontal scars cutting
through uniform bands because the `floor()` step boundary (at unwarped
latitude) didn't align with the visible band boundary (at warped lat).
Replaced with smooth 1D `snoise` along latitude at frequency `bandCount`.
Each belt still gets its own brightness character, transitions are
smooth.

---

## Tunable knobs (where to find them when you want to fiddle)

### Python estimator (`pipeline/estimator/`)
- **`surface.py`**: `_LAND_BASE`/`_WATER_BASE`/`_ICE_BASE` palettes (5 regimes);
  `_land_sea_fraction` ratio bands; `_DENSE_ANCHOR`/`_LIGHT_ANCHOR` for the
  `pl_dens` land-color shift
- **`gas.py`**: `_BAND_A`, `_BAND_B` palette stops; band-count thresholds
- **`atmosphere.py`**: palettes + presence rule (escape vel ≥ 0.4 Earth +
  Teq < 1500 K)
- **`clouds.py`**: `_CLOUD_TABLE` (color/refl/coverage/opacity per Teq regime);
  Teq cutoffs `_T_ICE/_WATER/_HAZE/_SALT`; gaseous ×1.3 coverage; high-T clearing
  >1500 K; metallicity opacity factor; coverage capped at 0.8 (user-tuned)
- **`classify.py`**: density / radius thresholds (1.5/3.5 g/cm³, 1.6/2.0 R⊕)

### Vk.cpp
- `g_planetsJsonPath = "../data/planets.json"`
- `PLANET_ROT_RATE`, `PLANET_ROT_SMOOTHING` — Q/E spin
- Orbital camera: `CAM_MIN_DIST`/`CAM_MAX_DIST` (1.05/20), `CAM_ORBIT_SENS`,
  `CAM_ZOOM_STEP`, `CAM_PITCH_LIMIT`
- Host star: `STAR_WORLD_POS` (direction reference), `STAR_RADIUS`; the
  AU→scene-distance map `8 + 4·log10(au)` clamped [4,16] in `updateUniformBuffer`;
  `radius_solar` clamp [0.4,2.5]
- `updateUniformBuffer()` — material defaults, light/star placement, cloud + time
  fields

### Shader (`atmosphere.frag`) — clouds + glow
- cloud `cloudAlpha` uses `coverage * 0.7` and `* opacity` (user-tuned scale)
- cloud lighting: `cloudTint * (0.88*diff)` (no ambient, user removed it so the
  night side is dark) + `cloudTint*spec` (hue-preserving sheen) + tiny white glint
- glow: `fres^2.5 * sunFac * density * (1+thickness*6) * 0.3` (user-tuned 0.3)

### Shaders (`star*.{vert,frag}`)
- `GLOW_FACTOR` (starGlow.vert, ~1.5) — halo radius; `GLOW_FALLOFF`/`GLOW_BOOST`
  (starGlow.frag) — edge tightness / brightness

### Shader (`shader.frag`)
**Terrestrial branch:**
- `landThreshold ± 0.05` — coastline softness
- `0.30 * landMask * (1.0 - iceMask)` — bump amplitude
- `bumpEps = 0.012` — bump detail scale
- `SPEC_WATER / LAND / ICE`, `SHIN_WATER / LAND / ICE` — per-surface
  highlight character
- `landVariation * 0.5 * hueNoise` — terrain hue diversity

**Gas branch:**
- `* turbulence * 0.1` — warp amplitude (user tuned low)
- `* turbulence * 2.8` — storm amplitude (user tuned high)
- `smoothstep(-0.6, 0.6, band)` — band edge softness (user tuned wide)
- `0.40 * (1.0 - 0.6 * turbulence)` — sub-band amplitude
- `0.18 * bright` — brightness modulation range [0.82, 1.18]

---

## Roadmap (from PLAN.md, with completion markers)

| Step | Description                                  | Status        |
|------|----------------------------------------------|---------------|
| 1    | cJSON + Params.{h,cpp} + standalone test     | ✅ done       |
| 2    | Wire LoadPlanets into Vk.cpp + navigation    | ✅ done       |
| 3    | Extend UBO with planet params                | ✅ done       |
| 4    | Terrestrial fBm + land/water/ice composition | ✅ done       |
| 5    | Gaseous banded shading                       | ✅ done       |
| 5+   | Sub-bands + per-band brightness variation    | ✅ done       |
| 5+   | Bump mapping (land only) + per-surface spec  | ✅ done       |
| 5+   | Smooth Q/E rotation                          | ✅ done       |
| 6    | Host star draw (emissive sphere) + star-colored light | ✅ done  |
| 6+   | Additive bloom glow halo around the star     | ✅ done       |
| 7    | Procedural starfield skybox                  | ✅ done       |
| 8    | Atmosphere shell (Fresnel single-scatter approx) | ✅ done    |
| 8+   | Clouds folded into the atmosphere shell (premultiplied alpha) | ✅ done |
| 9    | Orbit camera (mouse drag + wheel zoom)       | ✅ done       |
| 10   | In-scene text via glyph atlas (name/host/distance) | ✅ done  |

**All roadmap steps complete.** Extra params plumbed this session: `pl_dens`
→ surface land color; `sy_dist` → `distance_pc` (HUD, light-years); `pl_orbsmax`
→ `orbit_smax_au` (star scene distance); cloud block.

### Possible next directions (not yet started)
- **True HDR bloom** (offscreen target + bright-pass + Gaussian blur) if the
  fake additive star glow isn't enough — needs new render-target infra.
- **`normalMatrix` hoist** out of `shader.frag` (currently a per-fragment
  `transpose(inverse())` in the bump path) — cheapest perf win when zoomed in.
- **`st_age`-based land oxidation** for more terrestrial color variety.
- Cloud-coverage tuning for gas giants (they can over-haze the bands).

---

## Build & run reference

### Python pipeline (one-time / when refreshing data)
```bat
cd C:\MyProjects\Exoplanet
python -m pipeline.ingest             # NASA TAP -> ps_raw.parquet
python -m pipeline.clean              # coalesce -> ps_cleaned.parquet
python -m pipeline.estimator.main     # estimate -> planets.json
python -m pytest pipeline/tests       # 30 tests
python -m pipeline.tests.spot_check   # eyeball known planets
```

### Renderer
```bat
cd C:\MyProjects\Exoplanet\pipeline\renderer\Shaders
buildShaders.bat                      # compiles all 6 shader pairs -> ../*.spv
cd ..
build.bat                             # cl.exe -> rc.exe -> link.exe -> Vk.exe
```

Rule of thumb: edit a `.vert`/`.frag` → run `buildShaders.bat` (SPV is loaded
at runtime, no C++ rebuild needed). Edit `Vk.cpp`/`Params.*` → run `build.bat`.
Edit the estimator → re-run `python -m pipeline.estimator.main`, then press `R`
in the app to hot-reload (or relaunch).

`build.bat` already cleans `.obj` / `.res` / `.exe` between builds. Auto-launches
`Vk.exe` at the end. Requires VS dev cmd prompt environment (for cl.exe + rc.exe
on PATH).

### Common runtime issues
- **Vk.exe exits immediately**: check `Log.txt` for the last "initialize:
  step Failed" line. `setvbuf(_IONBF)` ensures the log captures the failing
  step. The most common failure mode is `LoadPlanets()` failing because
  `../data/planets.json` doesn't exist — re-run the Python pipeline.
- **Black screen with no crash**: probably the shader compilation failed
  silently or the planet is back-faced. Check the SPV files exist in
  `renderer/`.
- **Crash mid-init**: search `Log.txt` for the last successful step name.
  Pre-2025-06 crashes were often missing-`return` bugs returning garbage
  `VkResult` codes from helper functions.

---

## Notes on the user's setup

- Windows 11 (DWM compositor active)
- NVIDIA RTX 3060 Laptop GPU
- Vulkan SDK at `C:\VulkanSDK\Vulkan`
- Build via `cl.exe` from a VS Developer Command Prompt
- User has prior Vulkan/OpenGL experience (existing ARTR coursework
  in `C:\MyProjects\ARTR_Experiments\`)
- Code style: C-leaning C++, hand-rolled, minimal STL, explicit lifetimes
- Existing `third_party/Sphere/Sphere.lib` provides the sphere mesh (382
  vertices, 760 triangles)
- Original window class title: "SDJ - Vulkan"
