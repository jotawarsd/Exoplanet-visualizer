# Exoplanet Viewer

A procedural 3D visualizer for real exoplanets. It takes physical parameters
from the [NASA Exoplanet Archive](https://exoplanetarchive.ipac.caltech.edu/)
and renders a plausible, per-planet 3D scene — terrestrial worlds with
continents/oceans/ice, gas giants with banded cloud tops, lit atmospheres,
a host star, and a procedural starfield.

There is **no machine learning** involved. Every exoplanet is an unresolved
point of light, so there is no ground truth for "what it looks like." Instead,
each visual is derived from physics-based heuristics (e.g. blackbody color from
stellar temperature, climate regime from equilibrium temperature) plus seeded
procedural variation, so cycling between planets is deterministic.

> Built and tested on Windows 11 with an NVIDIA RTX 3060. The renderer is a
> hand-rolled Win32 + Vulkan application and is Windows-only.

## How it works

The project has two independent halves. The Python pipeline produces a
`planets.json` data file; the C++/Vulkan renderer reads it. There is no shared
process or runtime coupling between them.

```
┌──────────────┐   ┌──────────────┐   ┌──────────────┐   ┌──────────────────┐
│ ingest.py    │ → │ clean.py     │ → │ estimator/   │ → │ data/planets.json│
│ NASA TAP API │   │ coalesce per │   │ heuristics   │   │ (~10 MB,         │
│              │   │ planet name  │   │              │   │  ~6,300 planets) │
└──────────────┘   └──────────────┘   └──────────────┘   └────────┬─────────┘
                                                                   │ reads
                                                                   ▼
                                                          ┌──────────────────┐
                                                          │ renderer (Vk.exe)│
                                                          │ Win32 + Vulkan   │
                                                          └──────────────────┘
```

## Repository layout

```
.
├── pipeline/             # Python: NASA data -> visualization parameters
│   ├── ingest.py         #   fetch the NASA PS table via the TAP API
│   ├── clean.py          #   coalesce rows per planet, fill missing density
│   └── estimator/        #   heuristics: class, color, atmosphere, surface, gas, clouds
├── renderer/             # C++/Vulkan renderer (Windows)
│   ├── Vk.cpp            #   main application (windowing, Vulkan, all CPU logic)
│   ├── Params.{h,cpp}    #   loads planets.json into POD structs
│   ├── Shaders/          #   GLSL sources + buildShaders.bat (-> SPIR-V)
│   ├── build.bat         #   compile + link + run
│   └── third_party/      #   vendored deps: glm, cJSON, Sphere
├── data/                 # planets.json (committed); .parquet intermediates (generated)
├── docs/                 # PLAN.md (design doc), STATE.md (development notes)
├── requirements.txt      # Python dependencies
└── run_pipeline.bat      # convenience wrapper to regenerate data/planets.json
```

`data/planets.json` is committed, so you can build and run the renderer
**without** setting up Python at all.

## Prerequisites

**Renderer (required to run the viewer):**
- Windows 10/11
- [Vulkan SDK](https://vulkan.lunarg.com/) — the installer sets the
  `VULKAN_SDK` environment variable, which `build.bat` uses. (If it is unset,
  `build.bat` falls back to `C:\VulkanSDK\Vulkan`.)
- Visual Studio Build Tools (`cl.exe`, `rc.exe`, `link.exe`). Run the build
  from a **Developer Command Prompt for VS** so these are on `PATH`.
- `glslangValidator` (ships with the Vulkan SDK) for compiling shaders.
- A GPU + driver supporting Vulkan.

**Pipeline (only needed to regenerate the data):**
- Python 3.10+
- `pip install -r requirements.txt`

## Build & run the renderer

From a Visual Studio Developer Command Prompt:

```bat
cd renderer\Shaders
buildShaders.bat          :: compiles all shader pairs -> renderer\*.spv
cd ..
build.bat                 :: cl -> rc -> link -> Vk.exe, then launches it
```

Rule of thumb:
- Edit a `.vert` / `.frag` → re-run `buildShaders.bat` (SPIR-V is loaded at
  runtime, no C++ rebuild needed).
- Edit `Vk.cpp` / `Params.*` → re-run `build.bat`.

> **Sphere.dll:** the renderer links against a small vendored library that
> provides the sphere mesh. `build.bat` copies `third_party\Sphere\Sphere.dll`
> next to `Vk.exe` automatically. If you launch `Vk.exe` some other way, make
> sure the DLL is alongside it, on your `PATH`, or in a system directory.

### Controls

| Input              | Action                                            |
|--------------------|---------------------------------------------------|
| Left / Right arrow | Previous / next planet                            |
| Mouse left-drag    | Orbit the camera                                  |
| Mouse wheel        | Zoom in / out                                     |
| Q / E              | Spin the planet around its axis                   |
| C                  | Toggle the atmosphere shell + clouds              |
| L                  | Toggle Phong lighting (debug)                     |
| R                  | Hot-reload `data/planets.json`                    |
| F                  | Toggle fullscreen                                 |
| Esc                | Exit                                              |

The current planet's name, host star, and distance are shown as an in-scene
HUD (top-left) and in the window title bar.

## Regenerating the data (optional)

The repo ships a prebuilt `data/planets.json`. To refresh it from the live
NASA archive:

```bat
pip install -r requirements.txt
python -m pipeline.ingest          :: NASA TAP  -> data\ps_raw.parquet
python -m pipeline.clean           :: coalesce  -> data\ps_cleaned.parquet
python -m pipeline.estimator.main  :: estimate  -> data\planets.json
```

or just run `run_pipeline.bat`. Then press `R` in the running viewer to
hot-reload, or relaunch it. The `.parquet` intermediates are not committed.

## Third-party components

The `renderer/third_party/` directory vendors the following, so the project
builds with no extra downloads. Each retains its own license:

- **[glm](https://github.com/g-truc/glm)** — header-only math library (MIT / The Happy Bunny License).
- **[cJSON](https://github.com/DaveGamble/cJSON)** — JSON parser (MIT).
- **Sphere** (`Sphere.h` / `Sphere.lib` / `Sphere.dll`) — a course-provided
  library supplying the unit-sphere mesh. See
  `renderer/third_party/Sphere/How To Use Sphere DLL.txt`.

Planetary data is from the NASA Exoplanet Archive, operated by Caltech under
contract with NASA.

## License

See `LICENSE`.
