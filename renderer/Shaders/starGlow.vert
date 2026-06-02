#version 450 core
#extension GL_ARB_separate_shader_objects : enable

//-----------------------------------------------------------------------------
// starGlow.vert
//
// Bloom/glow halo for the host star (fake additive bloom). Reuses the sphere
// mesh, scaled up by GLOW_FACTOR around the same starModelMatrix that places
// the actual star. Emits eye-space position + normal so the fragment shader
// can fade the halo out toward its silhouette (a soft, round glow).
//
// Drawn with the dedicated glow pipeline: additive blend, depth test on but
// depth write off, so it brightens the star + sky but is still occluded by
// the planet when the star passes behind it.
//-----------------------------------------------------------------------------

layout (location = 0) in vec4 vPosition;
layout (location = 1) in vec3 vNormal;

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

// How much larger than the star the glow sphere is. ~2.5-3.0 reads as a
// soft halo without swallowing the whole screen when you zoom in.
const float GLOW_FACTOR = 1.5;

layout (location = 0) out vec3 out_eyePos;
layout (location = 1) out vec3 out_eyeNormal;

void main(void)
{
    // Enlarge the sphere around the star's own transform.
    vec4 scaledPos = vec4(vPosition.xyz * GLOW_FACTOR, 1.0);

    mat4 mv        = uMyUniformData.viewMatrix * uMyUniformData.starModelMatrix;
    mat3 normalMat = mat3(transpose(inverse(mv)));

    vec4 eyePos   = mv * scaledPos;
    out_eyePos    = eyePos.xyz;
    out_eyeNormal = normalMat * vNormal;   // vNormal == position on unit sphere

    gl_Position   = uMyUniformData.projectionMatrix * eyePos;
}
