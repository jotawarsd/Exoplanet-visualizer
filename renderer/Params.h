//-----------------------------------------------------------------------------
// Params.h
//
// Plain-old-data structs mirroring the schema of pipeline/data/planets.json
// (produced by the Python estimator). Designed for the Vulkan renderer to
// consume.
//
// Design notes:
//   * Structs are POD: no constructors, no STL inside, fixed-size char arrays
//     for strings. This keeps them safe to memcpy into UBOs later and aligns
//     with the C-style rest of the renderer.
//   * Fields that may be JSON-null are stored as NaN (for floats) so the
//     renderer can detect "missing" with std::isnan().
//   * Sub-objects "surface" and "gas" can each be JSON-null (terrestrial vs
//     gaseous). Use the has_surface / has_gas flags rather than checking
//     classification, because "unknown" planets carry BOTH sub-objects as a
//     fallback (per the estimator's contract).
//
// Usage:
//     std::vector<PlanetParams> planets;
//     if (!LoadPlanets("../data/planets.json", planets)) { ... }
//-----------------------------------------------------------------------------

#pragma once

#include <vector>

//-----------------------------------------------------------------------------
// Maximum string sizes. Sized with comfortable headroom over the longest
// planet/host/spectype string we've observed in the PS table.
//-----------------------------------------------------------------------------
#define PARAMS_NAME_MAX        96
#define PARAMS_HOSTNAME_MAX    96
#define PARAMS_SPECTYPE_MAX    32


//-----------------------------------------------------------------------------
// Classification of the planet body.
//   Terrestrial -- rocky / icy surface, render via surface shader
//   Gaseous     -- gas giant, render via banded gas shader
//   Unknown     -- estimator couldn't decide (no radius and no density);
//                  both surface and gas sub-blocks are populated as
//                  fallbacks, renderer picks one (recommend terrestrial).
//-----------------------------------------------------------------------------
enum class PlanetClass : int
{
    Terrestrial = 0,
    Gaseous     = 1,
    Unknown     = 2
};


//-----------------------------------------------------------------------------
// Host-star block.
//-----------------------------------------------------------------------------
struct StarParams
{
    float teff_K;                       // Effective temperature (K). NaN if missing.
    float color_linear_rgb[3];          // Always populated (estimator falls back to Sun).
    float radius_solar;                 // R / R_sun. NaN if missing.
    float mass_solar;                   // M / M_sun. NaN if missing.
    float luminosity_relative;          // L / L_sun (linear, not log).
    char  spectype[PARAMS_SPECTYPE_MAX];// e.g. "G2V". Empty string if null.
};


//-----------------------------------------------------------------------------
// Atmosphere block. Always present in the JSON; check `present` to know
// whether to render the shell.
//-----------------------------------------------------------------------------
struct AtmosphereParams
{
    int   present;                      // 0 = no shell, 1 = render shell
    float color_linear_rgb[3];
    float thickness_rel;                // Shell thickness as fraction of planet radius.
    float density;                      // Density multiplier (0..2-ish).
};


//-----------------------------------------------------------------------------
// Cloud block. Always present in the JSON. coverage == 0 means "no clouds";
// the renderer can skip the cloud layer in that case.
//   coverage     0..1 fraction of the disc under cloud
//   opacity      0..1 how strongly clouds hide what's beneath
//   reflectivity 0..1 specular/albedo response (iron/silicate clouds high)
//-----------------------------------------------------------------------------
struct CloudParams
{
    float coverage;
    float opacity;
    float color_rgb[3];
    float reflectivity;
};


//-----------------------------------------------------------------------------
// Surface block (terrestrial path). Valid only when PlanetParams::has_surface
// is non-zero.
//-----------------------------------------------------------------------------
struct SurfaceParams
{
    float land_fraction;                // 0..1, fraction of solid surface
    float ice_fraction;                 // 0..1, polar/global ice on top
    float land_color_rgb[3];
    float land_variation;               // 0..1, hue modulation strength
    float water_color_rgb[3];
    float ice_color_rgb[3];
    float noise_scale;                  // Spatial frequency of continents
    int   noise_octaves;
};


//-----------------------------------------------------------------------------
// Gas-giant block. Valid only when PlanetParams::has_gas is non-zero.
//-----------------------------------------------------------------------------
struct GasParams
{
    float band_color_a_rgb[3];          // Darker band
    float band_color_b_rgb[3];          // Lighter band
    int   band_count;
    float turbulence;                   // 0..1
};


//-----------------------------------------------------------------------------
// One planet's complete viz parameters. ~232 bytes; small enough that a
// std::vector of all ~6,000 PS planets fits in ~1.4 MB.
//-----------------------------------------------------------------------------
struct PlanetParams
{
    char         name[PARAMS_NAME_MAX];
    char         hostname[PARAMS_HOSTNAME_MAX];
    PlanetClass  classification;
    float        gaseous_blend;         // 0 = pure terrestrial, 1 = pure gaseous
    float        confidence;            // 0..1
    float        radius_earth;          // R / R_earth. NaN if unknown.
    float        distance_pc;           // Distance from Earth (parsecs). NaN if unknown.
    float        orbit_smax_au;         // Orbital semi-major axis (AU) = star distance. NaN if unknown.
    unsigned int seed;                  // For procedural noise

    StarParams       star;
    AtmosphereParams atmosphere;
    CloudParams      clouds;            // always populated (coverage 0 = none)

    int           has_surface;          // 0 or 1
    SurfaceParams surface;

    int           has_gas;              // 0 or 1
    GasParams     gas;
};


//-----------------------------------------------------------------------------
// LoadPlanets
//   jsonPath -- path to planets.json (relative to current working directory)
//   out      -- vector to populate; cleared before loading
//   Returns true on success, false on any IO/parse failure.
//
//   On failure, writes a diagnostic to the gpFile log (extern FILE *gpFile),
//   which is defined by the Vk.cpp host. If linked into a program that does
//   NOT define gpFile, supply a weak fallback or set it before calling.
//-----------------------------------------------------------------------------
bool LoadPlanets(const char *jsonPath, std::vector<PlanetParams> &out);
