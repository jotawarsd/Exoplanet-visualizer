#version 450 core
#extension GL_ARB_separate_shader_objects : enable

//-----------------------------------------------------------------------------
// skybox.frag
//
// Procedural starfield, no texture asset. Three layered hash-grids in
// direction-space:
//
//   layer A -- few, large, bright stars  (~80   cells per unit dir)
//   layer B -- medium count, medium size (~200  cells per unit dir)
//   layer C -- many, tiny dim stars      (~500  cells per unit dir)
//
// Each layer hashes the floor()-quantised view direction to decide:
//   - whether this cell contains a star at all (threshold on hash.x)
//   - the star's position offset within the cell (hash.yz)
//   - the star's colour tint (hash.y biases warm/cool)
//   - a twinkle phase (hash.z drives a sin() in time)
//
// Cell-edge artefacts: a star at a cell boundary gets cut by floor()/fract().
// Cheap to fix (sample 27 neighbours) but expensive; with sparse densities
// (~1.5% of cells have a star) it's barely visible and we keep the cost
// to 3 hashes per layer rather than 81.
//-----------------------------------------------------------------------------

layout (binding = 0) uniform myUniformData
{
    mat4 modelMatrix;
    mat4 viewMatrix;
    mat4 projectionMatrix;

    vec4 lightAmbient;
    vec4 lightDiffuse;
    vec4 lightSpecular;
    vec4 lightPosition;

    vec4 materialAmbient;
    vec4 materialDiffuse;
    vec4 materialSpecular;
    float materialShininess;

    uint  lKeyPressed;
    float timeSeconds;

    vec4 surfaceLandColor;
    vec4 surfaceWaterColor;
    vec4 surfaceIceColor;
    vec4 surfaceNoise;
    vec4 atmosphereColor;
    vec4 atmosphereParams;
    vec4 gasBandColorA;
    vec4 gasBandColorB;
    vec4 starColor;
    vec4 planetScalars;
} uMyUniformData;

layout (location = 0) in vec3 in_viewDir;
layout (location = 0) out vec4 fragColor;

vec3 hash33(vec3 p)
{
    p = vec3(dot(p, vec3(127.1, 311.7,  74.7)),
             dot(p, vec3(269.5, 183.3, 246.1)),
             dot(p, vec3(113.5, 271.9, 124.6)));
    return fract(sin(p) * 43758.5453);
}

// One star-density layer. Returns linear-RGB additive contribution.
vec3 starLayer(vec3 dir, float density, float starSize, float thresh, float time)
{
    vec3 cell  = floor(dir * density);
    vec3 frac  = fract(dir * density);
    vec3 h     = hash33(cell);

    if (h.x < thresh) return vec3(0.0);

    // Star centre placed inside this cell at h.xyz \in [0,1]^3.
    float dist  = length(h - frac);
    float core  = smoothstep(starSize, 0.0, dist);

    // Star colour: bias from warm (yellow-white) to cool (blue-white).
    vec3 col = mix(vec3(1.00, 0.86, 0.72),
                   vec3(0.78, 0.88, 1.00),
                   h.y);

    // Twinkle: per-star phase, gentle amplitude.
    float twink = 0.70 + 0.30 * sin(time * 2.5 + h.z * 6.2831);

    // Brightness scaled by how far above the threshold we hashed -- gives
    // a natural mix of bright/dim stars within a layer.
    float bright = 10.0 * (h.x - thresh) / (1.0 - thresh);

    return core * col * twink * bright;
}

void main(void)
{
    vec3  dir  = normalize(in_viewDir);
    float t    = uMyUniformData.timeSeconds;

    vec3 stars = vec3(0.0);
    stars += starLayer(dir,  80.0, 0.50, 0.992, t) * 1.00;   // big bright
    stars += starLayer(dir, 200.0, 0.42, 0.985, t) * 0.55;   // medium
    stars += starLayer(dir, 500.0, 0.35, 0.970, t) * 0.25;   // small dim

    // Subtle galactic-plane glow: latitude band (using dir.y as "ecliptic"
    // pole) gets a faint blue-white wash. Pure flourish.
    float band = 1.0 - smoothstep(0.0, 0.18, abs(dir.y));
    stars += vec3(0.04, 0.05, 0.08) * band * 0.6;

    fragColor = vec4(stars, 1.0);
}
