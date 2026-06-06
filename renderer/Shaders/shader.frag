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

    // -------- planet / star / atmosphere / gas --------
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

float fbm3(vec3 pos, vec3 normal, int octaves, float baseFreq)
{
    vec3 w = abs(normal);
    w /= max(w.x + w.y + w.z, 1e-6);

    float nyz = fbm2(pos.yz, octaves, baseFreq);   // for X-facing surface
    float nxz = fbm2(pos.xz, octaves, baseFreq);   // for Y-facing surface
    float nxy = fbm2(pos.xy, octaves, baseFreq);   // for Z-facing surface

    return nyz * w.x + nxz * w.y + nxy * w.z;
}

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
    // Terrain type classification (terrestrial / gaseous)
    float cls = uMyUniformData.planetScalars.z;
    vec3 planetBaseColor;
    bool isTerrestrial = (cls < 0.5) || (cls > 1.5);    // 0 = terrestrial, 2 = unknown

    // Bump mapping
    vec3  normalForLighting = normalize(out_transformedNormals);
    float surfaceSpecMult   = 0.0;          // multiplier on specular strength
    float surfaceShinMult   = 1.0;          // multiplier on materialShininess

    if (isTerrestrial)
    {
        //Produce normals of surface noise
        vec3 normal = normalize(in_objectPos);
        vec3 samplePos = in_objectPos
                       + seedOffset(uMyUniformData.planetScalars.y);

        int   octaves   = int(uMyUniformData.surfaceNoise.y);
        float baseFreq  = uMyUniformData.surfaceNoise.x;
        if (baseFreq <= 0.0) baseFreq = 1.0;            // safety

        float height = fbm3(samplePos, normal, octaves, baseFreq);

        // Land / water distribution
        float landFraction = uMyUniformData.surfaceLandColor.w;
        float landThreshold = 1.0 - 2.0 * landFraction;
        float landMask = smoothstep(landThreshold - 0.05,
                                    landThreshold + 0.05,
                                    height);

        // Surface color variation
        float landVariation = uMyUniformData.surfaceIceColor.w;
        vec3  landBase      = uMyUniformData.surfaceLandColor.rgb;
        float hueNoise      = fbm3(samplePos * 3.0, normal, 2, baseFreq * 4.0);
        vec3 landMixed = landBase * (1.0 + landVariation * 0.5 * hueNoise);

        // Ice pole coverage
        float latAbs      = abs(normal.y);
        float iceFraction = uMyUniformData.surfaceWaterColor.w;
        float iceThreshold = 1.0 - iceFraction;
        // tiny noise wobble (still using the same fbm so we don't add cost):
        float iceWobble = 0.05 * snoise(samplePos.xz * 8.0);
        float iceMask = smoothstep(iceThreshold - 0.05,
                                   iceThreshold + 0.05,
                                   latAbs + iceWobble);

        // Mix water and ice
        vec3 surfaceAlbedo = mix(uMyUniformData.surfaceWaterColor.rgb,
                                 landMixed,
                                 landMask);
        surfaceAlbedo = mix(surfaceAlbedo,
                            uMyUniformData.surfaceIceColor.rgb,
                            iceMask);

        planetBaseColor = surfaceAlbedo;

        // Bump mapping on normals for noise (excluded for water and ice coverage)
        {
            vec3 N_obj = normal;
            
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
            float bumpStrength = 0.06 * landMask * (1.0 - iceMask);

            // Object-space perturbed normal
            vec3 N_obj_perturbed = normalize(
                N_obj - bumpStrength * (dHdT * T_obj + dHdB * B_obj)
            );

            // Transform to eye space
            mat3 normalMatrix = mat3(transpose(inverse(
                uMyUniformData.viewMatrix * uMyUniformData.modelMatrix)));
            normalForLighting = normalize(normalMatrix * N_obj_perturbed);
        }

        //Specular lighting
        const float SPEC_WATER = 0.80, SPEC_LAND = 0.03, SPEC_ICE = 0.50;
        const float SHIN_WATER = 1.0, SHIN_LAND = 0.01, SHIN_ICE = 0.8;

        surfaceSpecMult = mix(SPEC_WATER, SPEC_LAND, landMask);
        surfaceSpecMult = mix(surfaceSpecMult, SPEC_ICE, iceMask);

        surfaceShinMult = mix(SHIN_WATER, SHIN_LAND, landMask);
        surfaceShinMult = mix(surfaceShinMult, SHIN_ICE, iceMask);
    }
    else
    {
        //Gaseous planet with multi-band shading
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

    vec3 finalColor;

    if (uMyUniformData.lKeyPressed == 1)
    {
        vec3 N = normalForLighting;
        vec3 L = normalize(out_lightDirection);
        vec3 V = normalize(out_viewerVector);
        vec3 R = reflect(-L, N);

        vec3 ambient  = uMyUniformData.lightAmbient.rgb * planetBaseColor;
        vec3 diffuse  = uMyUniformData.lightDiffuse.rgb * planetBaseColor
                      * max(dot(L, N), 0.0);

        // Surface adaptive reflectivity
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
