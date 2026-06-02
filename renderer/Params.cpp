//-----------------------------------------------------------------------------
// Params.cpp
//
// Loads pipeline/data/planets.json into a std::vector<PlanetParams> using
// the cJSON single-file parser.
//
// Logging: prefers gpFile (the Vk.cpp log FILE *), falls back to stderr if
// gpFile is null (which lets the standalone test_params.exe run without
// pulling in the rest of the renderer).
//-----------------------------------------------------------------------------

#include "Params.h"
#include "cJSON.h"

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <cmath>

// gpFile is owned by Vk.cpp. We declare it as a weak external; if it's null
// at call time we fall back to stderr so this module is testable in isolation.
extern FILE *gpFile;

static FILE *_log()
{
    return gpFile ? gpFile : stderr;
}

//-----------------------------------------------------------------------------
// Field readers. cJSON exposes nodes as cJSON*; we centralise null/type
// checks here so the parsing pass stays linear and readable.
//-----------------------------------------------------------------------------

// Read a JSON number into `out`. If the field is missing or null, store NaN.
static void readFloat(const cJSON *obj, const char *key, float &out)
{
    const cJSON *n = cJSON_GetObjectItemCaseSensitive(obj, key);
    if (n && cJSON_IsNumber(n))
        out = (float)n->valuedouble;
    else
        out = NAN;
}

// Read a JSON number into `out` as int. Missing/null -> 0.
static void readInt(const cJSON *obj, const char *key, int &out)
{
    const cJSON *n = cJSON_GetObjectItemCaseSensitive(obj, key);
    if (n && cJSON_IsNumber(n))
        out = n->valueint;
    else
        out = 0;
}

// Read a JSON number into `out` as uint. Missing/null -> 0.
// Uses valuedouble because cJSON's valueint is int (signed 32-bit).
static void readUint(const cJSON *obj, const char *key, unsigned int &out)
{
    const cJSON *n = cJSON_GetObjectItemCaseSensitive(obj, key);
    if (n && cJSON_IsNumber(n))
        out = (unsigned int)n->valuedouble;
    else
        out = 0;
}

// Read a JSON bool into `out` (as 0/1 int). Accepts true/false and 0/1.
// Missing/null -> 0.
static void readBoolInt(const cJSON *obj, const char *key, int &out)
{
    const cJSON *n = cJSON_GetObjectItemCaseSensitive(obj, key);
    if (n && cJSON_IsBool(n))
        out = cJSON_IsTrue(n) ? 1 : 0;
    else if (n && cJSON_IsNumber(n))
        out = n->valueint ? 1 : 0;
    else
        out = 0;
}

// Read a JSON string into a fixed char buffer with NUL-termination.
// Missing/null -> empty string.
static void readString(const cJSON *obj, const char *key,
                       char *out, size_t cap)
{
    if (cap == 0) return;
    out[0] = '\0';
    const cJSON *n = cJSON_GetObjectItemCaseSensitive(obj, key);
    if (n && cJSON_IsString(n) && n->valuestring)
    {
        strncpy(out, n->valuestring, cap - 1);
        out[cap - 1] = '\0';
    }
}

// Read a 3-element JSON array of numbers into a float[3]. Missing/invalid
// -> all zeros (neutral colour, safe default).
static void readRgb(const cJSON *obj, const char *key, float out[3])
{
    out[0] = out[1] = out[2] = 0.0f;
    const cJSON *arr = cJSON_GetObjectItemCaseSensitive(obj, key);
    if (!arr || !cJSON_IsArray(arr)) return;
    int n = cJSON_GetArraySize(arr);
    for (int i = 0; i < 3 && i < n; ++i)
    {
        const cJSON *e = cJSON_GetArrayItem(arr, i);
        if (e && cJSON_IsNumber(e))
            out[i] = (float)e->valuedouble;
    }
}

//-----------------------------------------------------------------------------
// Classification parsing. The JSON uses the lowercase strings
// "terrestrial" / "gaseous" / "unknown".
//-----------------------------------------------------------------------------
static PlanetClass parseClassification(const cJSON *obj)
{
    const cJSON *n = cJSON_GetObjectItemCaseSensitive(obj, "classification");
    if (!n || !cJSON_IsString(n) || !n->valuestring)
        return PlanetClass::Unknown;
    if (strcmp(n->valuestring, "terrestrial") == 0) return PlanetClass::Terrestrial;
    if (strcmp(n->valuestring, "gaseous")     == 0) return PlanetClass::Gaseous;
    return PlanetClass::Unknown;
}

//-----------------------------------------------------------------------------
// Per-block parsers. Each takes the sub-object node (already extracted from
// the parent planet object) and populates the matching struct.
//-----------------------------------------------------------------------------
static void parseStar(const cJSON *node, StarParams &s)
{
    if (!node || cJSON_IsNull(node))
    {
        // No star block at all -- fill with sentinel values.
        s.teff_K = NAN;
        s.color_linear_rgb[0] = s.color_linear_rgb[1] = s.color_linear_rgb[2] = 1.0f;
        s.radius_solar = NAN;
        s.mass_solar = NAN;
        s.luminosity_relative = 1.0f;
        s.spectype[0] = '\0';
        return;
    }
    readFloat (node, "teff_K",              s.teff_K);
    readRgb   (node, "color_linear_rgb",    s.color_linear_rgb);
    readFloat (node, "radius_solar",        s.radius_solar);
    readFloat (node, "mass_solar",          s.mass_solar);
    readFloat (node, "luminosity_relative", s.luminosity_relative);
    readString(node, "spectype",            s.spectype, sizeof(s.spectype));
}

static void parseAtmosphere(const cJSON *node, AtmosphereParams &a)
{
    if (!node || cJSON_IsNull(node))
    {
        a.present = 0;
        a.color_linear_rgb[0] = a.color_linear_rgb[1] = a.color_linear_rgb[2] = 0.0f;
        a.thickness_rel = 0.0f;
        a.density = 0.0f;
        return;
    }
    readBoolInt(node, "present",          a.present);
    readRgb    (node, "color_linear_rgb", a.color_linear_rgb);
    readFloat  (node, "thickness_rel",    a.thickness_rel);
    readFloat  (node, "density",          a.density);
}

static void parseClouds(const cJSON *node, CloudParams &c)
{
    if (!node || cJSON_IsNull(node))
    {
        c.coverage = 0.0f;
        c.opacity = 0.0f;
        c.color_rgb[0] = c.color_rgb[1] = c.color_rgb[2] = 1.0f;
        c.reflectivity = 0.0f;
        return;
    }
    readFloat(node, "coverage",     c.coverage);
    readFloat(node, "opacity",      c.opacity);
    readRgb  (node, "color_rgb",    c.color_rgb);
    readFloat(node, "reflectivity", c.reflectivity);
}

static void parseSurface(const cJSON *node, SurfaceParams &s)
{
    readFloat(node, "land_fraction",  s.land_fraction);
    readFloat(node, "ice_fraction",   s.ice_fraction);
    readRgb  (node, "land_color_rgb", s.land_color_rgb);
    readFloat(node, "land_variation", s.land_variation);
    readRgb  (node, "water_color_rgb",s.water_color_rgb);
    readRgb  (node, "ice_color_rgb",  s.ice_color_rgb);
    readFloat(node, "noise_scale",    s.noise_scale);
    readInt  (node, "noise_octaves",  s.noise_octaves);
}

static void parseGas(const cJSON *node, GasParams &g)
{
    readRgb  (node, "band_color_a_rgb", g.band_color_a_rgb);
    readRgb  (node, "band_color_b_rgb", g.band_color_b_rgb);
    readInt  (node, "band_count",       g.band_count);
    readFloat(node, "turbulence",       g.turbulence);
}

//-----------------------------------------------------------------------------
// parsePlanet
//   Populates `p` from one element of the top-level "planets" array.
//-----------------------------------------------------------------------------
static void parsePlanet(const cJSON *node, PlanetParams &p)
{
    memset(&p, 0, sizeof(PlanetParams));

    readString(node, "name",          p.name,     sizeof(p.name));
    readString(node, "hostname",      p.hostname, sizeof(p.hostname));
    p.classification = parseClassification(node);
    readFloat (node, "gaseous_blend", p.gaseous_blend);
    readFloat (node, "confidence",    p.confidence);
    readFloat (node, "radius_earth",  p.radius_earth);
    readFloat (node, "distance_pc",   p.distance_pc);     // NaN if missing
    readFloat (node, "orbit_smax_au", p.orbit_smax_au);   // NaN if missing
    readUint  (node, "seed",          p.seed);

    parseStar      (cJSON_GetObjectItemCaseSensitive(node, "star"),       p.star);
    parseAtmosphere(cJSON_GetObjectItemCaseSensitive(node, "atmosphere"), p.atmosphere);
    parseClouds    (cJSON_GetObjectItemCaseSensitive(node, "clouds"),     p.clouds);

    const cJSON *surfaceNode = cJSON_GetObjectItemCaseSensitive(node, "surface");
    if (surfaceNode && !cJSON_IsNull(surfaceNode))
    {
        p.has_surface = 1;
        parseSurface(surfaceNode, p.surface);
    }

    const cJSON *gasNode = cJSON_GetObjectItemCaseSensitive(node, "gas");
    if (gasNode && !cJSON_IsNull(gasNode))
    {
        p.has_gas = 1;
        parseGas(gasNode, p.gas);
    }
}

//-----------------------------------------------------------------------------
// Public entry point
//-----------------------------------------------------------------------------
bool LoadPlanets(const char *jsonPath, std::vector<PlanetParams> &out)
{
    out.clear();

    FILE *fp = fopen(jsonPath, "rb");
    if (!fp)
    {
        fprintf(_log(), "LoadPlanets: failed to open %s\n", jsonPath);
        return false;
    }

    // Read entire file into a NUL-terminated buffer.
    fseek(fp, 0, SEEK_END);
    long size = ftell(fp);
    fseek(fp, 0, SEEK_SET);

    if (size <= 0)
    {
        fprintf(_log(), "LoadPlanets: %s is empty (size=%ld)\n", jsonPath, size);
        fclose(fp);
        return false;
    }

    char *buf = (char *)malloc((size_t)size + 1);
    if (!buf)
    {
        fprintf(_log(), "LoadPlanets: malloc(%ld) failed\n", size + 1);
        fclose(fp);
        return false;
    }

    size_t read = fread(buf, 1, (size_t)size, fp);
    fclose(fp);
    buf[read] = '\0';

    if (read != (size_t)size)
    {
        fprintf(_log(), "LoadPlanets: short read (%zu of %ld bytes)\n",
                read, size);
        free(buf);
        return false;
    }

    cJSON *root = cJSON_Parse(buf);
    free(buf);

    if (!root)
    {
        const char *err = cJSON_GetErrorPtr();
        fprintf(_log(), "LoadPlanets: cJSON_Parse failed near \"%s\"\n",
                err ? err : "(unknown)");
        return false;
    }

    const cJSON *planetsArr = cJSON_GetObjectItemCaseSensitive(root, "planets");
    if (!planetsArr || !cJSON_IsArray(planetsArr))
    {
        fprintf(_log(), "LoadPlanets: top-level \"planets\" array missing\n");
        cJSON_Delete(root);
        return false;
    }

    int count = cJSON_GetArraySize(planetsArr);
    out.reserve((size_t)count);

    for (int i = 0; i < count; ++i)
    {
        const cJSON *node = cJSON_GetArrayItem(planetsArr, i);
        if (!node || !cJSON_IsObject(node))
            continue;
        PlanetParams p;
        parsePlanet(node, p);
        out.push_back(p);
    }

    cJSON_Delete(root);

    fprintf(_log(), "LoadPlanets: loaded %zu planets from %s\n",
            out.size(), jsonPath);
    return true;
}
