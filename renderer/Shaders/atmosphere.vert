#version 450 core
#extension GL_ARB_separate_shader_objects : enable

//-----------------------------------------------------------------------------
// atmosphere.vert
//
// Step 8: atmospheric scattering shell.
//
// We reuse the planet's sphere mesh but scale the vertices up by
// (1 + thickness) in object space so the shell sits just outside the
// planet surface. Front-faces of this shell are what the camera sees from
// outside, and the fragment shader paints a Fresnel-driven glow there.
//
// thickness comes from atmosphereParams.x, computed in the Python pipeline
// from escape-velocity / mass / radius. A floor of 0.03 ensures even thin
// atmospheres produce a visible ring; the shell is drawn with depthTest =
// LESS_OR_EQUAL and depthWrite = FALSE so it composites over the planet
// without z-fighting.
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
} uMyUniformData;

layout (location = 0) out vec3 out_eyePos;
layout (location = 1) out vec3 out_eyeNormal;
layout (location = 2) out vec3 out_lightDir;
layout (location = 3) out vec3 out_objectPos;   // for object-space cloud noise

void main(void)
{
    // Earth's dense atmosphere is ~1.5% of the planet radius; Venus ~5%.
    // thickness_rel from the estimator ranges roughly 0.05..0.12, so a
    // small multiplier keeps the visual shell in realistic territory.
    // Clamped so even thin atmospheres get a visible ring and thick ones
    // don't balloon out.
    float thickness = uMyUniformData.atmosphereParams.x;
    float scale     = 1.0 + clamp(thickness * 0.6, 0.015, 0.05);
    vec4 scaled     = vec4(vPosition.xyz * scale, 1.0);

    mat4 mv         = uMyUniformData.viewMatrix * uMyUniformData.modelMatrix;
    mat3 normalMat  = mat3(transpose(inverse(mv)));

    vec4 eyePos     = mv * scaled;
    out_eyePos      = eyePos.xyz;
    out_eyeNormal   = normalMat * vNormal;
    out_lightDir    = uMyUniformData.lightPosition.xyz - eyePos.xyz;

    // Unit-sphere object-space position -- the cloud field is sampled here so
    // clouds stay locked to the planet's reference frame (and rotate with its
    // spin via modelMatrix), exactly like the surface noise.
    out_objectPos   = vPosition.xyz;

    gl_Position     = uMyUniformData.projectionMatrix * eyePos;
}
