#version 450 core
#extension GL_ARB_separate_shader_objects : enable

//-----------------------------------------------------------------------------
// starGlow.frag
//
// Soft additive glow. The enlarged glow sphere is brightest where it faces
// the camera (over the star core) and fades to zero at its silhouette, so
// the additive accumulation over the dark sky looks like a bloom halo.
//
//   facing = max(dot(N, V), 0)      1 at disc centre, 0 at the glow limb
//   intensity = pow(facing, GLOW_FALLOFF) * GLOW_BOOST
//
// Tuning:
//   GLOW_FALLOFF  higher = tighter glow hugging the star; lower = broader
//   GLOW_BOOST    overall brightness of the halo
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
} uMyUniformData;

layout (location = 0) in vec3 in_eyePos;
layout (location = 1) in vec3 in_eyeNormal;

layout (location = 0) out vec4 fragColor;

const float GLOW_FALLOFF = 2.0;
const float GLOW_BOOST   = 2.0;

void main(void)
{
    vec3  N      = normalize(in_eyeNormal);
    vec3  V      = normalize(-in_eyePos);
    float facing = max(dot(N, V), 0.0);

    float intensity = pow(facing, GLOW_FALLOFF) * GLOW_BOOST;

    fragColor = vec4(uMyUniformData.starColor.rgb * intensity, 1.0);
}
