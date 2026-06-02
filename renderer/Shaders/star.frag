#version 450 core
#extension GL_ARB_separate_shader_objects : enable

//-----------------------------------------------------------------------------
// star.frag
//
// Host star: emissive flat colour, no lighting, no noise. Just the star's
// own colour (starColor.rgb, derived from st_teff in the Python pipeline).
// Drawn opaque with depth write so it occludes / is occluded by the planet
// correctly.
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

layout (location = 0) out vec4 fragColor;

void main(void)
{
    fragColor = vec4(uMyUniformData.starColor.rgb, 1.0);
}
