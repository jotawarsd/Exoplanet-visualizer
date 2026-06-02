#version 450 core
#extension GL_ARB_separate_shader_objects : enable

//-----------------------------------------------------------------------------
// skybox.vert
//
// Step 7: procedural starfield.
//
// Fullscreen triangle generated from gl_VertexIndex (no vertex buffer
// bindings used). The three NDC positions (-1,-1) (3,-1) (-1,3) form a
// triangle that fully covers the [-1,1] clip rectangle in one primitive,
// avoiding the diagonal seam a two-triangle quad would produce.
//
// gl_Position.z is set to 1.0 (far plane) so the planet (drawn later with
// depthWrite enabled and depth < 1.0) always overlays the sky correctly.
//
// We also push the view direction out to the fragment shader by computing
// a world-space ray from the inverse view*projection at each corner. GPU
// interpolation does the per-pixel ray for free.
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

layout (location = 0) out vec3 out_viewDir;

void main(void)
{
    // NDC corners of the fullscreen triangle.
    vec2 positions[3] = vec2[](
        vec2(-1.0, -1.0),
        vec2( 3.0, -1.0),
        vec2(-1.0,  3.0)
    );
    vec2 ndc = positions[gl_VertexIndex];

    // Push to far plane. depthCompareOp = LESS_OR_EQUAL on planet pipeline,
    // and we draw skybox with depth-write off, so any subsequent draw passes
    // the test.
    gl_Position = vec4(ndc, 1.0, 1.0);

    // World-space view direction: unproject this corner's NDC to a far-plane
    // point and a near-plane point, take the difference.
    mat4 invVP = inverse(uMyUniformData.projectionMatrix
                       * uMyUniformData.viewMatrix);
    vec4 wNear = invVP * vec4(ndc, 0.0, 1.0);
    vec4 wFar  = invVP * vec4(ndc, 1.0, 1.0);
    wNear /= wNear.w;
    wFar  /= wFar.w;
    out_viewDir = normalize((wFar - wNear).xyz);
}
