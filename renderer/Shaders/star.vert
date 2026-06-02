#version 450 core
#extension GL_ARB_separate_shader_objects : enable

//-----------------------------------------------------------------------------
// star.vert
//
// Step 6: host star.
//
// Reuses the planet's sphere mesh, but places + scales it via a dedicated
// starModelMatrix (built CPU-side in updateUniformBuffer from the star's
// world position and visual radius). No lighting vectors are emitted -- the
// star is purely emissive, shaded flat in star.frag.
//
// starModelMatrix is appended at the END of the shared UBO so the planet /
// skybox / atmosphere shaders (which don't declare it) keep identical field
// offsets.
//-----------------------------------------------------------------------------

layout (location = 0) in vec4 vPosition;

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

void main(void)
{
    gl_Position = uMyUniformData.projectionMatrix
                * uMyUniformData.viewMatrix
                * uMyUniformData.starModelMatrix
                * vPosition;
}
