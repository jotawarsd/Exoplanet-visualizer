#version 450 core
#extension GL_ARB_separate_shader_objects : enable

//-----------------------------------------------------------------------------
// text.frag
//
// Samples the glyph atlas (binding 1) and uses its alpha as the text mask.
// The atlas is RGB=white, A=coverage, so we just output white with that
// alpha and let the pipeline's alpha blend composite it over the scene.
//-----------------------------------------------------------------------------

layout (binding = 1) uniform sampler2D uAtlas;

layout (location = 0) in vec2 inUV;
layout (location = 0) out vec4 fragColor;

void main(void)
{
    float a = texture(uAtlas, inUV).a;
    fragColor = vec4(vec3(1.0), a);   // white text
}
