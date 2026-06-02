# Exoplanet Visualization System — Design Plan

## Context

We want to take real entries from NASA's Exoplanet Archive (the **Planetary Systems / PS** table) and render an interactive 3D visualization of each planet plus its host star. The challenge is that the catalog gives us *physical* parameters (mass, radius, equilibrium temperature, stellar effective temperature, etc.) — not *visual* parameters (terrain color, atmosphere tint, land/sea ratio, gas-band palette). We need a layer that converts physics → visuals, then a renderer that consumes those visuals.

The deliverable is a Python data/estimation pipeline plus a C++/Vulkan renderer, communicating via a JSON parameter file. The directory `C:\MyProjects\Exoplanet` is currently empty — this is a greenfield project.

**Key decision (justified below): no ML model is used.** The mapping from PS columns to visualization parameters is fully expressible as physics-grounded rules + procedurally seeded variation. An ML model would have no ground truth to train against (no labeled "true color" for any exoplanet), so it would only re-encode the same heuristics with worse interpretability. We document where ML *could* enter later if labeled reference renders ever become available.

---

## Architecture

Four loosely coupled components:

```
┌───────────────┐     ┌──────────────────┐     ┌───────────────┐     ┌────────────────────┐
│ 1. Ingest     │ ──> │ 2. Estimator     │ ──> │ planets.json  │ ──> │ 4. Vulkan Renderer │
│ (Python)      │     │ (Python, pure fn)│     │ (parameters)  │     │ (C++)              │
│ NASA TAP API  │     │ physics + rules  │     │ schema below  │     │ ImGui live tweak   │
└───────────────┘     └──────────────────┘     └───────────────┘     └────────────────────┘
```

Python and C++ never share a process — the JSON file is the contract.

---

## Component 1 — Data ingest (Python)

**Source:** NASA Exoplanet Archive **PS** table via the TAP service.
Endpoint: `https://exoplanetarchive.ipac.caltech.edu/TAP/sync` with an ADQL query.

**Columns to pull (PS table):**

| Column | Meaning | Used for |
|---|---|---|
| `pl_name`, `hostname` | Identifiers | Seed for procedural variation, display |
| `pl_rade`, `pl_radj` | Planet radius (Earth / Jupiter units) | Size, gaseous/terrestrial classifier |
| `pl_masse`, `pl_bmasse` | Planet mass (Earth units; `b` = best) | Density, escape-velocity proxy |
| `pl_dens` | Density (g/cm³) | Direct gaseous/terrestrial signal |
| `pl_eqt` | Equilibrium temperature (K) | State of water (ice/liquid/vapor), color palette |
| `pl_insol` | Insolation flux (Earth units) | Habitable-zone check (Kopparapu bounds) |
| `pl_orbper` | Orbital period (days) | Rotation proxy (tidally locked if very short) |
| `pl_orbsmax`, `pl_orbeccen` | Orbit geometry | Future: orbital animation |
| `st_teff` | Stellar effective temp (K) | Star color via blackbody |
| `st_rad`, `st_mass`, `st_lum` | Stellar properties | Star sphere size, brightness |
| `st_spectype` | Spectral type (e.g. `G2V`) | Fallback for star color when `st_teff` is null |
| `st_met` | Stellar metallicity | Mineral-variation heuristic |
| `sy_dist` | System distance | Display only |

**Null handling:** PS has many rows per planet (one per publication). Strategy:
1. Group by `pl_name`.
2. For each numeric column, take the most-recent non-null value (or median across publications).
3. Cache as Parquet at `data/ps_cleaned.parquet`.

**Library choice:** `requests` + `pandas` (no need for `astroquery` — direct TAP query is one line of ADQL).

**Files:**
- `pipeline/ingest.py` — fetch + cache
- `pipeline/clean.py` — group/coalesce per planet

---

## Component 2 — Parameter estimator (Python)

A pure-function module that takes one cleaned planet row and returns a `VizParams` dataclass. No ML. No I/O. Easy to unit-test.

### 2.1 Gaseous vs terrestrial classification

Decision tree on radius + density (density preferred if present):

```
if pl_dens is not null:
    if pl_dens > 3.5 g/cm³        → "terrestrial"
    elif pl_dens < 1.5 g/cm³      → "gaseous"
    else                          → blend factor (smooth)
elif pl_rade is not null:
    if pl_rade < 1.6              → "terrestrial"  (Earth, super-Earth)
    elif pl_rade < 2.0            → blend          (sub-Neptune ambiguity)
    else                          → "gaseous"
else:
    → "unknown" (fall back to terrestrial with low confidence flag)
```

The "blend factor" is a 0–1 weight the shader uses to interpolate between terrestrial and gaseous surface shaders.

### 2.2 Star color from temperature

Convert `st_teff` to sRGB via the standard blackbody-to-CIE-xy-to-sRGB pipeline (Planckian locus). Implementation: closed-form polynomial approximation (Krystek 1985) — no lookup table needed, ~20 lines.

Fallback when `st_teff` is null: hardcoded table by spectral-class letter (`O B A F G K M L T Y`).

### 2.3 Atmosphere

- **Presence:** `True` if planet is gaseous, OR if terrestrial AND escape velocity ≳ 5 km/s (computed from `pl_masse`, `pl_rade`) AND `pl_eqt` < ~1500 K.
- **Color:** function of `pl_eqt` and class:
  - Cold gaseous (eqt < 200 K) → pale cyan/blue (methane absorption, Neptune-like)
  - Warm gaseous (200–600 K) → cream/tan (ammonia clouds, Jupiter-like)
  - Hot gaseous (> 1000 K) → dim red/dark (silicate clouds, hot Jupiter)
  - Terrestrial habitable → light blue with white scatter (Earth-like)
  - Terrestrial hot → orange/brown haze
- **Thickness:** scaled by escape-velocity proxy.

### 2.4 Surface (terrestrial only)

- **State of water:**
  - `pl_eqt < 273` → ice-dominated (white surface, low liquid fraction)
  - `273 ≤ pl_eqt ≤ 373` AND in HZ → liquid water possible
  - `pl_eqt > 373` → no liquid; either lava (eqt > 1000) or dry rock
- **Land/sea fraction:** seeded random from `hash(pl_name)`, biased by temperature:
  - Habitable temperate: 30–70 % water (centered on Earth's 71 %)
  - Cold: 80–100 % ice cover (frozen ocean)
  - Hot/dry: 0–10 % liquid
- **Terrain palette:** lookup by temperature regime + metallicity:
  - Higher `st_met` → broader mineral palette (more color variation across noise octaves)
  - Cold → grey/white/blue
  - Temperate → brown/green
  - Hot → red/black/orange
- **Noise scale & octaves:** fixed defaults; expose as ImGui sliders.

### 2.5 Gas giant bands

- **Band count:** function of rotation rate proxy. Tidally locked (orbital period < ~10 days) → few/no bands. Fast rotators → more bands. Default 6–10.
- **Band palette:** two colors interpolated from temperature regime (cold-cyan, warm-tan, hot-red).
- **Turbulence amplitude:** scaled by temperature (hotter = more storm activity).

### 2.6 Output schema (`planets.json`)

```json
{
  "version": 1,
  "planets": [
    {
      "name": "Kepler-22 b",
      "hostname": "Kepler-22",
      "classification": "terrestrial",
      "gaseous_blend": 0.0,
      "radius_earth": 2.4,
      "seed": 1736482910,
      "star": {
        "teff_K": 5518,
        "color_linear_rgb": [1.00, 0.93, 0.84],
        "radius_solar": 0.98,
        "luminosity_relative": 0.79,
        "spectype": "G5V"
      },
      "atmosphere": {
        "present": true,
        "color_linear_rgb": [0.42, 0.62, 0.95],
        "thickness_rel": 0.06,
        "density": 1.0
      },
      "surface": {
        "land_fraction": 0.42,
        "ice_fraction": 0.08,
        "land_color_rgb": [0.45, 0.34, 0.22],
        "land_variation": 0.35,
        "water_color_rgb": [0.10, 0.28, 0.55],
        "ice_color_rgb": [0.92, 0.95, 0.98],
        "noise_scale": 2.5,
        "noise_octaves": 5
      },
      "gas": null,
      "provenance": {
        "source": "NASA Exoplanet Archive PS",
        "fetched_at": "2026-05-22T...",
        "nulls": ["pl_dens", "st_met"]
      }
    }
  ]
}
```

When `classification == "gaseous"`, `surface` is null and `gas` is populated symmetrically.

**Files:**
- `pipeline/estimator/classify.py`
- `pipeline/estimator/colors.py` (blackbody, palette tables)
- `pipeline/estimator/atmosphere.py`
- `pipeline/estimator/surface.py`
- `pipeline/estimator/gas.py`
- `pipeline/estimator/main.py` (orchestrates, writes JSON)

---

## Component 3 — Vulkan renderer (C++)

**Build:** CMake. Dependencies via `vcpkg` or `FetchContent`:
- `vulkan-sdk` (LunarG)
- `glfw3` (window/input)
- `glm` (math)
- `imgui` + Vulkan/GLFW backends (UI)
- `nlohmann/json` (read params)
- `vk-bootstrap` (instance/device boilerplate — saves ~500 lines)
- `vma` (Vulkan Memory Allocator)

**Scenes:**
1. **Skybox** — static cubemap of a starfield (one PNG cubemap, packed as 6 images) sampled in a fullscreen tri. Alternative: procedural noise stars in fragment shader (no asset needed).
2. **Host star** — emissive sphere with bloom-friendly HDR color from `star.color_linear_rgb` × luminosity. Acts as the primary directional/point light for the planet.
3. **Planet** — UV sphere (icosphere, ~10k tris). Single material; the shader branches on `classification`:
   - **Terrestrial path** (`surface` shader):
     - 3D Simplex/Perlin noise in object space (seed from JSON)
     - Height threshold → land/water mask using `land_fraction` (find threshold so volume-fraction matches)
     - Latitude-based ice band added when `ice_fraction > 0`
     - Color blend: `mix(water_color, land_color, landMask) + ice tint`
     - `land_variation` modulates a secondary noise that perturbs land hue
   - **Gaseous path** (`gas` shader):
     - Latitude-banded sinusoid + warped noise (turbulence)
     - Color = `mix(band_a, band_b, banding)`
   - **Atmosphere shell** (separate draw, back-face, additive):
     - Analytic single-scattering approximation (O'Neil / Sebastian Lague). Inputs: `atmosphere.color`, `thickness_rel`, `density`. Sun direction from star position.

**Camera:** Orbit camera around planet (mouse drag + scroll zoom). Optional free-fly toggle.

**ImGui panel:**
- Planet selector (dropdown from `planets.json`)
- Live sliders for every viz parameter (overrides JSON values until "Reset")
- "Reload JSON" button — re-reads file without restarting, so Python pipeline edits hot-reload
- "Export current params" — write current slider state back to a JSON snippet

**Files (C++):**
- `renderer/main.cpp`
- `renderer/VulkanContext.{h,cpp}` (instance, device, swapchain)
- `renderer/Pipeline.{h,cpp}` (graphics + descriptor sets)
- `renderer/Planet.{h,cpp}` (mesh + per-frame UBO)
- `renderer/Star.{h,cpp}`
- `renderer/Skybox.{h,cpp}`
- `renderer/ParamsLoader.{h,cpp}` (JSON → GPU UBO struct)
- `renderer/UI.{h,cpp}` (ImGui panel)
- `shaders/planet_terrestrial.{vert,frag}`
- `shaders/planet_gaseous.{vert,frag}`
- `shaders/atmosphere.{vert,frag}`
- `shaders/star.{vert,frag}`
- `shaders/skybox.{vert,frag}`

---

## Component 4 — Project layout

```
C:\MyProjects\Exoplanet\
├── pipeline\                # Python
│   ├── ingest.py
│   ├── clean.py
│   ├── estimator\
│   │   ├── classify.py
│   │   ├── colors.py
│   │   ├── atmosphere.py
│   │   ├── surface.py
│   │   ├── gas.py
│   │   └── main.py
│   ├── tests\
│   │   └── test_estimator.py
│   ├── requirements.txt
│   └── data\                # cached PS Parquet + planets.json
├── renderer\                # C++ / Vulkan
│   ├── CMakeLists.txt
│   ├── src\ ...
│   ├── shaders\ ...
│   └── assets\
│       └── skybox\          # 6-face cubemap (or procedural — no asset)
├── docs\
│   └── parameter-schema.md  # JSON schema reference
└── README.md
```

---

## Why no ML (and when to revisit)

- There is no labeled "true visual appearance" for any exoplanet — they are unresolved points of light. Any model would be trained against hand-authored labels that *are* the heuristics, so the heuristics are the ground truth, not an approximation of it.
- Heuristics are interpretable, debuggable, and live-tweakable in ImGui. An MLP would be a black box.
- **Revisit ML if:** we ever build a dataset of artist-rendered reference exoplanets (e.g., NASA's "Exoplanet Travel Bureau" posters annotated with viz parameters). Then a small MLP or k-NN over PS features could learn style preferences. Until then, ML adds latency and obscurity with no fidelity gain.

---

## Verification plan

### Estimator (Python, fast feedback)
- `pytest pipeline/tests/test_estimator.py`
- Inject synthetic rows for: **Earth-analog** (`pl_rade=1.0, pl_eqt=288, st_teff=5778`), **hot Jupiter** (`pl_rade=11, pl_eqt=1500`), **cold ice giant** (`pl_rade=4, pl_eqt=70`), **lava world** (`pl_rade=1.2, pl_eqt=2000`). Assert classification + that colors lie in expected hue ranges.
- Run end-to-end on real PS data: `python -m pipeline.estimator.main` → `planets.json`. Spot-check 10 well-known planets (Kepler-22 b, TRAPPIST-1 e, HD 209458 b, 55 Cancri e, Proxima Cen b…) — values should look plausible.

### Renderer (visual)
- Build with CMake, launch, load `planets.json`.
- Confirm: skybox renders, star color tracks `st_teff`, terrestrial planet shows continents/oceans, gas giant shows bands, atmosphere shell visible at limb.
- Cycle through the 10 spot-check planets via dropdown — confirm each looks distinct and matches its category.
- Toggle every ImGui slider — no crashes, GPU values update next frame.
- "Reload JSON" — modify a color in `planets.json` by hand, hit reload, see it update.

### Integration
- Re-run Python pipeline (`ingest → clean → estimator`); renderer hot-reloads new JSON.
- Smoke-test: ~5,500 planets in PS → estimator should produce a `planets.json` under ~30 MB and complete in < 30 s on a laptop.
