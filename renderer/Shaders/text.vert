#version 450 core
#extension GL_ARB_separate_shader_objects : enable

//-----------------------------------------------------------------------------
// text.vert
//
// HUD text. Positions are pre-baked into clip space (NDC) on the CPU by
// updateTextGeometry(), so this is a pure pass-through -- no UBO needed.
// The shared descriptor set still has binding 0 (UBO) + binding 1 (atlas);
// this stage simply doesn't reference them.
//-----------------------------------------------------------------------------

layout (location = 0) in vec2 inPos;   // already in NDC
layout (location = 1) in vec2 inUV;

layout (location = 0) out vec2 outUV;

void main(void)
{
    gl_Position = vec4(inPos, 0.0, 1.0);
    outUV = inUV;
}
