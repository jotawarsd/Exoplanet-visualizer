#version 450 core
#extension GL_ARB_separate_shader_objects : enable

//-----------------------------------------------------------------------------
// atmosphere.frag  (atmosphere shell + clouds, unified)
//
// One shell now carries TWO effects, composited with PREMULTIPLIED ALPHA
// (pipeline blend: out = src.rgb + dst.rgb*(1 - src.a)):
//
//   1. Clouds (OCCLUDING) -- an object-space fBm field thresholded by
//      `coverage` and faded by `opacity`. Lit by the same star direction as
//      the planet (day/night via N.L) and given a specular sheen scaled by
//      `reflectivity` (iron/silicate clouds shine; hazes stay matte). Emitted
//      premultiplied (rgb *= alpha) so it hides the surface beneath.
//
//   2. Scattering glow (ADDITIVE) -- the original Fresnel limb glow, added
//      into rgb WITHOUT contributing to alpha, so it still brightens the limb
//      and the sky beyond the disc even where cloud alpha is ~0.
//
// When coverage == 0 the cloud term vanishes and this reduces exactly to the
// previous additive-glow behaviour.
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
    mat4 starModelMatrix;
    vec4 cloudColor;     // .xyz = colour, .w = coverage
    vec4 cloudParams;    // .x = opacity, .y = reflectivity
} uMyUniformData;

layout (location = 0) in vec3 in_eyePos;
layout (location = 1) in vec3 in_eyeNormal;
layout (location = 2) in vec3 in_lightDir;
layout (location = 3) in vec3 in_objectPos;

layout (location = 0) out vec4 fragColor;

//-----------------------------------------------------------------------------
// 2D simplex noise + triplanar fBm (same construction as shader.frag) so the
// cloud field is seam-free on the sphere.
//-----------------------------------------------------------------------------
vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec2 mod289(vec2 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec3 permute(vec3 x) { return mod289(((x*34.0)+1.0)*x); }

float snoise(vec2 v)
{
    const vec4 C = vec4(0.211324865405187, 0.366025403784439,
                       -0.577350269189626, 0.024390243902439);
    vec2 i  = floor(v + dot(v, C.yy));
    vec2 x0 = v - i + dot(i, C.xx);
    vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
    vec2 x1 = x0.xy + C.xx - i1;
    vec2 x2 = x0.xy + C.zz;
    i = mod289(i);
    vec3 p = permute(permute(i.y + vec3(0.0, i1.y, 1.0))
                        + i.x + vec3(0.0, i1.x, 1.0));
    vec3 m = max(0.5 - vec3(dot(x0, x0), dot(x1, x1), dot(x2, x2)), 0.0);
    m = m * m; m = m * m;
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

float fbm2(vec2 p, int octaves, float baseFreq)
{
    float total = 0.0, amp = 1.0, freq = baseFreq, norm = 0.0;
    for (int i = 0; i < 6; ++i)
    {
        if (i >= octaves) break;
        total += amp * snoise(p * freq);
        norm  += amp;
        freq  *= 2.0;
        amp   *= 0.5;
    }
    return total / max(norm, 1e-6);
}

float fbm3(vec3 pos, vec3 nrm, int octaves, float baseFreq)
{
    vec3 w = abs(nrm);
    w /= max(w.x + w.y + w.z, 1e-6);
    float nyz = fbm2(pos.yz, octaves, baseFreq);
    float nxz = fbm2(pos.xz, octaves, baseFreq);
    float nxy = fbm2(pos.xy, octaves, baseFreq);
    return nyz * w.x + nxz * w.y + nxy * w.z;
}

vec3 seedOffset(float seed)
{
    return vec3(fract(seed * 0.00012347) * 100.0,
                fract(seed * 0.00056789) * 100.0,
                fract(seed * 0.00098765) * 100.0);
}

void main(void)
{
    // No atmosphere -> no shell at all (estimator also forces coverage 0 here).
    // cloudParams.z is the runtime 'C' toggle (1 = shell on, 0 = off).
    if (uMyUniformData.atmosphereColor.w < 0.5
        || uMyUniformData.cloudParams.z < 0.5)
    {
        fragColor = vec4(0.0);
        discard;
    }

    vec3 N = normalize(in_eyeNormal);
    vec3 V = normalize(-in_eyePos);
    vec3 L = normalize(in_lightDir);

    float NdotL  = dot(N, L);
    float sunFac = smoothstep(-0.35, 0.45, NdotL);   // day-side mask

    //-------------------------------------------------------------------------
    // (1) Scattering glow -- unchanged from before (additive).
    //-------------------------------------------------------------------------
    float NdotV  = max(dot(N, V), 0.0);
    float fres   = pow(1.0 - NdotV, 2.5);            // sharp limb ring
    float density   = uMyUniformData.atmosphereParams.y;
    float thickness = uMyUniformData.atmosphereParams.x;
    vec3  atmCol    = uMyUniformData.atmosphereColor.rgb;
    float glow      = fres * sunFac * density * (1.0 + thickness * 6.0) * 0.3;
    vec3  glowRGB   = atmCol * glow;

    //-------------------------------------------------------------------------
    // (2) Clouds -- occluding, lit, premultiplied.
    //-------------------------------------------------------------------------
    float coverage     = uMyUniformData.cloudColor.w;
    float cloudAlpha   = 0.0;
    vec3  cloudPremul  = vec3(0.0);

    if (coverage > 0.001)
    {
        float opacity      = uMyUniformData.cloudParams.x;
        float reflectivity = uMyUniformData.cloudParams.y;
        vec3  cloudTint    = uMyUniformData.cloudColor.rgb;

        // Object-space cloud field; slow longitudinal drift over time so the
        // clouds aren't frozen to the surface.
        vec3 nrm   = normalize(in_objectPos);
        vec3 sp    = in_objectPos + seedOffset(uMyUniformData.planetScalars.y);
        sp        += vec3(uMyUniformData.timeSeconds * 0.01, 0.0, 0.0);

        float n    = fbm3(sp * 3.0, nrm, 5, 1.0);
        float n01  = 0.5 + 0.5 * n;                  // -> [0,1]

        // Threshold by coverage; higher coverage -> lower threshold -> more cloud.
        float thr  = 1.0 - coverage;
        cloudAlpha = smoothstep(thr - 0.15, thr + 0.15, n01) * opacity * 0.6;

        // Lighting: diffuse day/night + reflectivity-scaled specular sheen.
        float diff = max(NdotL, 0.0);
        vec3  R    = reflect(-L, N);
        float spec = pow(max(dot(R, V), 0.0), 32.0) * reflectivity * sunFac;

        // Sheen is tinted by the cloud's own colour (iron/silicate clouds
        // reflect their own hue) rather than adding white -- adding white was
        // bleaching the already-pale salt/silicate/water tints toward white.
        // A faint white glint is kept for the brightest specular core only.
        vec3 cloudLit = cloudTint * (0.88 * diff)    // diffuse
                      + cloudTint * spec             // hue-preserving sheen
                      + vec3(spec * spec * 0.25);    // tiny white glint core

        cloudPremul = cloudLit * cloudAlpha;               // premultiply
    }

    // Premultiplied output: clouds occlude (alpha), glow adds on top.
    fragColor = vec4(cloudPremul + glowRGB, cloudAlpha);
}
