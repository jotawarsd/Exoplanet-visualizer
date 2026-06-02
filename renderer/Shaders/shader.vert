#version 450 core
#extension GL_ARB_separate_shader_objects : enable

//-----------------------------------------------------------------------------
// shader.vert
//
// Step 4 update: also output the object-space surface position so the
// fragment shader can do its procedural planet sampling in the planet's
// own reference frame (independent of camera movement -> no swimming
// continents).
//
// The sphere mesh is a unit-radius sphere centred at the origin, so the
// vertex position IS the surface normal in object space. We pass it once
// and use it for both purposes in the fragment.
//-----------------------------------------------------------------------------

layout (location = 0) in vec4 vPosition;
layout (location = 1) in vec3 vNormal;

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

layout (location = 0) out vec3 out_transformedNormals;
layout (location = 1) out vec3 out_lightDirection;
layout (location = 2) out vec3 out_viewerVector;
layout (location = 3) out vec3 out_objectPos;

void main(void)
{
    gl_Position = uMyUniformData.projectionMatrix
                * uMyUniformData.viewMatrix
                * uMyUniformData.modelMatrix * vPosition;

    // Object-space surface position. Unit sphere, so this is also the
    // surface normal in object space (used as triplanar weights downstream).
    out_objectPos = vPosition.xyz;

    // Lighting vectors. Compute them unconditionally now (cheap, and avoids
    // undefined-output behaviour when L is toggled mid-frame on some drivers).
    vec4 eyeCoordinates = uMyUniformData.viewMatrix
                        * uMyUniformData.modelMatrix * vPosition;
    mat3 normalMatrix = mat3(transpose(inverse(
        uMyUniformData.viewMatrix * uMyUniformData.modelMatrix)));
    out_transformedNormals = normalMatrix * vNormal;
    out_lightDirection = vec3(uMyUniformData.lightPosition) - eyeCoordinates.xyz;
    out_viewerVector = -eyeCoordinates.xyz;
}
