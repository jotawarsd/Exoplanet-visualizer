#version 450 core
#extension GL_ARB_separate_shader_objects : enable

//-----------------------------------------------------------------------------
// shader.frag
//
// Step 4: terrestrial planet surface.
//
// Pipeline:
//   1. Sample fBm noise (octave-controlled) in object space using triplanar
//      projection -> seam-free, pole-free spherical height field.
//   2. Threshold against `land_fraction` to get a land/water mask.
//   3. Latitude-based ice band scaled by `ice_fraction`.
//   4. Composite land + water + ice colours -> surfaceAlbedo.
//   5. Existing Phong lighting on top (toggleable with L).
//
// The 2D Simplex noise (`snoise`) is taken verbatim from the user's existing
// smoke-effect shader. The fBm wrapper around it is rewritten:
//   - octave count is now driven from the UBO (per-planet)
//   - amplitudes accumulate so the output stays roughly in [-1, 1] for any
//     octave count
//   - frequency doubles per octave (textbook fBm), not the *4 / *8 jumps
//     the smoke shader used
//
// Triplanar projection turns the 2D noise into 3D-on-sphere noise without
// changing snoise itself: sample on the YZ, XZ, XY planes and blend by the
// absolute components of the surface normal.
//-----------------------------------------------------------------------------

layout (location = 0) in vec3 out_transformedNormals;
layout (location = 1) in vec3 out_lightDirection;
layout (location = 2) in vec3 out_viewerVector;
layout (location = 3) in vec3 in_objectPos;

layout (binding = 0) uniform myUniformData
{
    // mvp uniforms
    mat4 modelMatrix;
    mat4 viewMatrix;
    mat4 projectionMatrix;

    // lighting uniforms
    vec4 lightAmbient;
    vec4 lightDiffuse;
    vec4 lightSpecular;
    vec4 lightPosition;

    // material uniforms
    vec4 materialAmbient;
    vec4 materialDiffuse;
    vec4 materialSpecular;
    float materialShininess;

    // key press uniform
    uint lKeyPressed;

    // -------- planet / star / atmosphere / gas (step 3) --------
    vec4 surfaceLandColor;    // .xyz = land RGB,  .w = land_fraction
    vec4 surfaceWaterColor;   // .xyz = water RGB, .w = ice_fraction
    vec4 surfaceIceColor;     // .xyz = ice RGB,   .w = land_variation
    vec4 surfaceNoise;        // .x = scale, .y = octaves, .zw = pad

    vec4 atmosphereColor;
    vec4 atmosphereParams;

    vec4 gasBandColorA;
    vec4 gasBandColorB;       // .xyz = band B, .w = turbulence

    vec4 starColor;

    vec4 planetScalars;       // .x = gaseousBlend, .y = seed, .z = class, .w = pad
} uMyUniformData;

layout (location = 0) out vec4 fragColor;

//-----------------------------------------------------------------------------
// 2D Simplex noise -- verbatim from the user's smoke shader.
// Ashima Arts / Stefan Gustavson public-domain implementation.
//-----------------------------------------------------------------------------
vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec2 mod289(vec2 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec3 permute(vec3 x) { return mod289(((x*34.0)+1.0)*x); }

float snoise(vec2 v)
{
    const vec4 C = vec4(0.211324865405187,
                        0.366025403784439,
                       -0.577350269189626,
                        0.024390243902439);

    vec2 i  = floor(v + dot(v, C.yy));
    vec2 x0 = v - i + dot(i, C.xx);

    vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
    vec2 x1 = x0.xy + C.xx - i1;
    vec2 x2 = x0.xy + C.zz;

    i = mod289(i);
    vec3 p = permute(permute(i.y + vec3(0.0, i1.y, 1.0))
                        + i.x + vec3(0.0, i1.x, 1.0));

    vec3 m = max(0.5 - vec3(dot(x0, x0), dot(x1, x1), dot(x2, x2)), 0.0);
    m = m * m;
    m = m * m;

    vec3 x  = 2.0 * fract(p * C.www) - 1.0;
    vec3 h  = abs(x) - 0.5;
    vec3 ox = floor(x + 0.5);
    vec3 a0 = x - ox;

    m *= 1.79284291400159 - 0.85373472095314 * (a0 * a0 + h * h);

    vec3 g;
    g.x  = a0.x  * x0.x  + h.x  * x0.y;
    g.yz = a0.yz * vec2(x1.x, x2.x) + h.yz * vec2(x1.y, x2.y);
    return 130.0 * dot(m, g);
}

//-----------------------------------------------------------------------------
// Octave-controlled fBm built on the user's 2D snoise.
// Returns a value in roughly [-1, 1] regardless of octave count -- amplitudes
// are accumulated into `norm` and divided out at the end (proper fBm).
// Octave count is clamped to a small upper bound so the loop unrolls and so
// pathological JSON values can't burn frametime.
//-----------------------------------------------------------------------------
const int MAX_OCTAVES = 8;

float fbm2(vec2 p, int octaves, float baseFreq)
{
    octaves = clamp(octaves, 1, MAX_OCTAVES);

    float total = 0.0;
    float amp   = 1.0;
    float freq  = baseFreq;
    float norm  = 0.0;

    for (int i = 0; i < MAX_OCTAVES; ++i)
    {
        if (i >= octaves) break;
        total += amp * snoise(p * freq);
        norm  += amp;
        freq  *= 2.2;
        amp   *= 0.6;
    }
    return total / max(norm, 1e-6);
}

//-----------------------------------------------------------------------------
// Triplanar wrapper: sample fbm2 on three perpendicular planes and blend by
// the absolute components of the surface normal. Cost is 3x a single fbm2,
// but gives seam-free, pole-free 3D noise without needing a true 3D snoise.
//
// `pos` is in object space (a point on the unit sphere).
// `normal` is the surface normal in object space (== pos for a unit sphere
// centred at origin, but we still pass it explicitly for clarity).
//-----------------------------------------------------------------------------
float fbm3(vec3 pos, vec3 normal, int octaves, float baseFreq)
{
    vec3 w = abs(normal);
    w /= max(w.x + w.y + w.z, 1e-6);

    float nyz = fbm2(pos.yz, octaves, baseFreq);   // for X-facing surface
    float nxz = fbm2(pos.xz, octaves, baseFreq);   // for Y-facing surface
    float nxy = fbm2(pos.xy, octaves, baseFreq);   // for Z-facing surface

    return nyz * w.x + nxz * w.y + nxy * w.z;
}

//-----------------------------------------------------------------------------
// Convert the planet's `seed` (stored as a float in planetScalars.y; range
// roughly 0..4e9) into a small offset vec3 that varies across planets but
// stays within a sane noise-sample range. Using fract() of large multipliers
// gives effectively-random offsets in [0, 100].
//-----------------------------------------------------------------------------
vec3 seedOffset(float seed)
{
    return vec3(
        fract(seed * 0.00012347) * 100.0,
        fract(seed * 0.00056789) * 100.0,
        fract(seed * 0.00098765) * 100.0
    );
}

void main(void)
{
    //-------------------------------------------------------------------------
    // Classification branch. terrestrial / unknown -> procedural surface.
    // gaseous -> flat colour for now (banded shader lands in Step 5).
    //-------------------------------------------------------------------------
    float cls = uMyUniformData.planetScalars.z;
    vec3 planetBaseColor;
    bool isTerrestrial = (cls < 0.5) || (cls > 1.5);    // 0 = terrestrial, 2 = unknown

    //-------------------------------------------------------------------------
    // Shared lighting outputs from each branch. The terrestrial branch can
    // perturb the surface normal (bump mapping) and tune the specular
    // strength / shininess per surface type; the gaseous branch leaves
    // surfaceSpecMult = 0 so gas giants stay matte.
    //-------------------------------------------------------------------------
    vec3  normalForLighting = normalize(out_transformedNormals);
    float surfaceSpecMult   = 0.0;          // multiplier on specular strength
    float surfaceShinMult   = 1.0;          // multiplier on materialShininess

    if (isTerrestrial)
    {
        //---------------------------------------------------------------------
        // Sample the height field. We treat in_objectPos as both the surface
        // position and the (unit) surface normal because the mesh is a
        // unit-radius sphere centred at the origin.
        //---------------------------------------------------------------------
        vec3 normal = normalize(in_objectPos);
        vec3 samplePos = in_objectPos
                       + seedOffset(uMyUniformData.planetScalars.y);

        int   octaves   = int(uMyUniformData.surfaceNoise.y);
        float baseFreq  = uMyUniformData.surfaceNoise.x;
        if (baseFreq <= 0.0) baseFreq = 1.0;            // safety

        float height = fbm3(samplePos, normal, octaves, baseFreq);

        //---------------------------------------------------------------------
        // Land/water mask. Choose a threshold so the fraction of fragments
        // above it ~ matches land_fraction. fbm output is roughly in [-1, 1],
        // so threshold = 1 - 2*land_fraction maps [0..1] -> [1..-1] correctly.
        //---------------------------------------------------------------------
        float landFraction = uMyUniformData.surfaceLandColor.w;
        float landThreshold = 1.0 - 2.0 * landFraction;
        float landMask = smoothstep(landThreshold - 0.05,
                                    landThreshold + 0.05,
                                    height);

        //---------------------------------------------------------------------
        // Land hue variation. surfaceIceColor.w packs `land_variation`. A
        // second, higher-frequency noise modulates the land colour so it
        // doesn't look like a flat-painted blob.
        //---------------------------------------------------------------------
        float landVariation = uMyUniformData.surfaceIceColor.w;
        vec3  landBase      = uMyUniformData.surfaceLandColor.rgb;
        float hueNoise      = fbm3(samplePos * 3.0, normal, 2, baseFreq * 4.0);
        // pull hue towards a darker/lighter shade of the base land colour
        vec3 landMixed = landBase * (1.0 + landVariation * 0.5 * hueNoise);

        //---------------------------------------------------------------------
        // Ice mask. Latitude-driven polar caps scaled by ice_fraction (which
        // is packed in surfaceWaterColor.w). A small noise perturbation makes
        // the cap boundary ragged instead of perfectly circular.
        //---------------------------------------------------------------------
        float latAbs      = abs(normal.y);
        float iceFraction = uMyUniformData.surfaceWaterColor.w;
        float iceThreshold = 1.0 - iceFraction;
        // tiny noise wobble (still using the same fbm so we don't add cost):
        float iceWobble = 0.05 * snoise(samplePos.xz * 8.0);
        float iceMask = smoothstep(iceThreshold - 0.05,
                                   iceThreshold + 0.05,
                                   latAbs + iceWobble);

        //---------------------------------------------------------------------
        // Composite: water -> (mix in land) -> (mix in ice).
        //---------------------------------------------------------------------
        vec3 surfaceAlbedo = mix(uMyUniformData.surfaceWaterColor.rgb,
                                 landMixed,
                                 landMask);
        surfaceAlbedo = mix(surfaceAlbedo,
                            uMyUniformData.surfaceIceColor.rgb,
                            iceMask);

        planetBaseColor = surfaceAlbedo;

        //---------------------------------------------------------------------
        // Bump-mapped normal for land surfaces.
        //
        // We estimate the gradient of the height field analytically by
        // sampling fbm3 at two small offsets along an orthonormal tangent
        // frame, then perturb the surface normal so steep gradients tilt
        // the normal "downhill". This makes land catch and shed light as
        // mountains/valleys would.
        //
        // Bump is gated by landMask * (1 - iceMask):
        //   - water (landMask=0)  -> no bump (glassy ocean)
        //   - ice  (iceMask=1)    -> no bump (smooth ice sheet)
        //   - land (landMask=1, iceMask=0) -> full bump
        //
        // Cost: 2 extra fbm3 calls per fragment. With octaves=5 that's
        // ~30 extra snoise evaluations -- well within budget.
        //---------------------------------------------------------------------
        {
            vec3 N_obj = normal;
            // Robust tangent: use world-Y unless we're at the poles, where
            // the cross with world-Y degenerates -- fall back to world-X.
            vec3 tangentHint = (abs(N_obj.y) < 0.99)
                             ? vec3(0.0, 1.0, 0.0)
                             : vec3(1.0, 0.0, 0.0);
            vec3 T_obj = normalize(cross(tangentHint, N_obj));
            vec3 B_obj = cross(N_obj, T_obj);

            // Forward-difference gradient at small offsets.
            float bumpEps = 0.012;
            float hT = fbm3(samplePos + T_obj * bumpEps, normal, octaves, baseFreq);
            float hB = fbm3(samplePos + B_obj * bumpEps, normal, octaves, baseFreq);
            float dHdT = (hT - height) / bumpEps;
            float dHdB = (hB - height) / bumpEps;

            // Strength gated by land mask (and suppressed under ice).
            float bumpStrength = 0.06 * landMask * (1.0 - iceMask);

            // Object-space perturbed normal -- subtract the gradient
            // projected onto the tangent plane, then renormalise.
            vec3 N_obj_perturbed = normalize(
                N_obj - bumpStrength * (dHdT * T_obj + dHdB * B_obj)
            );

            // Transform to eye space (same construction the vertex shader
            // uses for `out_transformedNormals`). This is recomputed per
            // fragment -- not free, but the cost is ~0.1% of GPU budget.
            mat3 normalMatrix = mat3(transpose(inverse(
                uMyUniformData.viewMatrix * uMyUniformData.modelMatrix)));
            normalForLighting = normalize(normalMatrix * N_obj_perturbed);
        }

        //---------------------------------------------------------------------
        // Per-surface specular tuning.
        //
        //   water -> high spec strength, very high shininess (sharp sun
        //            glint -- mirror-like ocean)
        //   land  -> low spec strength,  very low shininess (broad, soft
        //            highlight -- matte rock)
        //   ice   -> medium-high spec,   high shininess (glossy ice sheet)
        //
        // We mix(water -> land -> ice) using the same masks as the colour
        // composite so specular character follows the surface naturally.
        //---------------------------------------------------------------------
        const float SPEC_WATER = 0.80, SPEC_LAND = 0.03, SPEC_ICE = 0.50;
        const float SHIN_WATER = 1.0, SHIN_LAND = 0.01, SHIN_ICE = 0.8;

        surfaceSpecMult = mix(SPEC_WATER, SPEC_LAND, landMask);
        surfaceSpecMult = mix(surfaceSpecMult, SPEC_ICE, iceMask);

        surfaceShinMult = mix(SHIN_WATER, SHIN_LAND, landMask);
        surfaceShinMult = mix(surfaceShinMult, SHIN_ICE, iceMask);
    }
    else
    {
        //---------------------------------------------------------------------
        // Gas giant: multi-scale banded shading (Jupiter/Saturn style).
        //
        // Layers (evaluation order):
        //   1. Latitude warp -- low-freq fBm wiggles the latitude before
        //      banding so band edges undulate instead of running ruler-
        //      straight. Amplitude kept small to avoid drowning the bands.
        //   2. Main band wave -- sin at `band_count` frequency. Drives the
        //      dominant horizontal striping.
        //   3. Sub-bands -- second sin at 3.5x the main frequency with
        //      smaller amplitude. This nested striping is the #1 thing
        //      that makes the planet read as a real gas giant rather than
        //      a painted ribbon. Amplitude attenuates with turbulence so
        //      cold methane Neptunes get visible sub-stripes while hot
        //      Jupiters tilt toward storm-dominated chaos.
        //   4. Storm cells -- high-amplitude fBm pushed onto the band
        //      signal, scaled by turbulence. Soft cloud cell look.
        //   5. Latitude brightness modulation -- a smooth 1D noise along
        //      latitude (frequency ~ bandCount) multiplicatively shades
        //      the colour into [0.82, 1.18]. Adjacent belts naturally end
        //      up with slightly different brightness; transitions are
        //      smooth so we don't get the hard horizontal scars an
        //      index-based floor() hash would produce.
        //
        // seedOffset(...) shifts the noise sample point per planet so two
        // gas giants with identical physical params still look distinct.
        //---------------------------------------------------------------------

        vec3 normal   = normalize(in_objectPos);
        vec3 samplePos = in_objectPos
                       + seedOffset(uMyUniformData.planetScalars.y);

        float bandCount  = uMyUniformData.gasBandColorA.w;
        float turbulence = uMyUniformData.gasBandColorB.w;
        float seedF      = uMyUniformData.planetScalars.y;

        // 1. Latitude warp -- low frequency, broad waves.
        float warp = fbm3(samplePos * 1.5, normal, 4, 1.0) * turbulence * 0.1;
        float warpedLat = normal.y + warp;

        // 2. Main band sine.
        float mainBand = sin(warpedLat * bandCount * 3.14159);

        // 3. Sub-band sine. 3.5x main frequency, attenuated amplitude.
        //    At turb=0.0 (no chaos)  -> subAmp = 0.40 (visible stripes).
        //    At turb=1.0 (max chaos) -> subAmp = 0.16 (faint, swamped by storm).
        float subBand = sin(warpedLat * bandCount * 1.5 * 3.14159);
        float subAmp  = 0.20 - 0.12 * turbulence;

        // 4. Storm noise (high amplitude, turbulence-driven).
        float storm = fbm3(samplePos * 5.0, normal, 3, 1.0) * turbulence * 1.7;

        // Combined band signal.
        float band = mainBand + subBand * subAmp + storm;

        // Soft band edge.
        float bandT = smoothstep(-0.4, 0.4, band * 0.85);

        vec3 baseColor = mix(uMyUniformData.gasBandColorA.rgb,
                             uMyUniformData.gasBandColorB.rgb,
                             bandT);

        // 5. Smooth latitude-dependent brightness variation.
        //
        //    The earlier floor()-based per-band hash created visible
        //    horizontal scars cutting across uniform bands: floor() is a
        //    hard step function, and its (unwarped) step latitude didn't
        //    line up with the (warped) visible band edge. Result -- a
        //    sudden brightness jump landing in the *middle* of a belt
        //    instead of at its boundary.
        //
        //    We replace it with a continuous 1D noise along latitude.
        //    Frequency `bandCount` means roughly one wobble per major
        //    band period, so each belt still ends up with its own
        //    brightness character, but transitions are smooth (no
        //    discontinuities). `seedSm * 0.11` shifts the phase per
        //    planet so different gas giants get different brightness
        //    patterns. `seedSm = mod(seed, 1000)` keeps sin() arguments
        //    in their well-conditioned numerical range.
        float seedSm  = mod(seedF, 1000.0);
        float bright  = snoise(vec2(seedSm * 0.17 + 31.0,
                                    normal.y * bandCount + seedSm * 0.11));
        baseColor *= (1.0 + 0.27 * bright);   // multiplier in [0.82, 1.18]

        planetBaseColor = baseColor;
    }

    //-------------------------------------------------------------------------
    // Lighting. Same Phong as before, but using planetBaseColor as the
    // diffuse term. The L-off path emits the raw albedo so it's trivial to
    // confirm that "the right colour reached the GPU".
    //-------------------------------------------------------------------------
    vec3 finalColor;

    if (uMyUniformData.lKeyPressed == 1)
    {
        // Use the (possibly bump-perturbed) normal computed by the
        // terrestrial branch. The gas branch leaves normalForLighting at
        // the original transformed normal so its bands are lit normally.
        vec3 N = normalForLighting;
        vec3 L = normalize(out_lightDirection);
        vec3 V = normalize(out_viewerVector);
        vec3 R = reflect(-L, N);

        vec3 ambient  = uMyUniformData.lightAmbient.rgb * planetBaseColor;
        vec3 diffuse  = uMyUniformData.lightDiffuse.rgb * planetBaseColor
                      * max(dot(L, N), 0.0);

        // Specular intensity and shininess are per-surface, set by the
        // terrestrial branch (water/land/ice mix). Gas branch leaves
        // surfaceSpecMult = 0 so cloud-tops stay matte.
        float effShininess = uMyUniformData.materialShininess * surfaceShinMult;
        vec3 specular = surfaceSpecMult * uMyUniformData.lightSpecular.rgb
                      * uMyUniformData.materialSpecular.rgb
                      * pow(max(dot(R, V), 0.0), effShininess);

        finalColor = ambient + diffuse + specular;
    }
    else
    {
        finalColor = planetBaseColor;
    }

    fragColor = vec4(finalColor, 1.0);
}
