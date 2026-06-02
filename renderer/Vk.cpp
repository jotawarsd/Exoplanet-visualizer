//Global Header Files
#include <Windows.h>
#include <stdio.h>
#include <stdlib.h>
#include <math.h>

//Local Header Files
#include "Vk.h"
#include "Params.h"
#include "./third_party/Sphere/Sphere.h"

//Vulkan header files
#define VK_USE_PLATFORM_WIN32_KHR
#include <vulkan/vulkan.h>

//glm related macros and header files
#define GLM_FORCE_RADIANS
#define GLM_FORCE_DEPTH_0_TO_1
#include "./third_party/glm/glm.hpp"
#include "./third_party/glm/gtc/matrix_transform.hpp"

//Vulkan binaries
#pragma comment (lib, "vulkan-1.lib")
#pragma comment (lib, "./third_party/Sphere/Sphere.lib")

//Global Function Declarations
LRESULT CALLBACK WndProc(HWND, UINT, WPARAM, LPARAM);

//global variable declarations
const char *gpszAppName = "ARTR";

#define X GetSystemMetrics(SM_CXSCREEN)
#define Y GetSystemMetrics(SM_CYSCREEN)
#define WIN_WIDTH 1200
#define WIN_HEIGHT 800

HWND ghwnd = NULL;
BOOL gbFullscreen = FALSE;
BOOL gbWindowMinimized = FALSE;
FILE *gpFile = NULL;
BOOL gbActiveWindow = FALSE;

//-----------------------------------------------------------------------------
// Exoplanet parameter data, loaded from pipeline/data/planets.json at startup.
// g_currentPlanet is the index into g_planets that the renderer should show.
// Step 2 only adds the data + navigation; the renderer still draws the legacy
// red Phong sphere. Step 3 will start feeding these fields into the UBO.
//-----------------------------------------------------------------------------
const char *g_planetsJsonPath = "../data/planets.json";
std::vector<PlanetParams> g_planets;
int g_currentPlanet = 0;

//Vulkan global variables
//instance extension variables
uint32_t enabledInstanceExtensionCount = 0;
const char *enabledInstanceExtensionNames_array[3]; 
//VK_KHR_SURFACE_EXTENSION_NAME, VK_KHR_WIN32_SURFACE_EXTENSION_NAME and (for validation) VK_EXT_DEBUG_REPORT_EXTENSION_NAME == 3 extensions

//instance variables
VkInstance vkInstance = VK_NULL_HANDLE;

//presentation surface variables
VkSurfaceKHR vkSurfaceKHR = VK_NULL_HANDLE;

//vulkan physical device variables
uint32_t physicalDeviceCount = 0;
VkPhysicalDevice *vkPhysicalDevice_array = NULL;
VkPhysicalDevice vkPhysicalDevice_selected = VK_NULL_HANDLE;
uint32_t graphicsQueueFamilyIndex_selected = UINT32_MAX;
VkPhysicalDeviceMemoryProperties vkPhysicalDeviceMemoryProperties;  //to be memset

//device extension variables
uint32_t enabledDeviceExtensionCount = 0;
const char *enabledDeviceExtensionNames_array[1]; 	//VK_KHR_SWAPCHAIN_EXTENSION_NAME

//Vulkan Device
VkDevice vkDevice = VK_NULL_HANDLE;

//Vulkan Queue
VkQueue vkQueue = VK_NULL_HANDLE;

//Color format and color space
VkFormat vkFormat_color = VK_FORMAT_UNDEFINED;
VkColorSpaceKHR vkColorSpaceKHR = VK_COLOR_SPACE_SRGB_NONLINEAR_KHR;

//present mode
VkPresentModeKHR vkPresentModeKHR = VK_PRESENT_MODE_FIFO_KHR;

//Swapchain
int winWidth = WIN_WIDTH;
int winHeight = WIN_HEIGHT;
VkSwapchainKHR vkSwapchainKHR = VK_NULL_HANDLE;
VkExtent2D vkExtent2D_Swapchain;

//Swapchain Images and Image Views
uint32_t swapchainImageCount = UINT32_MAX;
VkImage *swapchainImages_array = NULL;
VkImageView *swapchainImageViews_array = NULL;

//For Depth Image
VkFormat vkFormat_depth = VK_FORMAT_UNDEFINED;
VkImage vkImage_depth = VK_NULL_HANDLE;
VkDeviceMemory vkDeviceMemory_depth = VK_NULL_HANDLE;
VkImageView vkImageView_depth = VK_NULL_HANDLE;

//Command Pool
VkCommandPool vkCommandPool = VK_NULL_HANDLE;

//Command buffers
VkCommandBuffer *vkCommandBuffer_array = NULL;

//Render pass
VkRenderPass vkRenderPass = VK_NULL_HANDLE;

//Frame Buffers
VkFramebuffer *vkFramebuffer_array = NULL;

//Fences and Semaphores
VkSemaphore vkSemaphore_Backbuffer = VK_NULL_HANDLE;
VkSemaphore vkSemaphore_RenderComplete = VK_NULL_HANDLE;

VkFence *vkFence_Array = NULL;

//Clear Color Attachment Values
VkClearColorValue vkClearColorValue;

//Clear Depth Attachment Values
VkClearDepthStencilValue vkClearDepthStencilValue;

BOOL gbInitialized = FALSE;
uint32_t currentImageIndex = UINT32_MAX;

//Sphere related variables
unsigned int numVertices;
unsigned int numElements;

float sphere_vertices[1146];
float sphere_normals[1146];
float sphere_textures[764];
unsigned short sphere_elements[2280];

//Vertex buffer related variables
typedef struct 
{
	VkBuffer vkBuffer;
	VkDeviceMemory vkDeviceMemory;
} VertexData;

//position
VertexData vertexData_position;
VertexData vertexData_normal;
VertexData vertexData_texcoord;
VertexData vertexData_index;

//Uniform related variable declarations
//-----------------------------------------------------------------------------
// MyUniformData -- mirrors the GLSL `myUniformData` UBO 1:1 (std140 layout).
//
// Layout rules we honour:
//   * vec3 in std140 is padded to vec4 -- so every colour is stored as
//     vec4 (xyz = colour, w = a useful scalar packed in).
//   * scalars (float / uint) live in a final vec4 slot so the struct stays
//     16-byte aligned.
//   * The C++ struct uses plain float[4] (not glm::vec4) to keep the layout
//     explicit and to match the existing style.
//
// Field packing (each vec4 = 16 bytes):
//   surfaceLandColor   .xyz = land_color,    .w = land_fraction
//   surfaceWaterColor  .xyz = water_color,   .w = ice_fraction
//   surfaceIceColor    .xyz = ice_color,     .w = land_variation
//   surfaceNoise       .x   = noise_scale,   .y = noise_octaves (as float),
//                      .zw = unused
//   atmosphereColor    .xyz = atmo_color,    .w = present (0 or 1)
//   atmosphereParams   .x   = thickness_rel, .y = density, .zw = unused
//   gasBandColorA      .xyz = band_a,        .w = band_count (as float)
//   gasBandColorB      .xyz = band_b,        .w = turbulence
//   starColor          .xyz = star_color,    .w = luminosity_relative
//   planetScalars      .x   = gaseousBlend,  .y = seed (as float),
//                      .z   = (uint)classification (as float),  .w = unused
//-----------------------------------------------------------------------------
struct MyUniformData
{
	//mvp uniforms
	glm::mat4 modelMatrix;
	glm::mat4 viewMatrix;
	glm::mat4 projectionMatrix;

	//lighting uniforms
	float lightAmbient[4];
	float lightDiffuse[4];
	float lightSpecular[4];
	float lightPosition[4];

	//material uniforms
	float materialAmbient[4];
	float materialDiffuse[4];
	float materialSpecular[4];
	float materialShininess;

	//keypress uniform
	unsigned int lKeyPressed;

	// Wall-clock seconds since renderer start. Used by the skybox shader
	// for star twinkle. Lives in what used to be padding -- after
	// materialShininess + lKeyPressed (8 bytes), so this float lands at
	// offset +8 and the next 4 bytes of padding bring us to the 16-byte
	// boundary that surfaceLandColor (a vec4) needs in std140.
	float timeSeconds;
	float _pad_after_time;

	//-------------------- planet/star/atmosphere/gas params --------------------
	float surfaceLandColor[4];     // .xyz = land RGB,  .w = land_fraction
	float surfaceWaterColor[4];    // .xyz = water RGB, .w = ice_fraction
	float surfaceIceColor[4];      // .xyz = ice RGB,   .w = land_variation
	float surfaceNoise[4];         // .x = scale, .y = octaves, .zw = pad

	float atmosphereColor[4];      // .xyz = colour, .w = present (0/1)
	float atmosphereParams[4];     // .x = thickness, .y = density, .zw = pad

	float gasBandColorA[4];        // .xyz = band A, .w = band_count
	float gasBandColorB[4];        // .xyz = band B, .w = turbulence

	float starColor[4];            // .xyz = star RGB, .w = luminosity_relative

	float planetScalars[4];        // .x = gaseousBlend, .y = seed (float),
	                               // .z = classification (float), .w = pad

	// Host star world transform (Step 6). Appended at the END so the planet /
	// skybox shaders -- which don't declare it -- keep identical std140 offsets
	// for every field above. Read by star.{vert,frag} and the atmosphere shell.
	glm::mat4 starModelMatrix;

	// Cloud params (clouds folded into the atmosphere shell). Read by the
	// atmosphere fragment shader.
	float cloudColor[4];    // .xyz = cloud-top colour, .w = coverage (0..1)
	float cloudParams[4];   // .x = opacity, .y = reflectivity, .zw = pad
};

BOOL bLight = TRUE;
BOOL bAtmosphere = TRUE;   // 'C' toggles the atmosphere shell (and its clouds)

//-----------------------------------------------------------------------------
// Planet rotation (Y-axis). State-polled in update() rather than driven by
// WM_CHAR events:
//   - Polling GetAsyncKeyState() each frame avoids Windows' autorepeat
//     stutter (one immediate event -> ~250 ms pause -> 30 Hz burst).
//   - The angular velocity smoothly lerps toward the *target* velocity each
//     frame, so pressing/releasing Q or E gives an eased start/stop instead
//     of an abrupt jolt. The lerp rate is governed by PLANET_ROT_SMOOTHING
//     (units: 1/seconds; higher = snappier response).
//   - dt comes from GetTickCount64(), so rotation rate is independent of
//     frame rate.
//-----------------------------------------------------------------------------
float anglePlanet            = 0.0f;     // current rotation angle, radians
float gPlanetAngVel          = 0.0f;     // current angular velocity, rad/sec
ULONGLONG gLastUpdateTickMs  = 0;        // 0 = first frame, will be primed
const float PLANET_ROT_RATE      = 1.5f; // top speed when key held, rad/sec
const float PLANET_ROT_SMOOTHING = 2.0f; // higher = quicker accel/decel

//-----------------------------------------------------------------------------
// Orbital camera (Step 9).
//
// The planet stays fixed at the world origin; the camera orbits it on a
// sphere of radius gCamDistance. View matrix is rebuilt every frame via
// glm::lookAt(eye, origin, +Y).
//
//   - Left-mouse drag  -> yaw (azimuth) + pitch (elevation)
//   - Mouse wheel       -> distance (zoom). Replaces the old W/S dolly.
//
// Defaults (yaw=0, pitch=0, distance=2) reproduce the previous fixed view
// exactly: eye at (0,0,2) looking at the origin == planet at view-space
// z = -2, which is where the old translate(0,0,-2) put it.
//-----------------------------------------------------------------------------
float gCamYaw       = 0.0f;          // radians, around world +Y
float gCamPitch     = 0.0f;          // radians, clamped away from the poles
float gCamDistance  = 2.0f;          // world units from the planet centre
const float CAM_MIN_DIST   = 1.05f;  // stop just outside the unit-radius planet
const float CAM_MAX_DIST   = 20.0f;
const float CAM_PITCH_LIMIT = 1.5f;  // ~85.9 deg; keeps lookAt's up vector valid
const float CAM_ORBIT_SENS = 0.005f; // radians per pixel of drag
const float CAM_ZOOM_STEP  = 0.85f;  // multiplicative distance change per notch

// Left-drag state.
BOOL gMouseDragging = FALSE;
int  gLastMouseX    = 0;
int  gLastMouseY    = 0;

//-----------------------------------------------------------------------------
// Host star (Step 6). Fixed world placement; the planet sits at the origin
// and is lit from this position. Visible when you orbit / zoom toward it.
// The light colour (set in updateUniformBuffer) is tinted by the current
// planet's star colour, so the planet is lit by light of the star's hue.
//-----------------------------------------------------------------------------
const float STAR_WORLD_POS[3] = { 8.0f, 3.0f, 8.0f };
const float STAR_RADIUS       = 1.5f;
const float MIN_STAR_DIST = 5.0;
const float MAX_STAR_DIST = 100.0;

struct UniformData
{
	VkBuffer vkBuffer;
	VkDeviceMemory vkDeviceMemory;
};

UniformData uniformData;

//Shader variables
VkShaderModule vkShaderModule_vertex_shader = VK_NULL_HANDLE;
VkShaderModule vkShaderModule_fragment_shader = VK_NULL_HANDLE;
const char *vertexShaderFileName = "shader.vert.spv";
const char *fragmentShaderFileName = "shader.frag.spv";

// Skybox + atmosphere shader modules (steps 7 and 8). Loaded at init from
// pre-compiled SPV files alongside the planet shader.
VkShaderModule vkShaderModule_skybox_vert     = VK_NULL_HANDLE;
VkShaderModule vkShaderModule_skybox_frag     = VK_NULL_HANDLE;
VkShaderModule vkShaderModule_atmosphere_vert = VK_NULL_HANDLE;
VkShaderModule vkShaderModule_atmosphere_frag = VK_NULL_HANDLE;
VkShaderModule vkShaderModule_star_vert       = VK_NULL_HANDLE;
VkShaderModule vkShaderModule_star_frag       = VK_NULL_HANDLE;
VkShaderModule vkShaderModule_starGlow_vert   = VK_NULL_HANDLE;
VkShaderModule vkShaderModule_starGlow_frag   = VK_NULL_HANDLE;
VkShaderModule vkShaderModule_text_vert       = VK_NULL_HANDLE;
VkShaderModule vkShaderModule_text_frag       = VK_NULL_HANDLE;
const char *skyboxVertShaderFileName     = "skybox.vert.spv";
const char *skyboxFragShaderFileName     = "skybox.frag.spv";
const char *atmosphereVertShaderFileName = "atmosphere.vert.spv";
const char *atmosphereFragShaderFileName = "atmosphere.frag.spv";
const char *starVertShaderFileName       = "star.vert.spv";
const char *starFragShaderFileName       = "star.frag.spv";
const char *starGlowVertShaderFileName   = "starGlow.vert.spv";
const char *starGlowFragShaderFileName   = "starGlow.frag.spv";
const char *textVertShaderFileName       = "text.vert.spv";
const char *textFragShaderFileName       = "text.frag.spv";

//Descriptor set layout
VkDescriptorSetLayout vkDescriptorSetLayout = VK_NULL_HANDLE;

//Pipeline Layout
VkPipelineLayout vkPipelineLayout = VK_NULL_HANDLE;

//Descriptor pool
VkDescriptorPool vkDescriptorPool = VK_NULL_HANDLE;

//Descriptor set
VkDescriptorSet vkDescriptorSet = VK_NULL_HANDLE;

//pipeline variables
VkViewport vkViewport;
VkRect2D vkRect2D_scissor;
VkPipeline vkPipeline = VK_NULL_HANDLE;
// Step 7/8 pipelines. Share vkPipelineLayout + vkRenderPass with the planet
// pipeline; they only differ in shader modules, rasterizer / blend / depth
// state, and (for skybox) vertex input layout.
VkPipeline vkPipeline_skybox     = VK_NULL_HANDLE;
VkPipeline vkPipeline_atmosphere = VK_NULL_HANDLE;
VkPipeline vkPipeline_star       = VK_NULL_HANDLE;
VkPipeline vkPipeline_starGlow   = VK_NULL_HANDLE;
VkPipeline vkPipeline_text       = VK_NULL_HANDLE;

//-----------------------------------------------------------------------------
// Texture objects (Step 10: glyph atlas). Filled by createTexture(), which is
// fed a CPU-baked RGBA8 atlas by createFontAtlas(). One texture for now.
//-----------------------------------------------------------------------------
VkImage        vkImage_texture        = VK_NULL_HANDLE;
VkDeviceMemory vkDeviceMemory_texture = VK_NULL_HANDLE;
VkImageView    vkImageView_texture    = VK_NULL_HANDLE;
VkSampler      vkSampler_texture      = VK_NULL_HANDLE;

// Per-glyph atlas metrics for the 95 printable ASCII chars (32..126).
// u0,v0,u1,v1 = the glyph's cell rect in atlas UV space; advance = pen step
// in pixels. Consumed later by the text-geometry builder.
struct Glyph { float u0, v0, u1, v1; int advance; };
Glyph g_glyphs[95];
int   g_atlasCellW = 0;   // cell (and quad) size in pixels
int   g_atlasCellH = 0;
int   g_atlasW     = 0;
int   g_atlasH     = 0;

//-----------------------------------------------------------------------------
// Dynamic HUD text (Step 10). A fixed-capacity vertex buffer of glyph quads,
// persistently mapped and refilled each frame for the current planet label.
// The command buffer always draws TEXT_MAX_VERTS; glyphs beyond the current
// string are written as degenerate (zero) verts so they don't rasterize.
//-----------------------------------------------------------------------------
#define TEXT_MAX_CHARS 128
#define TEXT_MAX_VERTS (TEXT_MAX_CHARS * 6)
struct TextVertex { float pos[2]; float uv[2]; };   // 16-byte stride
VkBuffer       vkBuffer_text       = VK_NULL_HANDLE;
VkDeviceMemory vkDeviceMemory_text = VK_NULL_HANDLE;
void          *g_textMapped        = NULL;          // persistent mapping
const float    TEXT_SCALE          = 0.85f;         // glyph size multiplier

//Validation Layers
BOOL bValidation = TRUE;
uint32_t enabledValidationLayerCount = 0;
const char* enabledValidationLayerNames_array[1];
VkDebugReportCallbackEXT vkDebugReportCallbackEXT = VK_NULL_HANDLE;
PFN_vkDestroyDebugReportCallbackEXT vkDestroyDebugReportCallbackEXT_fnptr = NULL;

//entry point function 
int WINAPI WinMain(HINSTANCE hInstance, HINSTANCE hPrevInstance, LPSTR lpszCmdLine, int iCmdShow)
{
	//function prototypes
	VkResult initialize(void);
	VkResult display(void);
	void update(void);
	void uninitialize(void);

	//variable declarations
	WNDCLASSEX wndclass;
	HWND hwnd;
	MSG msg;
	TCHAR szAppName[255];
	BOOL bDone = FALSE;
	int iRetVal = 0;
	VkResult vkResult = VK_SUCCESS;

	//code
	//File handling
	gpFile = fopen("Log.txt", "w");
	if (gpFile == NULL)
	{
		MessageBox(NULL, TEXT("Creation of Log File Failed. Exiting now!"), TEXT("File I/O Error"), MB_OK | MB_ICONEXCLAMATION);
		exit(0);
	}
	else
	{
		// Unbuffered logging: every fprintf is flushed to disk immediately so
		// that if the process crashes we can see exactly which call was last.
		setvbuf(gpFile, NULL, _IONBF, 0);
		fprintf(gpFile, "WinMain: Log File Created Successfully!\n");
	}

	wsprintf(szAppName, TEXT("%s"), gpszAppName);

	//initialization of WNDCLASSEX
	wndclass.cbSize = sizeof(WNDCLASSEX);
	wndclass.style = CS_HREDRAW | CS_VREDRAW | CS_OWNDC;
	wndclass.cbClsExtra = 0;
	wndclass.cbWndExtra = 0;
	wndclass.lpfnWndProc = WndProc;
	wndclass.hInstance = hInstance;
	wndclass.hbrBackground = (HBRUSH)GetStockObject(BLACK_BRUSH);
	wndclass.hIcon = LoadIcon(hInstance, MAKEINTRESOURCE(MYICON));
	wndclass.hCursor = LoadCursor(NULL, IDC_ARROW);
	wndclass.lpszClassName = szAppName;
	wndclass.lpszMenuName = NULL;
	wndclass.hIconSm = LoadIcon(hInstance, MAKEINTRESOURCE(MYICON));

	//Register above class
	RegisterClassEx(&wndclass);

	//Creating the window
	hwnd = CreateWindowEx(
		WS_EX_APPWINDOW,
		szAppName,
		TEXT("SDJ - Vulkan"),
		WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN | WS_CLIPSIBLINGS | WS_VISIBLE,
		X / 2 - (WIN_WIDTH / 2),
		Y / 2 - (WIN_HEIGHT / 2),
		WIN_WIDTH,
		WIN_HEIGHT,
		NULL,
		NULL,
		hInstance,
		NULL
	);	

	ghwnd = hwnd;

	//initialize
	vkResult = initialize();
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "\nWinMain: initialize() Failed!!\n");
		DestroyWindow(hwnd);
		hwnd = NULL;
	}
	else
	{
		fprintf(gpFile, "\nWinMain: initialize() Successful!!\n");
	}

	//Show Window
	ShowWindow(hwnd, iCmdShow);
	SetForegroundWindow(hwnd);
	SetFocus(hwnd);

	//Game Loop
	while (bDone == FALSE)
	{
		if (PeekMessage(&msg, NULL, 0, 0, PM_REMOVE))
		{
			if (msg.message == WM_QUIT)
				bDone = TRUE;
			else
			{
				TranslateMessage(&msg);
				DispatchMessage(&msg);
			}
		}
		else
		{
			if (gbActiveWindow == TRUE)
			{
				//display and update the scene
				if (gbWindowMinimized == FALSE)
				{
					vkResult = display();
					if (vkResult != VK_FALSE && vkResult != VK_SUCCESS && vkResult != VK_ERROR_OUT_OF_DATE_KHR && vkResult != VK_SUBOPTIMAL_KHR)
					{
						fprintf(gpFile, "\nWinMain: Call to display failed\n");
						bDone = TRUE;
					}
					update();
				}
			}
		}
	}

	uninitialize();
	return ((int)msg.wParam);
}

//Callback Function
LRESULT CALLBACK WndProc(HWND hwnd, UINT iMsg, WPARAM wParam, LPARAM lParam)
{
	//Function Prototypes
	void ToggleFullscreen(void);
	VkResult resize(int width, int height);
	void uninitialize(void);
	void LogCurrentPlanet(void);
	void ReloadPlanetsJson(void);

	//variable declarations
	VkResult vkResult = VK_SUCCESS;

	//code
	switch(iMsg)
	{
	case WM_SETFOCUS:
		gbActiveWindow = TRUE;
		break;

	case WM_KILLFOCUS:
		gbActiveWindow = FALSE;
		break;

	case WM_ERASEBKGND:
		break;

	case WM_CHAR:
		switch (wParam)
		{
		case 'F':
		case 'f':
			ToggleFullscreen();
			break;
		case 'L':
		case 'l':
			if (bLight == FALSE)
				bLight = TRUE;
			else
				bLight = FALSE;
			break;
		case 'C':
		case 'c':
			// Toggle the atmosphere shell (which also carries the clouds).
			bAtmosphere = bAtmosphere ? FALSE : TRUE;
			break;
		// NOTE: Q and E are intentionally NOT handled here. They are polled
		// every frame in update() via GetAsyncKeyState() so the rotation is
		// smooth and frame-rate independent (see globals near anglePlanet).
		case 'R':
		case 'r':
			// Hot-reload planets.json without restarting the renderer.
			ReloadPlanetsJson();
			break;
		default:
			break;
		}
		break;	// NOTE: this break was missing -- WM_CHAR was falling through
				// into WM_KEYDOWN. Adding it now since we rely on per-message
				// handling for the navigation keys below.

	case WM_KEYDOWN:
		switch (wParam)
		{
		case 27:
			DestroyWindow(hwnd);
			break;
		case VK_LEFT:
			// Previous planet (wraps around).
			if (!g_planets.empty())
			{
				g_currentPlanet = (g_currentPlanet - 1 + (int)g_planets.size())
				                  % (int)g_planets.size();
				LogCurrentPlanet();
			}
			break;
		case VK_RIGHT:
			// Next planet (wraps around).
			if (!g_planets.empty())
			{
				g_currentPlanet = (g_currentPlanet + 1)
				                  % (int)g_planets.size();
				LogCurrentPlanet();
			}
			break;
		default:
			break;
		}
		break;

	//-------------------------------------------------------------------------
	// Orbital camera input (Step 9).
	//   LMB down/up + drag -> yaw / pitch
	//   wheel              -> zoom (distance)
	// GET_X/Y_LPARAM equivalents are hand-rolled as (short) casts so we don't
	// need windowsx.h; the signed cast handles negative coords on multi-mon.
	//-------------------------------------------------------------------------
	case WM_LBUTTONDOWN:
		gMouseDragging = TRUE;
		gLastMouseX = (int)(short)LOWORD(lParam);
		gLastMouseY = (int)(short)HIWORD(lParam);
		SetCapture(hwnd);   // keep getting WM_MOUSEMOVE even outside the window
		break;

	case WM_LBUTTONUP:
		gMouseDragging = FALSE;
		ReleaseCapture();
		break;

	case WM_MOUSEMOVE:
		if (gMouseDragging)
		{
			int x = (int)(short)LOWORD(lParam);
			int y = (int)(short)HIWORD(lParam);
			int dx = x - gLastMouseX;
			int dy = y - gLastMouseY;
			gLastMouseX = x;
			gLastMouseY = y;

			// Drag right -> orbit one way; drag down -> tilt. Flip either
			// sign here if the feel is inverted for your taste.
			gCamYaw   -= (float)dx * CAM_ORBIT_SENS;
			gCamPitch += (float)dy * CAM_ORBIT_SENS;

			// Clamp pitch away from the poles so lookAt's up vector never
			// becomes parallel to the view direction (which flips the image).
			if (gCamPitch >  CAM_PITCH_LIMIT) gCamPitch =  CAM_PITCH_LIMIT;
			if (gCamPitch < -CAM_PITCH_LIMIT) gCamPitch = -CAM_PITCH_LIMIT;
		}
		break;

	case WM_MOUSEWHEEL:
		{
			int delta = (int)(short)HIWORD(wParam);  // +/-120 per notch
			if (delta > 0)       gCamDistance *= CAM_ZOOM_STEP;  // scroll up = zoom in
			else if (delta < 0)  gCamDistance /= CAM_ZOOM_STEP;  // scroll down = zoom out
			if (gCamDistance < CAM_MIN_DIST) gCamDistance = CAM_MIN_DIST;
			if (gCamDistance > CAM_MAX_DIST) gCamDistance = CAM_MAX_DIST;
		}
		break;

	case WM_SIZE:
		if (wParam == SIZE_MINIMIZED)
		{
			gbWindowMinimized = TRUE;
		}
		else
		{
			resize(LOWORD(lParam), HIWORD(lParam));
			gbWindowMinimized = FALSE;
		}
		break;

	case WM_DESTROY:
		PostQuitMessage(0);
		break;
	
	case WM_CLOSE:
		DestroyWindow(hwnd);
		break;
	
	default:
		break;
	}

	return DefWindowProc(hwnd, iMsg, wParam, lParam);
}

void ToggleFullscreen(void)
{
	//variable declarations
	static DWORD dwStyle;
	static WINDOWPLACEMENT wp;
	MONITORINFO mi;
	LONG left, top, width, height;
	
	//code
	wp.length = sizeof(WINDOWPLACEMENT);

	if (gbFullscreen == FALSE)
	{
		dwStyle = GetWindowLong(ghwnd, GWL_STYLE);
		if (dwStyle & WS_OVERLAPPEDWINDOW)
		{
			mi.cbSize = sizeof(MONITORINFO);

			if (GetWindowPlacement(ghwnd, &wp) && GetMonitorInfo(MonitorFromWindow(ghwnd, MONITORINFOF_PRIMARY), &mi))
			{
				SetWindowLong(ghwnd, GWL_STYLE, dwStyle & ~WS_OVERLAPPEDWINDOW);

				left = mi.rcMonitor.left;
				top = mi.rcMonitor.top;
				width = mi.rcMonitor.right - mi.rcMonitor.left;
				height = mi.rcMonitor.bottom - mi.rcMonitor.top;

				SetWindowPos(ghwnd, HWND_TOP, left, top, width, height, SWP_NOZORDER | SWP_FRAMECHANGED);
			}

			ShowCursor(FALSE);
			gbFullscreen = TRUE;
		}
	}
	else
	{
		SetWindowLong(ghwnd, GWL_STYLE, dwStyle | WS_OVERLAPPEDWINDOW);
		SetWindowPlacement(ghwnd, &wp);
		SetWindowPos(ghwnd, HWND_TOP, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOOWNERZORDER | SWP_NOZORDER | SWP_NOSIZE | SWP_FRAMECHANGED);
		ShowCursor(TRUE);
		gbFullscreen = FALSE;
	}
}

//-----------------------------------------------------------------------------
// LogCurrentPlanet
//   Convenience that writes the index/name/class of g_planets[g_currentPlanet]
//   to gpFile. Called whenever the user navigates so the log doubles as a
//   trace of what's on screen.
//-----------------------------------------------------------------------------
void LogCurrentPlanet(void)
{
	if (g_planets.empty())
	{
		fprintf(gpFile, "Planet: <none loaded>\n");
		if (ghwnd != NULL)
			SetWindowTextA(ghwnd, "SDJ - Vulkan  |  <no planets loaded>");
		return;
	}
	const PlanetParams &p = g_planets[g_currentPlanet];
	const char *clsStr =
		(p.classification == PlanetClass::Terrestrial) ? "terrestrial" :
		(p.classification == PlanetClass::Gaseous)     ? "gaseous"     : "unknown";
	fprintf(gpFile, "Planet [%d/%zu]: %-32s  (%s, blend=%.2f)\n",
	        g_currentPlanet + 1, g_planets.size(), p.name, clsStr,
	        p.gaseous_blend);

	// Diagnostic: also push the planet info into the window title bar so we
	// can see it without tabbing to Log.txt. Bypass the UNICODE/TCHAR macro
	// path by calling the ...A variant directly -- planet names are stored
	// as char[] in PlanetParams.
	if (ghwnd != NULL)
	{
		char title[256];
		snprintf(title, sizeof(title),
		         "SDJ - Vulkan  |  %s  [%s]  (%d / %d)",
		         p.name, clsStr,
		         g_currentPlanet + 1, (int)g_planets.size());
		SetWindowTextA(ghwnd, title);
	}
}

//-----------------------------------------------------------------------------
// ReloadPlanetsJson
//   Re-reads planets.json into g_planets while the app is running. Clamps
//   g_currentPlanet so it stays inside the new vector. Triggered by the 'R'
//   key so a re-run of the Python pipeline is reflected without restarting.
//-----------------------------------------------------------------------------
void ReloadPlanetsJson(void)
{
	fprintf(gpFile, "ReloadPlanetsJson: re-reading %s ...\n", g_planetsJsonPath);
	std::vector<PlanetParams> fresh;
	if (!LoadPlanets(g_planetsJsonPath, fresh) || fresh.empty())
	{
		fprintf(gpFile, "ReloadPlanetsJson: reload FAILED, keeping previous %zu planets\n",
		        g_planets.size());
		return;
	}
	g_planets.swap(fresh);
	if (g_currentPlanet >= (int)g_planets.size())
		g_currentPlanet = (int)g_planets.size() - 1;
	if (g_currentPlanet < 0)
		g_currentPlanet = 0;
	LogCurrentPlanet();
}

VkResult initialize(void)
{
	//Function declarations
	VkResult createVulkanInstance(void);
	VkResult getSupportedSurface(void);
	VkResult getPhysicalDevice(void);
	VkResult printVkInfo(void);
	VkResult createVulkanDevice(void);
	void getDeviceQueue(void);
	VkResult createSwapchain(VkBool32);
	VkResult createImagesAndImageViews(void);
	VkResult createCommandPool(void);
	VkResult createCommandBuffers(void);
	VkResult createVertexBuffers(void);
	VkResult createIndexBuffer(void);
	VkResult createUniformBuffer(void);
	VkResult createShader(const char *, VkShaderModule *);
	VkResult createDescriptorSetLayout(void);
	VkResult createPipelineLayout(void);
	VkResult createDescriptorPool(void);
	VkResult createDescriptorSet(void);
	VkResult createRenderPass(void);
	VkResult createPipeline(void);
	VkResult createFramebuffers(void);
	VkResult createSemaphores(void);
	VkResult createFences(void);
	VkResult buildCommandBuffers(void);
	void LogCurrentPlanet(void);

	//variable declarations
	VkResult vkResult = VK_SUCCESS;

	//code
	fprintf(gpFile, "\n\n----------INITIALIZE() START----------\n\n");

	//-------------------------------------------------------------------------
	// Load exoplanet parameters BEFORE Vulkan setup. If this fails the program
	// has nothing to render, so bail with INITIALIZATION_FAILED.
	//-------------------------------------------------------------------------
	if (!LoadPlanets(g_planetsJsonPath, g_planets) || g_planets.empty())
	{
		fprintf(gpFile, "initialize: LoadPlanets() Failed for %s -- nothing to render\n",
		        g_planetsJsonPath);
		return VK_ERROR_INITIALIZATION_FAILED;
	}
	fprintf(gpFile, "initialize: LoadPlanets() loaded %zu planets\n", g_planets.size());
	g_currentPlanet = 0;
	LogCurrentPlanet();

	//create vulkan instance
	vkResult = createVulkanInstance();
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "initialize: createVulkanInstance() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "initialize: createVulkanInstance() Successful!!\n");
	}

	//create vulkan presentation surface
	vkResult = getSupportedSurface();
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "initialize: getSupportedSurface() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "initialize: getSupportedSurface() Successful!!\n");
	}

	//select required physical device and it's queue family index.
	vkResult = getPhysicalDevice();
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "initialize: getPhysicalDevice() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "initialize: getPhysicalDevice() Successful!!\n");
	}

	//print Vulkan Info
	vkResult = printVkInfo();
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "initialize: printVkInfo() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "initialize: printVkInfo() Successful!!\n");
	}

	//Create Vulkan Device
	vkResult = createVulkanDevice();
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "initialize: createVulkanDevice() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "initialize: createVulkanDevice() Successful!!\n");
	}

	//get device queue
	getDeviceQueue();

	//create Swapchain
	vkResult = createSwapchain(VK_FALSE);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "initialize: createSwapchain() Failed (ERROR: %d)!!\n", vkResult);    //specifically mentioned here to print vkResult 
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "initialize: createSwapchain() Successful!!\n");
	}

	//Get Swapchain Images and create Image Views
	vkResult = createImagesAndImageViews();
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "initialize: createImagesAndImageViews() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "initialize: createImagesAndImageViews() Successful!!\n");
	}

	//create command pool
	vkResult = createCommandPool();
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "initialize: createCommandPool() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "initialize: createCommandPool() Successful!!\n");
	}

	//create command buffers
	vkResult = createCommandBuffers();
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "initialize: createCommandBuffers() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "initialize: createCommandBuffers() Successful!!\n");
	}

	//get sphere vertex data
	getSphereVertexData(sphere_vertices, sphere_normals, sphere_textures, sphere_elements);
    numVertices = getNumberOfSphereVertices();
    numElements = getNumberOfSphereElements();

	//create vertex buffers
	vkResult = createVertexBuffers();
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "initialize: createVertexBuffers() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "initialize: createVertexBuffers() Successful!!\n");
	}

	vkResult = createIndexBuffer();
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "initialize: createIndexBuffer() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "initialize: createIndexBuffer() Successful!!\n");
	}

	// Bake the glyph atlas and upload it (Step 10 foundation). Needs the
	// command pool + queue, both valid by now. The texture isn't wired into
	// a descriptor yet -- that comes with the text pipeline in a later step.
	VkResult createFontAtlas(void);
	vkResult = createFontAtlas();
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "initialize: createFontAtlas() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "initialize: createFontAtlas() Successful!!\n");
	}

	// Dynamic HUD text vertex buffer (Step 10).
	VkResult createTextVertexBuffer(void);
	vkResult = createTextVertexBuffer();
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "initialize: createTextVertexBuffer() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "initialize: createTextVertexBuffer() Successful!!\n");
	}

	//create uniform buffer
	vkResult = createUniformBuffer();
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "initialize: createUniformBuffer() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "initialize: createUniformBuffer() Successful!!\n");
	}

	//create vertex shader
	vkResult = createShader(vertexShaderFileName, &vkShaderModule_vertex_shader);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "initialize: createShaders() Failed for Vertex Shader (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "initialize: createShaders() Successful for Vertex Shader!!\n");
	}

	//create fragment shader
	vkResult = createShader(fragmentShaderFileName, &vkShaderModule_fragment_shader);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "initialize: createShaders() Failed for Fragment Shader (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "initialize: createShaders() Successful for Fragment Shader!!\n");
	}

	// Skybox + atmosphere shader modules (steps 7 & 8). Same createShader()
	// helper; failures here are non-fatal for the planet pipeline but we
	// still abort so the dev sees the issue immediately.
	vkResult = createShader(skyboxVertShaderFileName, &vkShaderModule_skybox_vert);
	if (vkResult != VK_SUCCESS) { fprintf(gpFile, "initialize: createShaders() Failed for skybox.vert (ERROR: %d)!!\n", vkResult); return vkResult; }
	fprintf(gpFile, "initialize: createShaders() Successful for skybox.vert!!\n");

	vkResult = createShader(skyboxFragShaderFileName, &vkShaderModule_skybox_frag);
	if (vkResult != VK_SUCCESS) { fprintf(gpFile, "initialize: createShaders() Failed for skybox.frag (ERROR: %d)!!\n", vkResult); return vkResult; }
	fprintf(gpFile, "initialize: createShaders() Successful for skybox.frag!!\n");

	vkResult = createShader(atmosphereVertShaderFileName, &vkShaderModule_atmosphere_vert);
	if (vkResult != VK_SUCCESS) { fprintf(gpFile, "initialize: createShaders() Failed for atmosphere.vert (ERROR: %d)!!\n", vkResult); return vkResult; }
	fprintf(gpFile, "initialize: createShaders() Successful for atmosphere.vert!!\n");

	vkResult = createShader(atmosphereFragShaderFileName, &vkShaderModule_atmosphere_frag);
	if (vkResult != VK_SUCCESS) { fprintf(gpFile, "initialize: createShaders() Failed for atmosphere.frag (ERROR: %d)!!\n", vkResult); return vkResult; }
	fprintf(gpFile, "initialize: createShaders() Successful for atmosphere.frag!!\n");

	vkResult = createShader(starVertShaderFileName, &vkShaderModule_star_vert);
	if (vkResult != VK_SUCCESS) { fprintf(gpFile, "initialize: createShaders() Failed for star.vert (ERROR: %d)!!\n", vkResult); return vkResult; }
	fprintf(gpFile, "initialize: createShaders() Successful for star.vert!!\n");

	vkResult = createShader(starFragShaderFileName, &vkShaderModule_star_frag);
	if (vkResult != VK_SUCCESS) { fprintf(gpFile, "initialize: createShaders() Failed for star.frag (ERROR: %d)!!\n", vkResult); return vkResult; }
	fprintf(gpFile, "initialize: createShaders() Successful for star.frag!!\n");

	vkResult = createShader(starGlowVertShaderFileName, &vkShaderModule_starGlow_vert);
	if (vkResult != VK_SUCCESS) { fprintf(gpFile, "initialize: createShaders() Failed for starGlow.vert (ERROR: %d)!!\n", vkResult); return vkResult; }
	fprintf(gpFile, "initialize: createShaders() Successful for starGlow.vert!!\n");

	vkResult = createShader(starGlowFragShaderFileName, &vkShaderModule_starGlow_frag);
	if (vkResult != VK_SUCCESS) { fprintf(gpFile, "initialize: createShaders() Failed for starGlow.frag (ERROR: %d)!!\n", vkResult); return vkResult; }
	fprintf(gpFile, "initialize: createShaders() Successful for starGlow.frag!!\n");

	vkResult = createShader(textVertShaderFileName, &vkShaderModule_text_vert);
	if (vkResult != VK_SUCCESS) { fprintf(gpFile, "initialize: createShaders() Failed for text.vert (ERROR: %d)!!\n", vkResult); return vkResult; }
	fprintf(gpFile, "initialize: createShaders() Successful for text.vert!!\n");

	vkResult = createShader(textFragShaderFileName, &vkShaderModule_text_frag);
	if (vkResult != VK_SUCCESS) { fprintf(gpFile, "initialize: createShaders() Failed for text.frag (ERROR: %d)!!\n", vkResult); return vkResult; }
	fprintf(gpFile, "initialize: createShaders() Successful for text.frag!!\n");

	//create descriptor set layout
	vkResult = createDescriptorSetLayout();
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "initialize: createDescriptorSetLayout() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "initialize: createDescriptorSetLayout() Successful!!\n");
	}

	//create pipeline layout
	vkResult = createPipelineLayout();
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "initialize: createPipelineLayout() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "initialize: createPipelineLayout() Successful!!\n");
	}

	//create descriptor pool
	vkResult = createDescriptorPool();
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "initialize: createDescriptorPool() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "initialize: createDescriptorPool() Successful!!\n");
	}

	//create descriptor set
	vkResult = createDescriptorSet();
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "initialize: createDescriptorSet() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "initialize: createDescriptorSet() Successful!!\n");
	}

	//create renderPass(es)
	vkResult = createRenderPass();
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "initialize: createRenderPass() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "initialize: createRenderPass() Successful!!\n");
	}

	//create vulkan pipeline
	vkResult = createPipeline();
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "initialize: createPipeline() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "initialize: createPipeline() Successful!!\n");
	}

	// Skybox + atmosphere pipelines (steps 7 & 8). Share layout / render
	// pass / viewport with the planet pipeline.
	VkResult createAuxPipelines(void);
	vkResult = createAuxPipelines();
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "initialize: createAuxPipelines() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	fprintf(gpFile, "initialize: createAuxPipelines() Successful!!\n");

	//create Framebuffers
	vkResult = createFramebuffers();
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "initialize: createFramebuffers() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "initialize: createFramebuffers() Successful!!\n");
	}

	//create semaphores
	vkResult = createSemaphores();
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "initialize: createSemaphores() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "initialize: createSemaphores() Successful!!\n");
	}

	//create Fences
	vkResult = createFences();
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "initialize: createFences() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "initialize: createFences() Successful!!\n");
	}

	//Initialize clear color values
	memset((void *)&vkClearColorValue, 0, sizeof(VkClearColorValue));

	//Clear screen with blue color (analogous to glClearColor() in OpenGL)
	vkClearColorValue.float32[0] = 0.0f;
	vkClearColorValue.float32[1] = 0.0f;
	vkClearColorValue.float32[2] = 0.0f;
	vkClearColorValue.float32[3] = 1.0f;

	//set default clear depth value
	memset((void *)&vkClearDepthStencilValue, 0, sizeof(VkClearDepthStencilValue));
	vkClearDepthStencilValue.depth = 1.0f;	//float

	//set default clear stencil value
	vkClearDepthStencilValue.stencil = 0;	//uint32_t

	//Build Command buffers
	vkResult = buildCommandBuffers();
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "initialize: buildCommandBuffers() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "initialize: buildCommandBuffers() Successful!!\n");
	}

	//Initialization Completed!!
	gbInitialized = TRUE;
	fprintf(gpFile, "\ninitialize: Vulkan Initialization Completed Successfully!!\n");

	fprintf(gpFile, "\n\n----------INITIALIZE() END----------\n\n");

	return vkResult;
}

VkResult resize(int width, int height)
{
	//Function declarations	
	VkResult createSwapchain(VkBool32);
	VkResult createImagesAndImageViews(void);
	VkResult createCommandBuffers(void);
	VkResult createRenderPass(void);
	VkResult createPipelineLayout(void);
	VkResult createPipeline(void);
	VkResult createFramebuffers(void);
	VkResult buildCommandBuffers(void);
		
	//variable declarations
	VkResult vkResult = VK_SUCCESS;

	//code
	if (height <= 0)
		height = 1;

	//check gbInitialized variable's status
	if (gbInitialized == FALSE)
	{
		fprintf(gpFile, "\nresize: initialization incomplete or failed. Exiting now!!\n");
		vkResult = VK_ERROR_INITIALIZATION_FAILED;
		return vkResult;
	}

	//as recreation of swapchain is needed, we are going to repeat certain initialization steps here. Hence, set gbInitialized as false
	gbInitialized = FALSE;

	//set global winWidth and winHeight variables
	winWidth = width;
	winHeight = height;

	//wait for device to complete inhand tasks
	if (vkDevice)
	{
		vkDeviceWaitIdle(vkDevice);
	}

	//check presence of swapchain
	if (vkSwapchainKHR == VK_NULL_HANDLE)
	{
		fprintf(gpFile, "\nresize: swapchain is null, cannot proceed\n");
		vkResult = VK_ERROR_INITIALIZATION_FAILED;
		return vkResult;
	}

	//Destroy frame buffers
	for (uint32_t i = 0; i < swapchainImageCount; i++)
	{
		vkDestroyFramebuffer(vkDevice, vkFramebuffer_array[i], NULL);
		fprintf(gpFile, "\nresize: Vulkan Frame Buffer destroyed successfully!\n");
	}

	if (vkFramebuffer_array)
	{
		free(vkFramebuffer_array);
		vkFramebuffer_array = NULL;
		fprintf(gpFile, "\nresize: Vulkan Frame Buffer Array freed successfully!\n");
	}

	//Destroy Pipeline
	if (vkPipeline_text)
	{
		vkDestroyPipeline(vkDevice, vkPipeline_text, NULL);
		vkPipeline_text = VK_NULL_HANDLE;
		fprintf(gpFile, "\nresize: Text pipeline destroyed successfully!\n");
	}
	if (vkPipeline_starGlow)
	{
		vkDestroyPipeline(vkDevice, vkPipeline_starGlow, NULL);
		vkPipeline_starGlow = VK_NULL_HANDLE;
		fprintf(gpFile, "\nresize: Star glow pipeline destroyed successfully!\n");
	}
	if (vkPipeline_star)
	{
		vkDestroyPipeline(vkDevice, vkPipeline_star, NULL);
		vkPipeline_star = VK_NULL_HANDLE;
		fprintf(gpFile, "\nresize: Star pipeline destroyed successfully!\n");
	}
	if (vkPipeline_atmosphere)
	{
		vkDestroyPipeline(vkDevice, vkPipeline_atmosphere, NULL);
		vkPipeline_atmosphere = VK_NULL_HANDLE;
		fprintf(gpFile, "\nresize: Atmosphere pipeline destroyed successfully!\n");
	}
	if (vkPipeline_skybox)
	{
		vkDestroyPipeline(vkDevice, vkPipeline_skybox, NULL);
		vkPipeline_skybox = VK_NULL_HANDLE;
		fprintf(gpFile, "\nresize: Skybox pipeline destroyed successfully!\n");
	}
	if (vkPipeline)
	{
		vkDestroyPipeline(vkDevice, vkPipeline, NULL);
		vkPipeline = VK_NULL_HANDLE;
		fprintf(gpFile, "\nresize: Vulkan Pipeline destroyed successfully!\n");
	}

	//Destroy render pass
	if (vkRenderPass)
	{
		vkDestroyRenderPass(vkDevice, vkRenderPass, NULL);
		vkRenderPass = VK_NULL_HANDLE;
		fprintf(gpFile, "\nresize: vkDestroyRenderPass - Vulkan Render Pass destroyed successfully!\n");
	}

	//destroy pipeline layout
	if (vkPipelineLayout)
	{
		vkDestroyPipelineLayout(vkDevice, vkPipelineLayout, NULL);
		vkPipelineLayout = VK_NULL_HANDLE;
		fprintf(gpFile, "\nresize: vkDestroyPipelineLayout - Vulkan Pipeline Layout destroyed successfully!\n");
	}

	//Destroy Command buffers
	for (uint32_t i = 0; i < swapchainImageCount; i++)
	{
		vkFreeCommandBuffers(vkDevice, vkCommandPool, 1, &vkCommandBuffer_array[i]);
		fprintf(gpFile, "\nresize: vkFreeCommandBuffers - Vulkan Command Buffers freed successfully!\n");
	}

	if (vkCommandBuffer_array)
	{
		free(vkCommandBuffer_array);
		vkCommandBuffer_array = NULL;
	}

	//Free depth image and image views
	if (vkImageView_depth)
	{
		vkDestroyImageView(vkDevice, vkImageView_depth, NULL);
		vkImageView_depth = VK_NULL_HANDLE;
	}

	if (vkDeviceMemory_depth)
	{
		vkFreeMemory(vkDevice, vkDeviceMemory_depth, NULL);
		vkDeviceMemory_depth = VK_NULL_HANDLE;
	}

	if (vkImage_depth)
	{
		vkDestroyImage(vkDevice, vkImage_depth, NULL);
		vkImage_depth = VK_NULL_HANDLE;
	}

	//Free swapchain image views
	for (uint32_t i = 0; i < swapchainImageCount; i++)
	{
		vkDestroyImageView(vkDevice, swapchainImageViews_array[i], NULL);
		fprintf(gpFile, "\nresize: vkDestroyImageView - Swapchain Image View %d destroyed!!\n", i);
	}

	if (swapchainImageViews_array)
	{
		free(swapchainImageViews_array);
		swapchainImageViews_array = NULL;
	}

	if (swapchainImages_array)
	{
		free(swapchainImages_array);
		swapchainImages_array = NULL;
	}

	//destroy vulkan swapchain
	if (vkSwapchainKHR)
	{
		vkDestroySwapchainKHR(vkDevice, vkSwapchainKHR, NULL);
		vkSwapchainKHR = VK_NULL_HANDLE;
		fprintf(gpFile, "\nresize: vkDestroySwapchainKHR - Vulkan Swapchain destroyed successfully!\n");
	}

	//-----------------------------------------------------------------------
	//-------------------- RECREATE SWAPCHAIN FOR RESIZE --------------------
	//-----------------------------------------------------------------------

	//create Swapchain
	vkResult = createSwapchain(VK_FALSE);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "\nresize: createSwapchain() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	
	//Get Swapchain Images and create Image Views
	vkResult = createImagesAndImageViews();
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "\nresize: createImagesAndImageViews() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}

	//create command buffers
	vkResult = createCommandBuffers();
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "\nresize: createCommandBuffers() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}

	//create renderPass(es)
	vkResult = createRenderPass();
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "\nresize: createRenderPass() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	
	//create pipeline layout
	vkResult = createPipelineLayout();
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "\nresize: createPipelineLayout() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}

	//create vulkan pipeline
	vkResult = createPipeline();
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "\nresize: createPipeline() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}

	// Skybox + atmosphere pipelines (rebuilt because they reference the
	// recreated render pass / viewport).
	VkResult createAuxPipelines(void);
	vkResult = createAuxPipelines();
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "\nresize: createAuxPipelines() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}

	//create Framebuffers
	vkResult = createFramebuffers();
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "\nresize: createFramebuffers() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}

	//Build Command buffers
	vkResult = buildCommandBuffers();
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "\nresize: buildCommandBuffers() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}

	gbInitialized = TRUE;
	return vkResult;
}

VkResult display(void)
{
	//function prototypes
	VkResult resize(int, int);
	VkResult updateUniformBuffer(void);

	//variable declarations
	VkResult vkResult = VK_SUCCESS;

	//code
	//if control comes here before initialization is completed, return FALSE
	if (gbInitialized == FALSE)
	{
		fprintf(gpFile, "\ndisplay: Initialization not complete, exiting now!!\n");
		return (VkResult)VK_FALSE;
	}

	//update uniform buffer before submitting the queue
	vkResult = updateUniformBuffer();
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "\ndisplay: updateUniformBuffer() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}

	// Rebuild the HUD text for the current planet (Step 10). Same race-safe
	// spot as the UBO update: before submit, and the per-frame vkDeviceWaitIdle
	// guarantees the GPU isn't mid-read of the text VB.
	{
		void updateTextGeometry(const char *str);
		char label[TEXT_MAX_CHARS + 1];
		if (!g_planets.empty())
		{
			const PlanetParams &p = g_planets[g_currentPlanet];
			const char *clsStr =
				(p.classification == PlanetClass::Terrestrial) ? "terrestrial" :
				(p.classification == PlanetClass::Gaseous)     ? "gaseous"     : "unknown";

			// Distance: stored in parsecs; show light-years (1 pc = 3.26156 ly).
			char distLine[48];
			if (p.distance_pc == p.distance_pc && p.distance_pc > 0.0f)  // not NaN
				snprintf(distLine, sizeof(distLine), "Distance: %.1f ly",
				         p.distance_pc * 3.26156f);
			else
				snprintf(distLine, sizeof(distLine), "Distance: unknown");

			snprintf(label, sizeof(label),
			         "%s  [%s]\nHost: %s\n%s",
			         p.name, clsStr, p.hostname, distLine);
		}
		else
		{
			label[0] = '\0';
		}
		updateTextGeometry(label);
	}

	//Acquire index of next swapchain image
	vkResult = vkAcquireNextImageKHR(vkDevice, vkSwapchainKHR, UINT64_MAX/*in nanoseconds*/, vkSemaphore_Backbuffer, VK_NULL_HANDLE, &currentImageIndex);
	if (vkResult != VK_SUCCESS)
	{
		if (vkResult == VK_ERROR_OUT_OF_DATE_KHR || vkResult == VK_SUBOPTIMAL_KHR)
		{
			resize(winWidth, winHeight);
		}
		else
		{
			fprintf(gpFile, "\ndisplay: vkAcquireNextImageKHR() Failed (ERROR: %d)!!\n", vkResult);
			return vkResult;
		}
	}

	//use fence to allow the host to wait for completion of the execution of previous command buffer
	vkResult = vkWaitForFences(vkDevice, 1, &vkFence_Array[currentImageIndex], VK_TRUE, UINT64_MAX);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "\ndisplay: vkWaitForFences() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}

	//ready / reset the fences for the execution of the next command buffer
	vkResult = vkResetFences(vkDevice, 1, &vkFence_Array[currentImageIndex]);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "\ndisplay: vkResetFences() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	const VkPipelineStageFlags waitDstStageMask = VK_PIPELINE_STAGE_COLOR_ATTACHMENT_OUTPUT_BIT;

	//declare, memset and initialize vkSubmitInfo Structure
	VkSubmitInfo vkSubmitInfo;
	memset((void *)&vkSubmitInfo, 0, sizeof(VkSubmitInfo));

	vkSubmitInfo.sType = VK_STRUCTURE_TYPE_SUBMIT_INFO;
	vkSubmitInfo.pNext = NULL;
	vkSubmitInfo.pWaitDstStageMask = &waitDstStageMask;
	vkSubmitInfo.waitSemaphoreCount = 1;
	vkSubmitInfo.pWaitSemaphores = &vkSemaphore_Backbuffer;
	vkSubmitInfo.commandBufferCount = 1;
	vkSubmitInfo.pCommandBuffers = &vkCommandBuffer_array[currentImageIndex];
	vkSubmitInfo.signalSemaphoreCount = 1;
	vkSubmitInfo.pSignalSemaphores = &vkSemaphore_RenderComplete;

	//Submit command buffers to the queue
	vkResult = vkQueueSubmit(vkQueue, 1, &vkSubmitInfo, vkFence_Array[currentImageIndex]);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "\ndisplay: vkQueueSubmit() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}

	//Present Rendered image after declaring and initialising the VkPresentInfoKHR struct
	VkPresentInfoKHR vkPresentInfoKHR;
	memset((void *)&vkPresentInfoKHR, 0, sizeof(VkPresentInfoKHR));

	vkPresentInfoKHR.sType = VK_STRUCTURE_TYPE_PRESENT_INFO_KHR;
	vkPresentInfoKHR.pNext = NULL;
	vkPresentInfoKHR.swapchainCount = 1;
	vkPresentInfoKHR.pSwapchains = &vkSwapchainKHR;
	vkPresentInfoKHR.pImageIndices = &currentImageIndex;
	vkPresentInfoKHR.waitSemaphoreCount = 1;
	vkPresentInfoKHR.pWaitSemaphores = &vkSemaphore_RenderComplete;

	//present queue
	vkResult = vkQueuePresentKHR(vkQueue, &vkPresentInfoKHR);
	if (vkResult != VK_SUCCESS)
	{
		if (vkResult == VK_ERROR_OUT_OF_DATE_KHR || vkResult == VK_SUBOPTIMAL_KHR)
		{
			resize(winWidth, winHeight);
		}
		else
		{
			fprintf(gpFile, "\ndisplay: vkQueuePresentKHR() Failed (ERROR: %d)!!\n", vkResult);
			return vkResult;
		}
	}

	vkDeviceWaitIdle(vkDevice);

	return vkResult;
}

void update(void)
{
	//-------------------------------------------------------------------------
	// Smooth planet rotation driven by Q (CCW) / E (CW). We poll the keys
	// directly so we don't depend on Windows autorepeat for held-down input.
	//
	// Algorithm:
	//   1. Compute dt since last update.
	//   2. Determine target velocity from current key state.
	//   3. Exponentially ease the current velocity toward that target.
	//   4. Integrate angle from velocity.
	//
	// The easing factor `1 - exp(-k*dt)` gives a critically-damped feel:
	// snappy without overshoot, and behaves correctly regardless of frame
	// rate (the older `vel += (target - vel) * k * dt` form breaks down at
	// low frame rates because the step can overshoot).
	//-------------------------------------------------------------------------

	// 1. dt
	ULONGLONG nowMs = GetTickCount64();
	if (gLastUpdateTickMs == 0)
		gLastUpdateTickMs = nowMs;       // prime on first call
	float dt = (float)(nowMs - gLastUpdateTickMs) * 0.001f;
	gLastUpdateTickMs = nowMs;

	// Clamp dt so a long stall (debugger break, lost focus, etc.) doesn't
	// cause a giant rotation jump on the next frame.
	if (dt > 0.1f) dt = 0.1f;

	// 2. Target velocity from currently-held keys. GetAsyncKeyState's high
	// bit (0x8000) means "key is currently down right now". We only count
	// it when the window is active so background presses don't rotate.
	float targetVel  = 0.0f;
	if (gbActiveWindow)
	{
		if (GetAsyncKeyState('Q') & 0x8000) targetVel -= PLANET_ROT_RATE;
		if (GetAsyncKeyState('E') & 0x8000) targetVel += PLANET_ROT_RATE;
	}

	// 3. Exponential ease toward target.
	float easeT  = 1.0f - expf(-PLANET_ROT_SMOOTHING * dt);
	gPlanetAngVel += (targetVel  - gPlanetAngVel) * easeT;

	// 4. Integrate. Snap tiny residual velocity to zero so the planet
	// fully stops after release (otherwise it would creep forever at
	// sub-pixel speeds due to floating-point lerp asymptote).
	if (fabsf(gPlanetAngVel) < 1e-4f && targetVel == 0.0f)
		gPlanetAngVel = 0.0f;
	anglePlanet += gPlanetAngVel * dt;

	// Camera distance/yaw/pitch are updated directly from mouse messages
	// in WndProc (no per-frame easing needed for pointer-driven input).
}

void uninitialize(void)
{
	//function declarations
	void ToggleFullscreen(void);

	//code
	fprintf(gpFile, "\n\n----------UNINITIALIZE() START----------\n\n");

	//minimize screen before uninitializing
	if (gbFullscreen)
	{
		ToggleFullscreen();
	}
	if (ghwnd)
	{
		DestroyWindow(ghwnd);
		ghwnd = NULL;
	}

	//Vulkan Uninitialization
	if (vkDevice)
	{
		vkDeviceWaitIdle(vkDevice);
	}
	fprintf(gpFile, "\nuninitialize: vkDeviceWaitIdle done!\n");

	//Destroy Fences
	for (uint32_t i = 0; i < swapchainImageCount; i++)
	{
		vkDestroyFence(vkDevice, vkFence_Array[i], NULL);
		vkFence_Array[i] = VK_NULL_HANDLE;
	}

	if (vkFence_Array)
	{
		free(vkFence_Array);
		vkFence_Array = NULL;
	}

	//Destroy Semaphores
	if (vkSemaphore_RenderComplete)
	{
		vkDestroySemaphore(vkDevice, vkSemaphore_RenderComplete, NULL);
		vkSemaphore_RenderComplete = VK_NULL_HANDLE;
	}

	if (vkSemaphore_Backbuffer)
	{
		vkDestroySemaphore(vkDevice, vkSemaphore_Backbuffer, NULL);
		vkSemaphore_Backbuffer = VK_NULL_HANDLE;
		fprintf(gpFile, "\nuninitialize: Vulkan Back buffer semaphore destroyed successfully!\n");
	}

	//Destroy frame buffers
	for (uint32_t i = 0; i < swapchainImageCount; i++)
	{
		vkDestroyFramebuffer(vkDevice, vkFramebuffer_array[i], NULL);
		fprintf(gpFile, "\nuninitialize: Vulkan Frame Buffer destroyed successfully!\n");
	}

	if (vkFramebuffer_array)
	{
		free(vkFramebuffer_array);
		vkFramebuffer_array = NULL;
		fprintf(gpFile, "\nuninitialize: Vulkan Frame Buffer Array freed successfully!\n");
	}

	//Destroy Pipeline
	if (vkPipeline_text)
	{
		vkDestroyPipeline(vkDevice, vkPipeline_text, NULL);
		vkPipeline_text = VK_NULL_HANDLE;
		fprintf(gpFile, "\nuninitialize: Text pipeline destroyed successfully!\n");
	}
	if (vkPipeline_starGlow)
	{
		vkDestroyPipeline(vkDevice, vkPipeline_starGlow, NULL);
		vkPipeline_starGlow = VK_NULL_HANDLE;
		fprintf(gpFile, "\nuninitialize: Star glow pipeline destroyed successfully!\n");
	}
	if (vkPipeline_star)
	{
		vkDestroyPipeline(vkDevice, vkPipeline_star, NULL);
		vkPipeline_star = VK_NULL_HANDLE;
		fprintf(gpFile, "\nuninitialize: Star pipeline destroyed successfully!\n");
	}
	if (vkPipeline_atmosphere)
	{
		vkDestroyPipeline(vkDevice, vkPipeline_atmosphere, NULL);
		vkPipeline_atmosphere = VK_NULL_HANDLE;
		fprintf(gpFile, "\nuninitialize: Atmosphere pipeline destroyed successfully!\n");
	}
	if (vkPipeline_skybox)
	{
		vkDestroyPipeline(vkDevice, vkPipeline_skybox, NULL);
		vkPipeline_skybox = VK_NULL_HANDLE;
		fprintf(gpFile, "\nuninitialize: Skybox pipeline destroyed successfully!\n");
	}
	if (vkPipeline)
	{
		vkDestroyPipeline(vkDevice, vkPipeline, NULL);
		vkPipeline = VK_NULL_HANDLE;
		fprintf(gpFile, "\nuninitialize: Vulkan Pipeline destroyed successfully!\n");
	}

	//Destroy render pass
	if (vkRenderPass)
	{
		vkDestroyRenderPass(vkDevice, vkRenderPass, NULL);
		vkRenderPass = VK_NULL_HANDLE;
		fprintf(gpFile, "\nuninitialize: vkDestroyRenderPass - Vulkan Render Pass destroyed successfully!\n");
	}

	//destroy descriptor pool
	// once desc pool is destroyed, the descriptor sets created by this pool are also destroyed implicitly
	if (vkDescriptorPool)
	{
		vkDestroyDescriptorPool(vkDevice, vkDescriptorPool, NULL);
		vkDescriptorPool = VK_NULL_HANDLE;
		vkDescriptorSet = VK_NULL_HANDLE;
		fprintf(gpFile, "\nuninitialize: vkDestroyDescriptorPool - Vulkan Descriptor pool and set destroyed successfully!\n");
	}

	//destroy pipeline layout
	if (vkPipelineLayout)
	{
		vkDestroyPipelineLayout(vkDevice, vkPipelineLayout, NULL);
		vkPipelineLayout = VK_NULL_HANDLE;
		fprintf(gpFile, "\nuninitialize: vkDestroyPipelineLayout - Vulkan Pipeline Layout destroyed successfully!\n");
	}

	//destroy descriptor set layout
	if (vkDescriptorSetLayout)
	{
		vkDestroyDescriptorSetLayout(vkDevice, vkDescriptorSetLayout, NULL);
		vkDescriptorSetLayout = VK_NULL_HANDLE;
		fprintf(gpFile, "\nuninitialize: vkDestroyDescriptorSetLayout - Vulkan Descriptor Set Layout destroyed successfully!\n");
	}

	//destroy shader modules
	if (vkShaderModule_text_frag)       { vkDestroyShaderModule(vkDevice, vkShaderModule_text_frag,       NULL); vkShaderModule_text_frag       = VK_NULL_HANDLE; }
	if (vkShaderModule_text_vert)       { vkDestroyShaderModule(vkDevice, vkShaderModule_text_vert,       NULL); vkShaderModule_text_vert       = VK_NULL_HANDLE; }
	if (vkShaderModule_starGlow_frag)   { vkDestroyShaderModule(vkDevice, vkShaderModule_starGlow_frag,   NULL); vkShaderModule_starGlow_frag   = VK_NULL_HANDLE; }
	if (vkShaderModule_starGlow_vert)   { vkDestroyShaderModule(vkDevice, vkShaderModule_starGlow_vert,   NULL); vkShaderModule_starGlow_vert   = VK_NULL_HANDLE; }
	if (vkShaderModule_star_frag)       { vkDestroyShaderModule(vkDevice, vkShaderModule_star_frag,       NULL); vkShaderModule_star_frag       = VK_NULL_HANDLE; }
	if (vkShaderModule_star_vert)       { vkDestroyShaderModule(vkDevice, vkShaderModule_star_vert,       NULL); vkShaderModule_star_vert       = VK_NULL_HANDLE; }
	if (vkShaderModule_atmosphere_frag) { vkDestroyShaderModule(vkDevice, vkShaderModule_atmosphere_frag, NULL); vkShaderModule_atmosphere_frag = VK_NULL_HANDLE; }
	if (vkShaderModule_atmosphere_vert) { vkDestroyShaderModule(vkDevice, vkShaderModule_atmosphere_vert, NULL); vkShaderModule_atmosphere_vert = VK_NULL_HANDLE; }
	if (vkShaderModule_skybox_frag)     { vkDestroyShaderModule(vkDevice, vkShaderModule_skybox_frag,     NULL); vkShaderModule_skybox_frag     = VK_NULL_HANDLE; }
	if (vkShaderModule_skybox_vert)     { vkDestroyShaderModule(vkDevice, vkShaderModule_skybox_vert,     NULL); vkShaderModule_skybox_vert     = VK_NULL_HANDLE; }

	if (vkShaderModule_fragment_shader)
	{
		vkDestroyShaderModule(vkDevice, vkShaderModule_fragment_shader, NULL);
		vkShaderModule_fragment_shader = VK_NULL_HANDLE;
		fprintf(gpFile, "\nuninitialize: vkDestroyShaderModule - Vulkan fragment shader module freed successfully!\n");
	}

	if (vkShaderModule_vertex_shader)
	{
		vkDestroyShaderModule(vkDevice, vkShaderModule_vertex_shader, NULL);
		vkShaderModule_vertex_shader = VK_NULL_HANDLE;
		fprintf(gpFile, "\nuninitialize: vkDestroyShaderModule - Vulkan vertex shader module freed successfully!\n");
	}

	//destroy HUD text vertex buffer
	if (vkDeviceMemory_text)
	{
		if (g_textMapped)
		{
			vkUnmapMemory(vkDevice, vkDeviceMemory_text);
			g_textMapped = NULL;
		}
		vkFreeMemory(vkDevice, vkDeviceMemory_text, NULL);
		vkDeviceMemory_text = VK_NULL_HANDLE;
		fprintf(gpFile, "\nuninitialize: text vertex buffer memory freed successfully!\n");
	}
	if (vkBuffer_text)
	{
		vkDestroyBuffer(vkDevice, vkBuffer_text, NULL);
		vkBuffer_text = VK_NULL_HANDLE;
		fprintf(gpFile, "\nuninitialize: text vertex buffer destroyed successfully!\n");
	}

	//destroy texture (glyph atlas) objects
	if (vkSampler_texture)
	{
		vkDestroySampler(vkDevice, vkSampler_texture, NULL);
		vkSampler_texture = VK_NULL_HANDLE;
		fprintf(gpFile, "\nuninitialize: texture sampler destroyed successfully!\n");
	}
	if (vkImageView_texture)
	{
		vkDestroyImageView(vkDevice, vkImageView_texture, NULL);
		vkImageView_texture = VK_NULL_HANDLE;
		fprintf(gpFile, "\nuninitialize: texture image view destroyed successfully!\n");
	}
	if (vkImage_texture)
	{
		vkDestroyImage(vkDevice, vkImage_texture, NULL);
		vkImage_texture = VK_NULL_HANDLE;
		fprintf(gpFile, "\nuninitialize: texture image destroyed successfully!\n");
	}
	if (vkDeviceMemory_texture)
	{
		vkFreeMemory(vkDevice, vkDeviceMemory_texture, NULL);
		vkDeviceMemory_texture = VK_NULL_HANDLE;
		fprintf(gpFile, "\nuninitialize: texture device memory freed successfully!\n");
	}

	//destroy uniform buffer
	if (uniformData.vkDeviceMemory)
	{
		vkFreeMemory(vkDevice, uniformData.vkDeviceMemory, NULL);
		uniformData.vkDeviceMemory = VK_NULL_HANDLE;
		fprintf(gpFile, "\nuninitialize: vkFreeMemory - Vulkan device memory for Uniform data freed successfully!\n");
	}

	if (uniformData.vkBuffer)
	{
		vkDestroyBuffer(vkDevice, uniformData.vkBuffer, NULL);
		uniformData.vkBuffer = VK_NULL_HANDLE;
		fprintf(gpFile, "\nuninitialize: vkDestroyBuffer - Vulkan buffer for Uniform data destroyed successfully!\n");
	}

	//destroy vertex position buffers
	//indices
	if (vertexData_index.vkDeviceMemory)
	{
		vkFreeMemory(vkDevice, vertexData_index.vkDeviceMemory, NULL);
		vertexData_index.vkDeviceMemory = VK_NULL_HANDLE;
		fprintf(gpFile, "\nuninitialize: vkFreeMemory - Vulkan device memory for index vertex data freed successfully!\n");
	}

	if (vertexData_index.vkBuffer)
	{
		vkDestroyBuffer(vkDevice, vertexData_index.vkBuffer, NULL);
		vertexData_index.vkBuffer = VK_NULL_HANDLE;
		fprintf(gpFile, "\nuninitialize: vkDestroyBuffer - Vulkan buffer for index vertex data destroyed successfully!\n");
	}

	//texcoord
	if (vertexData_texcoord.vkDeviceMemory)
	{
		vkFreeMemory(vkDevice, vertexData_texcoord.vkDeviceMemory, NULL);
		vertexData_texcoord.vkDeviceMemory = VK_NULL_HANDLE;
		fprintf(gpFile, "\nuninitialize: vkFreeMemory - Vulkan device memory for texcoord vertex data freed successfully!\n");
	}

	if (vertexData_texcoord.vkBuffer)
	{
		vkDestroyBuffer(vkDevice, vertexData_texcoord.vkBuffer, NULL);
		vertexData_texcoord.vkBuffer = VK_NULL_HANDLE;
		fprintf(gpFile, "\nuninitialize: vkDestroyBuffer - Vulkan buffer for texcoord vertex data destroyed successfully!\n");
	}

	//normals
	if (vertexData_normal.vkDeviceMemory)
	{
		vkFreeMemory(vkDevice, vertexData_normal.vkDeviceMemory, NULL);
		vertexData_normal.vkDeviceMemory = VK_NULL_HANDLE;
		fprintf(gpFile, "\nuninitialize: vkFreeMemory - Vulkan device memory for normal vertex data freed successfully!\n");
	}

	if (vertexData_normal.vkBuffer)
	{
		vkDestroyBuffer(vkDevice, vertexData_normal.vkBuffer, NULL);
		vertexData_normal.vkBuffer = VK_NULL_HANDLE;
		fprintf(gpFile, "\nuninitialize: vkDestroyBuffer - Vulkan buffer for normal vertex data destroyed successfully!\n");
	}

	//position
	if (vertexData_position.vkDeviceMemory)
	{
		vkFreeMemory(vkDevice, vertexData_position.vkDeviceMemory, NULL);
		vertexData_position.vkDeviceMemory = VK_NULL_HANDLE;
		fprintf(gpFile, "\nuninitialize: vkFreeMemory - Vulkan device memory for position vertex data freed successfully!\n");
	}

	if (vertexData_position.vkBuffer)
	{
		vkDestroyBuffer(vkDevice, vertexData_position.vkBuffer, NULL);
		vertexData_position.vkBuffer = VK_NULL_HANDLE;
		fprintf(gpFile, "\nuninitialize: vkDestroyBuffer - Vulkan buffer for position vertex data destroyed successfully!\n");
	}

	//Destroy Command buffers
	for (uint32_t i = 0; i < swapchainImageCount; i++)
	{
		vkFreeCommandBuffers(vkDevice, vkCommandPool, 1, &vkCommandBuffer_array[i]);
		fprintf(gpFile, "\nuninitialize: vkFreeCommandBuffers - Vulkan Command Buffers freed successfully!\n");
	}

	if (vkCommandBuffer_array)
	{
		free(vkCommandBuffer_array);
		vkCommandBuffer_array = NULL;
	}

	//Destroy command pool
	if (vkCommandPool)
	{
		vkDestroyCommandPool(vkDevice, vkCommandPool, NULL);
		vkCommandPool = VK_NULL_HANDLE;
		fprintf(gpFile, "\nuninitialize: vkDestroyCommandPool - Vulkan Command Pool destroyed successfully!\n");
	}

	//Free depth image and image views
	if (vkImageView_depth)
	{
		vkDestroyImageView(vkDevice, vkImageView_depth, NULL);
		vkImageView_depth = VK_NULL_HANDLE;
		fprintf(gpFile, "\nuninitialize: vkDestroyImageView - Vulkan Image view for depth destroyed successfully!\n");
	}

	if (vkDeviceMemory_depth)
	{
		vkFreeMemory(vkDevice, vkDeviceMemory_depth, NULL);
		vkDeviceMemory_depth = VK_NULL_HANDLE;
		fprintf(gpFile, "\nuninitialize: vkFreeMemory - Vulkan Device memory for depth destroyed successfully!\n");
	}

	if (vkImage_depth)
	{
		vkDestroyImage(vkDevice, vkImage_depth, NULL);
		vkImage_depth = VK_NULL_HANDLE;
		fprintf(gpFile, "\nuninitialize: vkDestroyImage - Vulkan Image for depth destroyed successfully!\n");
	}

	//Free swapchain image views
	for (uint32_t i = 0; i < swapchainImageCount; i++)
	{
		vkDestroyImageView(vkDevice, swapchainImageViews_array[i], NULL);
		fprintf(gpFile, "\nuninitialize: vkDestroyImageView - Swapchain Image View %d destroyed!!\n", i);
	}

	if (swapchainImageViews_array)
	{
		free(swapchainImageViews_array);
		swapchainImageViews_array = NULL;
	}

	// Swapchain Images are destroyed with the swapchain and should not be destroyed with vkDestroyImage
	// Since swapchain is given by the operating system, and swapchain images are simply a representative of the system's swapchain images, 
	//		we cannot destroy the swapchain images ourselves and they have to be destroyed by the os itself along with the swapchain.
	// So do not uncomment this loop. 
	// for (uint32_t i = 0; i < swapchainImageCount; i++)
    // {
    //     vkDestroyImage(vkDevice, swapchainImages_array[i], NULL);
    //     fprintf(gpFile, "\nuninitialize: vkDestroyImage - Swapchain Image %d destroyed!!\n", i);
    // }

	if (swapchainImages_array)
	{
		free(swapchainImages_array);
		swapchainImages_array = NULL;
	}

	//destroy vulkan swapchain
	if (vkSwapchainKHR)
	{
		vkDestroySwapchainKHR(vkDevice, vkSwapchainKHR, NULL);
		vkSwapchainKHR = VK_NULL_HANDLE;
		fprintf(gpFile, "\nuninitialize: vkDestroySwapchainKHR - Vulkan Swapchain destroyed successfully!\n");
	}

	//No need to destroy device queue 

	//Destroy Vulkan Logical Device
	if (vkDevice)
	{
		vkDestroyDevice(vkDevice, NULL);
		fprintf(gpFile, "\nuninitialize: vkDestroyDevice - Vulkan device destroyed successfully!\n");
	}

	//destroy presentation surface
	if (vkSurfaceKHR)
	{
		vkDestroySurfaceKHR(vkInstance, vkSurfaceKHR, NULL);
		vkSurfaceKHR = VK_NULL_HANDLE;
		fprintf(gpFile, "\nuninitialize: vkDestroySurfaceKHR() successful!!\n");
	}

	if (vkDebugReportCallbackEXT && vkDestroyDebugReportCallbackEXT_fnptr)
	{
		vkDestroyDebugReportCallbackEXT_fnptr(vkInstance, vkDebugReportCallbackEXT, NULL);
		vkDebugReportCallbackEXT = VK_NULL_HANDLE;
		vkDestroyDebugReportCallbackEXT_fnptr = NULL;
	}

	//destroy vulkan instance
	if (vkInstance)
	{
		vkDestroyInstance(vkInstance, NULL);
		vkInstance = VK_NULL_HANDLE;
		fprintf(gpFile, "\nuninitialize: vkDestroyInstance() successful!!\n");
	}

	if (gpFile)
	{
		fprintf(gpFile, "\n\n----------UNINITIALIZE() END----------\n\n");
		fprintf(gpFile, "\n--------------------------------------------------");
		fprintf(gpFile, "\nuninitialize: Log File End. Closing Log File ...\n");
		fclose(gpFile);
		gpFile = NULL;
	}
}

//------------------------------------------------------------------------------------------------------------------------------------------------------------------------
//------------------------------------------------------------------------VULKAN UTILITY FUNCTIONS------------------------------------------------------------------------
//------------------------------------------------------------------------------------------------------------------------------------------------------------------------
//create vulkan instance
VkResult createVulkanInstance(void)
{
	//Function prototypes
	VkResult fillInstanceExtensionNames(void);
	VkResult fillValidationLayerNames(void);
	VkResult createValidationCallbackFunction(void);

	//variable declarations
	VkResult vkResult = VK_SUCCESS;

	//code
	fprintf(gpFile, "\n\n----------CREATE VULKAN INSTANCE() START----------\n\n");

	//Step 1: Fill Extension Names
	vkResult = fillInstanceExtensionNames();
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createVulkanInstance: fillInstanceExtensionNames() Failed (ERROR: %d)!!\n", vkResult);
	}
	else
	{
		fprintf(gpFile, "createVulkanInstance: fillInstanceExtensionNames() Successful!!\n");
	}

	//Fill validation layer names
	if (bValidation == TRUE)
	{
		vkResult = fillValidationLayerNames();
		if (vkResult != VK_SUCCESS)
		{
			fprintf(gpFile, "createVulkanInstance: fillValidationLayerNames() Failed (ERROR: %d)!!\n", vkResult);
			return vkResult;
		}
		else
		{
			fprintf(gpFile, "createVulkanInstance: fillValidationLayerNames() Successful!!\n");
		}
	}

	//Step 2: Initialize struct VkApplicationInfo
	VkApplicationInfo vkApplicationInfo;
	memset((void*)&vkApplicationInfo, 0, sizeof(VkApplicationInfo));

	vkApplicationInfo.sType = VK_STRUCTURE_TYPE_APPLICATION_INFO;
	vkApplicationInfo.pNext = NULL;
	vkApplicationInfo.pApplicationName = gpszAppName;
	vkApplicationInfo.applicationVersion = 1;
	vkApplicationInfo.pEngineName = gpszAppName;
	vkApplicationInfo.engineVersion = 1;
	vkApplicationInfo.apiVersion = VK_API_VERSION_1_4;
	
	//Step 3: Initialize Struct VkInstanceCreateInfo
	VkInstanceCreateInfo vkInstanceCreateInfo;
	memset((void *)&vkInstanceCreateInfo, 0, sizeof(VkInstanceCreateInfo));
	
	vkInstanceCreateInfo.sType = VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO;
	vkInstanceCreateInfo.pNext = NULL;
	vkInstanceCreateInfo.pApplicationInfo = &vkApplicationInfo;
	vkInstanceCreateInfo.enabledExtensionCount = enabledInstanceExtensionCount;
	vkInstanceCreateInfo.ppEnabledExtensionNames = enabledInstanceExtensionNames_array;
	if (bValidation == TRUE)
	{
		vkInstanceCreateInfo.enabledLayerCount = enabledValidationLayerCount;
		vkInstanceCreateInfo.ppEnabledLayerNames = enabledValidationLayerNames_array;
	}
	else
	{
		vkInstanceCreateInfo.enabledLayerCount = 0;
		vkInstanceCreateInfo.ppEnabledLayerNames = NULL;
	}

	//Step 4: call vkCreateInstance to get vkInstance
	vkResult = vkCreateInstance(&vkInstanceCreateInfo, NULL, &vkInstance);
	if (vkResult == VK_ERROR_INCOMPATIBLE_DRIVER)
	{
		fprintf(gpFile, "createVulkanInstance: vkCreateInstance() failed due to incompatible driver (ERROR CODE: %d)!!\n", vkResult);
		return vkResult;
	}
	else if (vkResult == VK_ERROR_EXTENSION_NOT_PRESENT)
	{
		fprintf(gpFile, "createVulkanInstance: vkCreateInstance() failed due to required extension not present (ERROR CODE: %d)!!\n", vkResult);
		return vkResult;
	}
	else if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createVulkanInstance: vkCreateInstance() failed due unknown reason (ERROR CODE: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "createVulkanInstance: vkCreateInstance() Successful!!\n");
	}

	//do for validation callbacks
	if (bValidation == TRUE)
	{
		vkResult = createValidationCallbackFunction();
		if (vkResult != VK_SUCCESS)
		{
			fprintf(gpFile, "createVulkanInstance: createValidationCallbackFunction() Failed (ERROR: %d)!!\n", vkResult);
			return vkResult;
		}
		else
		{
			fprintf(gpFile, "createVulkanInstance: createValidationCallbackFunction() Successful!!\n");
		}
	}

	fprintf(gpFile, "\n\n----------CREATE VULKAN INSTANCE() END----------\n\n");
	return vkResult;
}

//Get supported extensions
VkResult fillInstanceExtensionNames(void)
{
	//variable declarations
	VkResult vkResult = VK_SUCCESS;
	uint32_t instanceExtensionCount = 0;

	//code
	fprintf(gpFile, "\n\n----------FILL INSTANCE EXTENSION NAMES() START----------\n\n");
	//Step 1: Find number of instance extensions supported by the vulkan driver and store it in a local variable
	vkResult = vkEnumerateInstanceExtensionProperties(NULL, &instanceExtensionCount, NULL);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "fillInstanceExtensionNames: first call to vkEnumerateInstanceExtensionProperties() Failed!!\n");
	}
	else
	{
		fprintf(gpFile, "fillInstanceExtensionNames: first call to vkEnumerateInstanceExtensionProperties() Successful!!\n");
	}
	
	//Step 2: Allocate and Fill VkExtensionProperties
	VkExtensionProperties *vkExtensionProperties_array = NULL;
	vkExtensionProperties_array = (VkExtensionProperties *)malloc(sizeof(VkExtensionProperties) * instanceExtensionCount);
	if (vkExtensionProperties_array == NULL)
	{
		fprintf(gpFile, "fillInstanceExtensions: Memory Allocation to vkExtensionProperties_array Failed!!, exiting now!\n");
		vkResult = VK_ERROR_INITIALIZATION_FAILED;
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "fillInstanceExtensions: Memory Allocation to vkExtensionProperties_array Successful!!\n");
	}

	vkResult = vkEnumerateInstanceExtensionProperties(NULL, &instanceExtensionCount, vkExtensionProperties_array);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "fillInstanceExtensionNames: second call to vkEnumerateInstanceExtensionProperties() Failed!!\n");
	}
	else
	{
		fprintf(gpFile, "fillInstanceExtensionNames: second call to vkEnumerateInstanceExtensionProperties() Successful!!\n");
		fprintf(gpFile, "\tinstanceExtensionCount = %d\n", instanceExtensionCount);
	}

	//Step 3: Fill and display local string array of extension names obtained from extension properties struct array
	char **instanceExtensionNames_array = NULL;
	instanceExtensionNames_array = (char**)malloc(sizeof(char*) * instanceExtensionCount);
	if (instanceExtensionNames_array == NULL)
	{
		fprintf(gpFile, "fillInstanceExtensions: Memory Allocation to instanceExtensionNames_array Failed!!, exiting now!\n");
		vkResult = VK_ERROR_INITIALIZATION_FAILED;
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "fillInstanceExtensions: Memory Allocation to instanceExtensionNames_array Successful!!\n");
	}

	//fprintf(gpFile, "\nfillInstanceExtensionNames: Vulkan Instance Extension Names Found:-\n");    
	for (uint32_t i = 0; i < instanceExtensionCount; i++)
	{
		instanceExtensionNames_array[i] = (char *)malloc(sizeof(char) * strlen(vkExtensionProperties_array[i].extensionName) + 1);
		if (instanceExtensionNames_array[i] == NULL)
		{
			fprintf(gpFile, "fillInstanceExtensions: Memory Allocation to index #%d of instanceExtensionNames_array Failed!!, exiting now!\n", i);
			vkResult = VK_ERROR_INITIALIZATION_FAILED;
			return vkResult;
		}
		// else
		// {
		// 	fprintf(gpFile, "fillInstanceExtensions: Memory Allocation to index #%d of instanceExtensionNames_array Successful!!\n", i);
		// }
		memcpy(instanceExtensionNames_array[i], vkExtensionProperties_array[i].extensionName, strlen(vkExtensionProperties_array[i].extensionName) + 1);
		// fprintf(gpFile, "\t%s\n", instanceExtensionNames_array[i]);
	}

	//Step 4: Free VkExtensionProperties
	free(vkExtensionProperties_array);
	vkExtensionProperties_array = NULL;

	//Step 5: Find Required extensions in extension names array and fill them in global array
	VkBool32 vulkanSurfaceExtensionFound = VK_FALSE;
	VkBool32 win32SurfaceExtensionFound = VK_FALSE;
	VkBool32 debugReportExtensionFound = VK_FALSE;

	for (uint32_t i = 0; i < instanceExtensionCount; i++)
	{
		if (strcmp(instanceExtensionNames_array[i], VK_KHR_SURFACE_EXTENSION_NAME) == 0)
		{
			vulkanSurfaceExtensionFound = VK_TRUE;
			enabledInstanceExtensionNames_array[enabledInstanceExtensionCount++] = VK_KHR_SURFACE_EXTENSION_NAME;
		}

		if (strcmp(instanceExtensionNames_array[i], VK_KHR_WIN32_SURFACE_EXTENSION_NAME) == 0)
		{
			win32SurfaceExtensionFound = VK_TRUE;
			enabledInstanceExtensionNames_array[enabledInstanceExtensionCount++] = VK_KHR_WIN32_SURFACE_EXTENSION_NAME;
		}

		if (strcmp(instanceExtensionNames_array[i], VK_EXT_DEBUG_REPORT_EXTENSION_NAME) == 0)
		{
			debugReportExtensionFound = VK_TRUE;
			if (bValidation == TRUE)
			{
				enabledInstanceExtensionNames_array[enabledInstanceExtensionCount++] = VK_EXT_DEBUG_REPORT_EXTENSION_NAME;
			}
			else
			{
				//array will not have entry for VK_EXT_DEBUG_REPORT_EXTENSION_NAME
			}
		}
	}

	//Step 6: Free local string array
	for (uint32_t i = 0; i < instanceExtensionCount; i++)
	{
		free(instanceExtensionNames_array[i]);
		instanceExtensionNames_array[i] = NULL;
	}
	free(instanceExtensionNames_array);
	instanceExtensionNames_array = NULL;

	//Step 7: Display whether required instance extensions are supported or not
	if (vulkanSurfaceExtensionFound == VK_FALSE)
	{
		vkResult = VK_ERROR_INITIALIZATION_FAILED;
		fprintf(gpFile, "fillInstanceExtensionNames: VK_KHR_SURFACE_EXTENSION_NAME Not Found!!\n");
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "fillInstanceExtensionNames: VK_KHR_SURFACE_EXTENSION_NAME Found!!\n");
	}

	if (win32SurfaceExtensionFound == VK_FALSE)
	{
		vkResult = VK_ERROR_INITIALIZATION_FAILED;
		fprintf(gpFile, "fillInstanceExtensionNames: VK_KHR_WIN32_SURFACE_EXTENSION_NAME Not Found!!\n");
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "fillInstanceExtensionNames: VK_KHR_WIN32_SURFACE_EXTENSION_NAME Found!!\n");
	}

	if (debugReportExtensionFound == VK_FALSE)
	{
		if (bValidation == TRUE)
		{
			vkResult = VK_ERROR_INITIALIZATION_FAILED;
			fprintf(gpFile, "fillInstanceExtensionNames: Validation is ON but required extension for validation VK_EXT_DEBUG_REPORT_EXTENSION_NAME is not supported!!\n");
			return vkResult;
		}
		else
		{
			fprintf(gpFile, "fillInstanceExtensionNames: Validation is OFF and required extension for validation VK_EXT_DEBUG_REPORT_EXTENSION_NAME is not supported");
		}
	}
	else
	{
		if (bValidation == TRUE)
		{
			fprintf(gpFile, "fillInstanceExtensionNames: Validation is ON and required extension for validation VK_EXT_DEBUG_REPORT_EXTENSION_NAME is supported!!\n");
		}
		else
		{
			fprintf(gpFile, "fillInstanceExtensionNames: Validation is OFF and required extension for validation VK_EXT_DEBUG_REPORT_EXTENSION_NAME is supported");
		}
	}

	//Step 8: Print Enabled Extension Names
	fprintf(gpFile, "fillInstanceExtensionNames: Enabled Vulkan Instance Extension Names:-\n");
	for (uint32_t i = 0; i < enabledInstanceExtensionCount; i++)
	{
		fprintf(gpFile, "\t%s\n", enabledInstanceExtensionNames_array[i]);
	}

	fprintf(gpFile, "\n\n----------FILL INSTANCE EXTENSION NAMES() END----------\n\n");
	return vkResult;
}

//fill validation layer names
VkResult fillValidationLayerNames(void)
{
	//variable declarations
	VkResult vkResult = VK_SUCCESS;
	uint32_t validationLayerCount = 0;
	
	//code
	fprintf(gpFile, "\n\n----------FILL VALIDATION LAYER NAMES() START----------\n\n");

	//enumerate instance layer properties
	vkResult = vkEnumerateInstanceLayerProperties(&validationLayerCount, NULL);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "fillValidationLayerNames: First Call to vkEnumerateInstanceLayerProperties Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "fillValidationLayerNames: First Call to vkEnumerateInstanceLayerProperties Successful!!\n");
	}

	//allocate array for instance layer properties
	VkLayerProperties *vkLayerProperties_array = NULL;
	vkLayerProperties_array = (VkLayerProperties *)malloc(sizeof(VkLayerProperties) * validationLayerCount);
	if (vkLayerProperties_array == NULL)
	{
		fprintf(gpFile, "fillValidationLayerNames: Memory Allocation to vkLayerProperties_array Failed!!\n");
		vkResult = VK_ERROR_INITIALIZATION_FAILED;
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "fillValidationLayerNames: Memory Allocation to vkLayerProperties_array Successful!!\n");
	}

	//fill array
	vkResult = vkEnumerateInstanceLayerProperties(&validationLayerCount, vkLayerProperties_array);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "fillValidationLayerNames: Second Call to vkEnumerateInstanceLayerProperties Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "fillValidationLayerNames: Second Call to vkEnumerateInstanceLayerProperties Successful!!\n");
		fprintf(gpFile, "\tinstanceLayerCount = %d\n", validationLayerCount);
	}

	//allocate and fill layer names
	char **validationLayerNames_array = NULL;
	validationLayerNames_array = (char **)malloc(sizeof(char *) * validationLayerCount);
	if (validationLayerNames_array == NULL)
	{
		fprintf(gpFile, "fillValidationLayerNames: Memory Allocation to validationLayerNames_array Failed!!, exiting now!\n");
		vkResult = VK_ERROR_INITIALIZATION_FAILED;
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "fillValidationLayerNames: Memory Allocation to validationLayerNames_array Successful!!\n");
	}

	fprintf(gpFile, "fillValidationLayerNames: Vulkan Validation Layer Names Found:-\n");
	for (uint32_t i = 0; i < validationLayerCount; i++)
	{
		validationLayerNames_array[i] = (char *)malloc(sizeof(char) * strlen(vkLayerProperties_array[i].layerName) + 1);
		if (validationLayerNames_array[i] == NULL)
		{
			fprintf(gpFile, "fillValidationLayerNames: Memory Allocation to index #%d of validationLayerNames_array Failed!!, exiting now!\n", i);
			vkResult = VK_ERROR_INITIALIZATION_FAILED;
			return vkResult;
		}

		memcpy(validationLayerNames_array[i], vkLayerProperties_array[i].layerName, strlen(vkLayerProperties_array[i].layerName) + 1);
		fprintf(gpFile, "\t%s\n", validationLayerNames_array[i]);
	}

	if (vkLayerProperties_array)
	{
		free(vkLayerProperties_array);
		vkLayerProperties_array = NULL;
	}

	//find required validation layer name
	VkBool32 validationLayerFound = VK_FALSE;

	for (uint32_t i = 0; i < validationLayerCount; i++)
	{
		if (strcmp(validationLayerNames_array[i], "VK_LAYER_KHRONOS_validation") == 0)
		{
			validationLayerFound = VK_TRUE;
			enabledValidationLayerNames_array[enabledValidationLayerCount++] = "VK_LAYER_KHRONOS_validation";
		}
	}

	for (uint32_t i = 0; i < validationLayerCount; i++)
	{
		free(validationLayerNames_array[i]);
		validationLayerNames_array[i] = NULL;
	}
	free(validationLayerNames_array);
	validationLayerNames_array = NULL;

	if (validationLayerFound == VK_FALSE)
	{
		vkResult = VK_ERROR_INITIALIZATION_FAILED;
		fprintf(gpFile, "fillValidationLayerNames: VK_LAYER_KHRONOS_validation is supported!!\n");
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "fillValidationLayerNames: VK_LAYER_KHRONOS_validation is supportedf!!\n");
	}

	fprintf(gpFile, "fillValidationLayerNames: Enabled Vulkan validation layer Names:-\n");
	for (uint32_t i = 0; i < enabledValidationLayerCount; i++)
	{
		fprintf(gpFile, "\t%s\n", enabledValidationLayerNames_array[i]);
	}

	fprintf(gpFile, "\n\n----------FILL VALIDATION LAYER NAMES() END----------\n\n");

	return vkResult;
}

//create validation callback
VkResult createValidationCallbackFunction(void)
{
	//function prototypes
	VKAPI_ATTR VkBool32 VKAPI_CALL debugReportCallback(VkDebugReportFlagsEXT, VkDebugReportObjectTypeEXT, uint64_t, size_t, int32_t, const char *, const char *, void *);

	//variable declarations
	VkResult vkResult = VK_SUCCESS;
	PFN_vkCreateDebugReportCallbackEXT vkCreateDebugReportCallbackEXT_fnptr = NULL;
	
	//code
	fprintf(gpFile, "\n\n----------CREATE VALIDATION CALLBACK FUNCTION() START----------\n\n");

	//get required function pointers
	vkCreateDebugReportCallbackEXT_fnptr = (PFN_vkCreateDebugReportCallbackEXT)vkGetInstanceProcAddr(vkInstance, "vkCreateDebugReportCallbackEXT");
	if (vkCreateDebugReportCallbackEXT_fnptr == NULL)
	{
		vkResult = VK_ERROR_INITIALIZATION_FAILED;
		fprintf(gpFile, "createValidationCallbackFunction: vkGetInstanceProcAddr() Failed to get function pointer for vkCreateDebugReportCallbackEXT\n");
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "createValidationCallbackFunction: vkGetInstanceProcAddr() Succeeded to get function pointer for vkCreateDebugReportCallbackEXT\n");
	}

	vkDestroyDebugReportCallbackEXT_fnptr = (PFN_vkDestroyDebugReportCallbackEXT)vkGetInstanceProcAddr(vkInstance, "vkDestroyDebugReportCallbackEXT");
	if (vkDestroyDebugReportCallbackEXT_fnptr == NULL)
	{
		vkResult = VK_ERROR_INITIALIZATION_FAILED;
		fprintf(gpFile, "createValidationCallbackFunction: vkGetInstanceProcAddr() Failed to get function pointer for vkDestroyDebugReportCallbackEXT\n");
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "createValidationCallbackFunction: vkGetInstanceProcAddr() Succeeded to get function pointer for vkDestroyDebugReportCallbackEXT\n");
	}	

	//get vulkan debug report callback object
	VkDebugReportCallbackCreateInfoEXT vkDebugReportCallbackCreateInfoEXT;
	memset((void *)&vkDebugReportCallbackCreateInfoEXT, 0, sizeof(VkDebugReportCallbackCreateInfoEXT));

	vkDebugReportCallbackCreateInfoEXT.sType = VK_STRUCTURE_TYPE_DEBUG_REPORT_CREATE_INFO_EXT;
	vkDebugReportCallbackCreateInfoEXT.pNext = NULL;
	vkDebugReportCallbackCreateInfoEXT.flags = VK_DEBUG_REPORT_ERROR_BIT_EXT | VK_DEBUG_REPORT_WARNING_BIT_EXT;
	vkDebugReportCallbackCreateInfoEXT.pfnCallback = debugReportCallback;
	vkDebugReportCallbackCreateInfoEXT.pUserData = NULL;

	//create vulkan debug report callback object
	vkResult = vkCreateDebugReportCallbackEXT_fnptr(vkInstance, &vkDebugReportCallbackCreateInfoEXT, NULL, &vkDebugReportCallbackEXT);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createValidationCallbackFunction: vkCreateDebugReportCallbackEXT_fnptr Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "createValidationCallbackFunction: vkCreateDebugReportCallbackEXT_fnptr Successful!!\n");
	}

	fprintf(gpFile, "\n\n----------CREATE VALIDATION CALLBACK FUNCTION() END----------\n\n");
	return vkResult;
}

//get supported surface
VkResult getSupportedSurface(void)
{
	//variable declarations
	VkResult vkResult = VK_SUCCESS;

	//code
	//Step 1: declare global variable for presentation surface object: Created Globally
	//Step 2: Declare and memset VkWin32SurfaceCreateInfoKHR (here windows specific)
	VkWin32SurfaceCreateInfoKHR vkWin32SurfaceCreateInfoKHR;
	memset((void*)&vkWin32SurfaceCreateInfoKHR, 0, sizeof(VkWin32SurfaceCreateInfoKHR));

	//Step 3: 
	vkWin32SurfaceCreateInfoKHR.sType = VK_STRUCTURE_TYPE_WIN32_SURFACE_CREATE_INFO_KHR;
	vkWin32SurfaceCreateInfoKHR.pNext = NULL;
	vkWin32SurfaceCreateInfoKHR.flags = 0;
	vkWin32SurfaceCreateInfoKHR.hinstance = (HINSTANCE)GetWindowLongPtr(ghwnd, GWLP_HINSTANCE);     //hInstance can also be obtained by: (HINSTANCE)getModuleHandle(NULL);
	vkWin32SurfaceCreateInfoKHR.hwnd = ghwnd;

	vkResult = vkCreateWin32SurfaceKHR(vkInstance, &vkWin32SurfaceCreateInfoKHR, NULL, &vkSurfaceKHR);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "\n\n----------GET SUPPORTED SURFACE: vkCreateWin32SurfaceKHR() Failed (ERROR: %d)!!----------\n\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "\n\n----------GET SUPPORTED SURFACE: vkCreateWin32SurfaceKHR() Successful!!----------\n\n");
	}
	return vkResult;
}

//Select Physical Device
VkResult getPhysicalDevice(void)
{
	//local variable declarations
	VkResult vkResult = VK_SUCCESS;

	//code
	fprintf(gpFile, "\n\n----------GET PHYSICAL DEVICE() START----------\n\n");
	//Step 2: get physical device count
	vkResult = vkEnumeratePhysicalDevices(vkInstance, &physicalDeviceCount, NULL);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "getPhysicalDevice: first call (to get physical devices count) to vkEnumeratePhysicalDevices() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else if (physicalDeviceCount == 0)
	{
		fprintf(gpFile, "getPhysicalDevice: first call (to get physical devices count) to vkEnumeratePhysicalDevices() Returned 0 physical devices!!\n");
		vkResult = VK_ERROR_INITIALIZATION_FAILED;
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "getPhysicalDevice: first call (to get physical devices count) to vkEnumeratePhysicalDevices() Successful!!\n");
		fprintf(gpFile, "\tgetPhysicalDevice: Found %d physical devices!!\n", physicalDeviceCount);
	}

	//Step 3: Allocate physical device array
	vkPhysicalDevice_array = (VkPhysicalDevice*)malloc(sizeof(VkPhysicalDevice) * physicalDeviceCount);
	if (vkPhysicalDevice_array == NULL)
	{
		fprintf(gpFile, "getPhysicalDevice: Memory Allocation to vkPhysicalDevice_array Failed!!, exiting now!\n");
		vkResult = VK_ERROR_INITIALIZATION_FAILED;
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "getPhysicalDevice: Memory Allocation to vkPhysicalDevice_array Successful!!\n");
	}

	//Step 4: 
	vkResult = vkEnumeratePhysicalDevices(vkInstance, &physicalDeviceCount, vkPhysicalDevice_array);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "getPhysicalDevice: second call (to fill physical devices array) to vkEnumeratePhysicalDevices() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "getPhysicalDevice: second call (to fill physical devices array) to vkEnumeratePhysicalDevices() Successful!!\n");
	}

	//Step 5: Get physical device
	VkBool32 bFound = VK_FALSE;
	for (uint32_t i = 0; i < physicalDeviceCount; i++)
	{
		//get queue count
		uint32_t queueCount = UINT32_MAX;
		vkGetPhysicalDeviceQueueFamilyProperties(vkPhysicalDevice_array[i], &queueCount, NULL);

		//allocate and fill queue family properties array
		VkQueueFamilyProperties *vkQueueFamilyProperties_array = NULL;
		vkQueueFamilyProperties_array = (VkQueueFamilyProperties *)malloc(sizeof(VkQueueFamilyProperties) * queueCount);
		if (vkQueueFamilyProperties_array == NULL)
		{
			fprintf(gpFile, "getPhysicalDevice: Memory Allocation to vkQueueFamilyProperties_array for device #%d Failed!!, exiting now!\n", i);
			vkResult = VK_ERROR_INITIALIZATION_FAILED;
			return vkResult;
		}
		else
		{
			fprintf(gpFile, "getPhysicalDevice: Memory Allocation to vkQueueFamilyProperties_array for device #%d Successful!!\n", i);
		}

		vkGetPhysicalDeviceQueueFamilyProperties(vkPhysicalDevice_array[i], &queueCount, vkQueueFamilyProperties_array);

		//allocate and fill vk bool 32 array
		VkBool32 *isQueueSurfaceSupported_array = NULL;
		isQueueSurfaceSupported_array = (VkBool32 *)malloc(sizeof(VkBool32) * queueCount);
		if (isQueueSurfaceSupported_array == NULL)
		{
			fprintf(gpFile, "getPhysicalDevice: Memory Allocation to isQueueSurfaceSupported_array for device #%d Failed!!, exiting now!\n", i);
			vkResult = VK_ERROR_INITIALIZATION_FAILED;
			return vkResult;
		}
		else
		{
			fprintf(gpFile, "getPhysicalDevice: Memory Allocation to isQueueSurfaceSupported_array for device #%d Successful!!\n", i);
		}

		for (uint32_t j = 0; j < queueCount; j++)
		{
			vkGetPhysicalDeviceSurfaceSupportKHR(
				vkPhysicalDevice_array[i], 
				j, 
				vkSurfaceKHR, 
				&isQueueSurfaceSupported_array[j]
			);
		}

		//check whether physical devices have graphics bit. If yes, that is the desired physical device
		for (uint32_t j = 0; j < queueCount; j++)
		{
			if (vkQueueFamilyProperties_array[j].queueFlags & VK_QUEUE_GRAPHICS_BIT)
			{
				if (isQueueSurfaceSupported_array[j] == VK_TRUE)
				{
					vkPhysicalDevice_selected = vkPhysicalDevice_array[i];
					graphicsQueueFamilyIndex_selected = j;
					bFound = VK_TRUE;
					fprintf(gpFile, "getPhysicalDevice: graphicsQueueFamilyIndex = %d\n", graphicsQueueFamilyIndex_selected);
					break;
				}
			}
		}

		//free above locally allocated arrays
		if (isQueueSurfaceSupported_array)
		{
			free(isQueueSurfaceSupported_array);
			isQueueSurfaceSupported_array = NULL;
			fprintf(gpFile, "getPhysicalDevice: isQueueSurfaceSupported_array freed successfully\n");
		}

		if (vkQueueFamilyProperties_array)
		{
			free(vkQueueFamilyProperties_array);
			vkQueueFamilyProperties_array = NULL;
			fprintf(gpFile, "getPhysicalDevice: vkQueueFamilyProperties_array freed successfully\n");
		}

		//break loop if bFound is true
		if (bFound == VK_TRUE)
			break;
	}

	//Step 6: error checking acc to bFound
	if (bFound == VK_TRUE)
	{
		fprintf(gpFile, "getPhysicalDevice Successful with graphics enabled\n");
		// if (vkPhysicalDevice_array)
		// {
		//     free(vkPhysicalDevice_array);
		//     vkPhysicalDevice_array = NULL;
		//     fprintf(gpFile, "\ngetPhysicalDevice: vkPhysicalDevice_array freed successfully\n");
		// }
	}
	else
	{
		fprintf(gpFile, "getPhysicalDevice Failed to get graphics enabled physical device\n");
		vkResult = VK_ERROR_INITIALIZATION_FAILED;
		return vkResult;
	}

	//Step 7: memset physical device memory properties
	memset((void *)&vkPhysicalDeviceMemoryProperties, 0, sizeof(VkPhysicalDeviceMemoryProperties));

	//Step 8: initialize above struct
	vkGetPhysicalDeviceMemoryProperties(vkPhysicalDevice_selected, &vkPhysicalDeviceMemoryProperties);

	//Step 9: Check support for tessellation and geometry shaders
	VkPhysicalDeviceFeatures vkPhysicalDeviceFeatures;
	memset((void *)&vkPhysicalDeviceFeatures, 0, sizeof(VkPhysicalDeviceFeatures));

	vkGetPhysicalDeviceFeatures(vkPhysicalDevice_selected, &vkPhysicalDeviceFeatures);
	if (vkPhysicalDeviceFeatures.tessellationShader)
	{
		fprintf(gpFile, "getPhysicalDevice: selected physical device supports tessellation shader\n");
	}
	else
	{
		fprintf(gpFile, "getPhysicalDevice: selected physical device does not support tessellation shader\n");
	}

	if (vkPhysicalDeviceFeatures.geometryShader)
	{
		fprintf(gpFile, "getPhysicalDevice: selected physical device supports geometry shader\n");
	}
	else
	{
		fprintf(gpFile, "getPhysicalDevice: selected physical device does not support geometry shader\n");
	}

	fprintf(gpFile, "\n\n----------GET PHYSICAL DEVICE() END ----------\n\n");
	return vkResult;
}

//Print Vulkan Info
VkResult printVkInfo(void)
{
	//variable declarations
	VkResult vkResult = VK_SUCCESS;

	//code
	fprintf(gpFile, "\n\n--------------------------------------------------------------------------------");
	fprintf(gpFile, "\n\t\t VULKAN INFO");
	fprintf(gpFile, "\n--------------------------------------------------------------------------------\n");
	
	for (uint32_t i = 0; i < physicalDeviceCount; i++)
	{
		//memset VkPhysicalDeviceProperties struct
		VkPhysicalDeviceProperties vkPhysicalDeviceProperties;
		memset((void*)&vkPhysicalDeviceProperties, 0, sizeof(VkPhysicalDeviceProperties));

		//initialize above struct
		vkGetPhysicalDeviceProperties(vkPhysicalDevice_array[i], &vkPhysicalDeviceProperties);

		//print vulkan api version
		uint32_t majorVersion = VK_API_VERSION_MAJOR(vkPhysicalDeviceProperties.apiVersion);
		uint32_t minorVersion = VK_API_VERSION_MINOR(vkPhysicalDeviceProperties.apiVersion);
		uint32_t patchVersion = VK_API_VERSION_PATCH(vkPhysicalDeviceProperties.apiVersion);
		
		fprintf(gpFile, "\tAPI Version = %d.%d.%d\n", majorVersion, minorVersion, patchVersion);

		//print device name
		fprintf(gpFile, "\tDeviceName = %s\n", vkPhysicalDeviceProperties.deviceName);

		//device type
		switch(vkPhysicalDeviceProperties.deviceType)
		{
			case VK_PHYSICAL_DEVICE_TYPE_INTEGRATED_GPU:
				fprintf(gpFile, "\tDevice Type = Integrated GPU (iGPU)\n");
				break;

			case VK_PHYSICAL_DEVICE_TYPE_DISCRETE_GPU:
				fprintf(gpFile, "\tDevice Type = Discrete GPU (dGPU)\n");
				break;
			
			case VK_PHYSICAL_DEVICE_TYPE_VIRTUAL_GPU:
				fprintf(gpFile, "\tDevice Type = Virtual GPU (vGPU)\n");
				break;

			case VK_PHYSICAL_DEVICE_TYPE_CPU:
				fprintf(gpFile, "\tDevice Type = CPU\n");
				break;
				
			case VK_PHYSICAL_DEVICE_TYPE_OTHER:
				fprintf(gpFile, "\tDevice Type = Other\n");
				break;

			default:
				fprintf(gpFile, "\tDevice Type = Unknown\n");
				break;
		}

		//print vendor id
		fprintf(gpFile, "\tVendor ID = 0x%04x\n", vkPhysicalDeviceProperties.vendorID);

		//print device id
		fprintf(gpFile, "\tDevice ID = 0x$04x\n", vkPhysicalDeviceProperties.deviceID);
	}
	if (vkPhysicalDevice_array)
	{
		free(vkPhysicalDevice_array);
		vkPhysicalDevice_array = NULL;
		fprintf(gpFile, "\ngetPhysicalDevice: vkPhysicalDevice_array freed successfully\n");
	}

	return vkResult;
}

//get device extensions
VkResult fillDeviceExtensionNames(void)
{
	//variable declarations
	VkResult vkResult = VK_SUCCESS;
	uint32_t deviceExtensionCount = 0;

	//code
	fprintf(gpFile, "\n\n----------FILL DEVICE EXTENSION NAMES() START----------\n\n");
	//Step 1: Find number of device extensions supported by the vulkan driver and store it in a local variable
	vkResult = vkEnumerateDeviceExtensionProperties(vkPhysicalDevice_selected, NULL, &deviceExtensionCount, NULL);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "fillDeviceExtensionNames: first call to vkEnumerateDeviceExtensionProperties() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "fillDeviceExtensionNames: first call to vkEnumerateDeviceExtensionProperties() Successful!!\n");
	}
	
	//Step 2: Allocate and Fill VkExtensionProperties
	VkExtensionProperties *vkExtensionProperties_array = NULL;
	vkExtensionProperties_array = (VkExtensionProperties *)malloc(sizeof(VkExtensionProperties) * deviceExtensionCount);
	if (vkExtensionProperties_array == NULL)
	{
		fprintf(gpFile, "fillDeviceExtensionNames: Memory Allocation to vkExtensionProperties_array Failed!!, exiting now!\n");
		vkResult = VK_ERROR_INITIALIZATION_FAILED;
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "fillDeviceExtensionNames: Memory Allocation to vkExtensionProperties_array Successful!!\n");
	}

	vkResult = vkEnumerateDeviceExtensionProperties(vkPhysicalDevice_selected, NULL, &deviceExtensionCount, vkExtensionProperties_array);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "fillDeviceExtensionNames: second call to vkEnumerateDeviceExtensionProperties() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "fillDeviceExtensionNames: second call to vkEnumerateDeviceExtensionProperties() Successful!!\n");
		fprintf(gpFile, "\tfillDeviceExtensionNames: deviceExtensionCount = %d\n", deviceExtensionCount);
	}

	//Step 3: Fill and display local string array of extension names obtained from extension properties struct array
	char **deviceExtensionNames_array = NULL;
	deviceExtensionNames_array = (char**)malloc(sizeof(char*) * deviceExtensionCount);
	if (deviceExtensionNames_array == NULL)
	{
		fprintf(gpFile, "fillDeviceExtensionNames: Memory Allocation to deviceExtensionNames_array Failed!!, exiting now!\n");
		vkResult = VK_ERROR_INITIALIZATION_FAILED;
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "fillDeviceExtensionNames: Memory Allocation to deviceExtensionNames_array Successful!!\n");
	}

	fprintf(gpFile, "fillDeviceExtensionNames: Vulkan Device Extension Names Found:-\n");    
	for (uint32_t i = 0; i < deviceExtensionCount; i++)
	{
		deviceExtensionNames_array[i] = (char *)malloc(sizeof(char) * strlen(vkExtensionProperties_array[i].extensionName) + 1);
		if (deviceExtensionNames_array == NULL)
		{
			fprintf(gpFile, "fillDeviceExtensionNames: Memory Allocation to deviceExtensionNames_array[%d] Failed!!, exiting now!\n", i);
			vkResult = VK_ERROR_INITIALIZATION_FAILED;
			return vkResult;
		}
		// else
		// {
		// 	fprintf(gpFile, "fillDeviceExtensionNames: Memory Allocation to deviceExtensionNames_array[%d] Successful!!\n", i);
		// }
		memcpy(deviceExtensionNames_array[i], vkExtensionProperties_array[i].extensionName, strlen(vkExtensionProperties_array[i].extensionName) + 1);
	}

	//Step 4: Free VkExtensionProperties
	free(vkExtensionProperties_array);
	vkExtensionProperties_array = NULL;

	//Step 5: Find Required extensions in extension names array and fill them in global array
	VkBool32 vulkanSwapchainExtensionFound = VK_FALSE;

	for (uint32_t i = 0; i < deviceExtensionCount; i++)
	{
		if (strcmp(deviceExtensionNames_array[i], VK_KHR_SWAPCHAIN_EXTENSION_NAME) == 0)
		{
			vulkanSwapchainExtensionFound = VK_TRUE;
			enabledDeviceExtensionNames_array[enabledDeviceExtensionCount++] = VK_KHR_SWAPCHAIN_EXTENSION_NAME;
		}
	}

	//Step 6: Free local string array
	for (uint32_t i = 0; i < deviceExtensionCount; i++)
	{
		free(deviceExtensionNames_array[i]);
		deviceExtensionNames_array[i] = NULL;
	}
	free(deviceExtensionNames_array);
	deviceExtensionNames_array = NULL;

	//Step 7: Display whether required instance extensions are supported or not
	if (vulkanSwapchainExtensionFound == VK_FALSE)
	{
		vkResult = VK_ERROR_INITIALIZATION_FAILED;
		fprintf(gpFile, "fillDeviceExtensionNames: VK_KHR_SWAPCHAIN_EXTENSION_NAME Not Found (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "fillDeviceExtensionNames: VK_KHR_SWAPCHAIN_EXTENSION_NAME Found!!\n");
	}

	//Step 8: Print Enabled Device Extension Names
	fprintf(gpFile, "fillDeviceExtensionNames: Enabled Vulkan Device Extension Names:-\n");
	for (uint32_t i = 0; i < enabledDeviceExtensionCount; i++)
	{
		fprintf(gpFile, "\t%s\n", enabledDeviceExtensionNames_array[i]);
	}

	fprintf(gpFile, "\n\n----------FILL DEVICE EXTENSION NAMES() END----------\n\n");
	return vkResult;
}

VkResult createVulkanDevice(void)
{
	//function declarations
	VkResult fillDeviceExtensionNames(void);

	//variable declarations
	VkResult vkResult = VK_SUCCESS;

	//code
	fprintf(gpFile, "\n\n----------CREATE VULKAN DEVICE() START----------\n\n");
	//Step 1: Create global variable for vulkan device
	//Step 2: Fill Device Extension Names
	vkResult = fillDeviceExtensionNames();
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createVulkanDevice: fillDeviceExtensionNames() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "createVulkanDevice: fillDeviceExtensionNames() Successful!!\n");
	}

	//Additional Step - initialize queue create info struct
	float queuePriorities[1];
	queuePriorities[0] = 1.0f;
	VkDeviceQueueCreateInfo vkDeviceQueueCreateInfo;
	memset((void *)&vkDeviceQueueCreateInfo, 0, sizeof(VkDeviceQueueCreateInfo));

	vkDeviceQueueCreateInfo.sType = VK_STRUCTURE_TYPE_DEVICE_QUEUE_CREATE_INFO;
	vkDeviceQueueCreateInfo.pNext = NULL;
	vkDeviceQueueCreateInfo.flags = 0;
	vkDeviceQueueCreateInfo.queueFamilyIndex = graphicsQueueFamilyIndex_selected;
	vkDeviceQueueCreateInfo.queueCount = 1;
	vkDeviceQueueCreateInfo.pQueuePriorities = queuePriorities;

	//Step 3: Initialize VkDeviceCreateInfo struct
	VkDeviceCreateInfo vkDeviceCreateInfo;
	memset((void *)&vkDeviceCreateInfo, 0, sizeof(VkDeviceCreateInfo));

	vkDeviceCreateInfo.sType = VK_STRUCTURE_TYPE_DEVICE_CREATE_INFO;
	vkDeviceCreateInfo.pNext = NULL;
	vkDeviceCreateInfo.flags = 0;
	vkDeviceCreateInfo.enabledExtensionCount = enabledDeviceExtensionCount;
	vkDeviceCreateInfo.ppEnabledExtensionNames = enabledDeviceExtensionNames_array;
	vkDeviceCreateInfo.enabledLayerCount = 0;
	vkDeviceCreateInfo.ppEnabledLayerNames = NULL;
	vkDeviceCreateInfo.pEnabledFeatures = NULL;
	vkDeviceCreateInfo.queueCreateInfoCount = 1;
	vkDeviceCreateInfo.pQueueCreateInfos = &vkDeviceQueueCreateInfo;
	
	//Step 4: use enabled device extension count and array in the above struct
	//Step 5: Create Vulkan Device
	vkResult = vkCreateDevice(vkPhysicalDevice_selected, &vkDeviceCreateInfo, NULL, &vkDevice);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createVulkanDevice: vkCreateDevice() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "createVulkanDevice: vkCreateDevice() Successful!!\n");
	}

	fprintf(gpFile, "\n\n----------CREATE VULKAN DEVICE() END----------\n\n");
	return vkResult;
}

void getDeviceQueue(void)
{
	//code
	vkGetDeviceQueue(vkDevice, graphicsQueueFamilyIndex_selected, 0, &vkQueue);
	if (vkQueue == VK_NULL_HANDLE)
	{
		fprintf(gpFile, "\n\n----------GET DEVICE QUEUE: vkGetDeviceQueue returned null for vkQueue!!----------\n\n");
		return;
	}
	else 
	{
		fprintf(gpFile, "\n\n----------GET DEVICE QUEUE: vkGetDeviceQueue successful!!----------\n\n");
	}
}

VkResult getPhysicalDeviceSurfaceFormatAndColorSpace(void)
{
	//variable declarations
	VkResult vkResult = VK_SUCCESS;
	uint32_t formatCount = 0;

	//code
	fprintf(gpFile, "\n\n----------GET PHYSICAL DEVICE SURFACE FORMAT AND COLOR SPACE() START----------\n\n");
	//Step 1: Get Count of Supported Surface Color Formats
	vkResult = vkGetPhysicalDeviceSurfaceFormatsKHR(vkPhysicalDevice_selected, vkSurfaceKHR, &formatCount, NULL);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "getPhysicalDeviceSurfaceFormatAndColorSpace: First call to vkGetPhysicalDeviceSurfaceFormatsKHR() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else if (formatCount == 0)
	{
		vkResult = VK_ERROR_INITIALIZATION_FAILED;
		fprintf(gpFile, "getPhysicalDeviceSurfaceFormatAndColorSpace: First call to vkGetPhysicalDeviceSurfaceFormatsKHR() returned format count = 0 (ERROR: %d)!!\n", vkResult);        
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "getPhysicalDeviceSurfaceFormatAndColorSpace: First call to vkGetPhysicalDeviceSurfaceFormatsKHR() Successful!! format count = %d\n", formatCount);
	}

	//Declare and allocate array of VkSurfaceFormatKHR
	VkSurfaceFormatKHR *vkSurfaceFormatKHR_array = (VkSurfaceFormatKHR *)malloc(formatCount * sizeof(VkSurfaceFormatKHR));
	if (vkSurfaceFormatKHR_array == NULL)
	{
		fprintf(gpFile, "getPhysicalDeviceSurfaceFormatAndColorSpace: Memory Allocation to vkSurfaceFormatKHR_array Failed!!, exiting now!\n");
		vkResult = VK_ERROR_INITIALIZATION_FAILED;
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "getPhysicalDeviceSurfaceFormatAndColorSpace: Memory Allocation to vkSurfaceFormatKHR_array Successful!!\n");
	}

	vkResult = vkGetPhysicalDeviceSurfaceFormatsKHR(vkPhysicalDevice_selected, vkSurfaceKHR, &formatCount, vkSurfaceFormatKHR_array);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "getPhysicalDeviceSurfaceFormatAndColorSpace: Second call to vkGetPhysicalDeviceSurfaceFormatsKHR() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "getPhysicalDeviceSurfaceFormatAndColorSpace: Second call to vkGetPhysicalDeviceSurfaceFormatsKHR() Successful!!\n");
		fprintf(gpFile, "\tgetPhysicalDeviceSurfaceFormatAndColorSpace: Color formats found =");
		for (uint32_t i = 0; i < formatCount; i++)
		{
			fprintf(gpFile, " %d", vkSurfaceFormatKHR_array[i].format);
		}
	}

	//Decide surface color format
	if (formatCount == 1 && vkSurfaceFormatKHR_array[0].format == VK_FORMAT_UNDEFINED)
	{
		vkFormat_color = VK_FORMAT_B8G8R8A8_UNORM;
	}
	else 
	{
		vkFormat_color = vkSurfaceFormatKHR_array[0].format;
	}

	//Decide the color space
	vkColorSpaceKHR = vkSurfaceFormatKHR_array[0].colorSpace;

	//free vkSurfaceFormatKHR array
	if (vkSurfaceFormatKHR_array)
	{
		free(vkSurfaceFormatKHR_array);
		vkSurfaceFormatKHR_array = NULL;
		fprintf(gpFile, "\ngetPhysicalDeviceSurfaceFormatAndColorSpace: vkSurfaceFormatKHR_array freed successfully\n");
	}
	
	fprintf(gpFile, "\n\n----------GET PHYSICAL DEVICE SURFACE FORMAT AND COLOR SPACE() END----------\n\n");
	return vkResult;
}

VkResult getPhysicalDevicePresentMode(void)
{
	//variable declarations
	VkResult vkResult = VK_SUCCESS;
	uint32_t presentModeCount = 0;

	//code
	fprintf(gpFile, "\n\n----------PHYSICAL DEVICE PRESENT MODE() START----------\n\n");

	vkResult = vkGetPhysicalDeviceSurfacePresentModesKHR(vkPhysicalDevice_selected, vkSurfaceKHR, &presentModeCount, NULL);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "getPhysicalDevicePresentMode: First call to vkGetPhysicalDeviceSurfacePresentModesKHR() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else if (presentModeCount == 0)
	{
		vkResult = VK_ERROR_INITIALIZATION_FAILED;
		fprintf(gpFile, "getPhysicalDevicePresentMode: First call to vkGetPhysicalDeviceSurfacePresentModesKHR() returned format count = 0 (ERROR: %d)!!\n", vkResult);        
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "getPhysicalDevicePresentMode: First call to vkGetPhysicalDeviceSurfacePresentModesKHR() Successful!! format count = %d\n", presentModeCount);
	}

	//declare and allocate VkPresentModeKHR array
	VkPresentModeKHR *vkPresentModeKHR_array = (VkPresentModeKHR *)malloc(presentModeCount * sizeof(VkPresentModeKHR));
	if (vkPresentModeKHR_array == NULL)
	{
		fprintf(gpFile, "getPhysicalDevicePresentMode: Memory Allocation to vkPresentModeKHR_array Failed!!, exiting now!\n");
		vkResult = VK_ERROR_INITIALIZATION_FAILED;
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "getPhysicalDevicePresentMode: Memory Allocation to vkPresentModeKHR_array Successful!!\n");
	}

	//fill the above array
	vkResult = vkGetPhysicalDeviceSurfacePresentModesKHR(vkPhysicalDevice_selected, vkSurfaceKHR, &presentModeCount, vkPresentModeKHR_array);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "getPhysicalDevicePresentMode: Second call to vkGetPhysicalDeviceSurfacePresentModesKHR() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "getPhysicalDevicePresentMode: Second call to vkGetPhysicalDeviceSurfacePresentModesKHR() Successful!!\n");
		fprintf(gpFile, "\tgetPhysicalDevicePresentMode: Present Modes Found =");
		for (uint32_t i = 0; i < presentModeCount; i++)
		{
			fprintf(gpFile, " %d", vkPresentModeKHR_array[i]);
		}
	}

	//assign the present mode
	for (uint32_t i = 0; i < presentModeCount; i++)
	{
		if (vkPresentModeKHR_array[i] == VK_PRESENT_MODE_MAILBOX_KHR)
		{
			vkPresentModeKHR = VK_PRESENT_MODE_MAILBOX_KHR;
			fprintf(gpFile, "\ngetPhysicalDevicePresentMode: Using Present Mode VK_PRESENT_MODE_MAILBOX_KHR\n");
			break;
		}
	}

	if (vkPresentModeKHR != VK_PRESENT_MODE_MAILBOX_KHR)
	{
		vkPresentModeKHR = VK_PRESENT_MODE_FIFO_KHR;
		fprintf(gpFile, "getPhysicalDevicePresentMode: Using Present Mode VK_PRESENT_MODE_FIFO_KHR\n");
	}

	//free present mode array
	if (vkPresentModeKHR_array)
	{
		free(vkPresentModeKHR_array);
		vkPresentModeKHR_array = NULL;
		fprintf(gpFile, "getPhysicalDevicePresentMode: vkPresentModeKHR_array freed successfully\n");
	}

	fprintf(gpFile, "\n\n----------PHYSICAL DEVICE PRESENT MODE() END----------\n\n");
	return vkResult;
}

//create swapchain
VkResult createSwapchain(VkBool32 vsync)
{
	//function declarations
	VkResult getPhysicalDeviceSurfaceFormatAndColorSpace(void);
	VkResult getPhysicalDevicePresentMode(void);
	
	//variable declarations
	VkResult vkResult = VK_SUCCESS;

	//code
	fprintf(gpFile, "\n\n----------CREATE SWAPCHAIN() START----------\n\n");
	//Step 1: get physical device color format and color space
	vkResult = getPhysicalDeviceSurfaceFormatAndColorSpace();
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createSwapchain: getPhysicalDeviceSurfaceFormatAndColorSpace() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "createSwapchain: getPhysicalDeviceSurfaceFormatAndColorSpace() Successful!!\n");
	}

	//Step 2: Get physical device surface capabilities
	VkSurfaceCapabilitiesKHR vkSurfaceCapabilitiesKHR;
	memset((void*)&vkSurfaceCapabilitiesKHR, 0, sizeof(VkSurfaceCapabilitiesKHR));

	vkResult = vkGetPhysicalDeviceSurfaceCapabilitiesKHR(vkPhysicalDevice_selected, vkSurfaceKHR, &vkSurfaceCapabilitiesKHR);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createSwapchain: vkGetPhysicalDeviceSurfaceCapabilitiesKHR() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "createSwapchain: vkGetPhysicalDeviceSurfaceCapabilitiesKHR() Successful!!\n");
	}

	//Step 3: Select desired swapchain image count
	uint32_t testingNumberOfSwapchainImageCount = vkSurfaceCapabilitiesKHR.minImageCount + 1;
	uint32_t desiredNumberOfSwapchainImageCount = 0;
	if (vkSurfaceCapabilitiesKHR.maxImageCount > 0 && vkSurfaceCapabilitiesKHR.maxImageCount < testingNumberOfSwapchainImageCount)
	{
		desiredNumberOfSwapchainImageCount = vkSurfaceCapabilitiesKHR.maxImageCount;
	}
	else 
	{
		desiredNumberOfSwapchainImageCount = vkSurfaceCapabilitiesKHR.minImageCount;
	}
	fprintf(gpFile, "createSwapchain: maxImageCount = %d & minImageCount = %d\n", vkSurfaceCapabilitiesKHR.maxImageCount, vkSurfaceCapabilitiesKHR.minImageCount);
	fprintf(gpFile, "createSwapchain: desired image count for swapchain = %d\n", desiredNumberOfSwapchainImageCount);

	//Step 4: Choose size of swapchain image
	memset((void *)&vkExtent2D_Swapchain, 0, sizeof(VkExtent2D));

	if (vkSurfaceCapabilitiesKHR.currentExtent.width != UINT32_MAX)
	{
		vkExtent2D_Swapchain.width = vkSurfaceCapabilitiesKHR.currentExtent.width;
		vkExtent2D_Swapchain.height = vkSurfaceCapabilitiesKHR.currentExtent.height;
		fprintf(gpFile, "createSwapchain: swapchain Image Width x height = %d x %d (in if)\n", vkExtent2D_Swapchain.width, vkExtent2D_Swapchain.height);
	}
	else 
	{
		VkExtent2D vkExtent2D;
		memset((void *)&vkExtent2D, 0, sizeof(VkExtent2D));
		vkExtent2D.width = (uint32_t)winWidth;
		vkExtent2D.height = (uint32_t)winHeight;

		vkExtent2D_Swapchain.width = glm::max(vkSurfaceCapabilitiesKHR.minImageExtent.width, glm::min(vkSurfaceCapabilitiesKHR.maxImageExtent.width, vkExtent2D.width));
		vkExtent2D_Swapchain.height = glm::max(vkSurfaceCapabilitiesKHR.minImageExtent.height, glm::min(vkSurfaceCapabilitiesKHR.maxImageExtent.height, vkExtent2D.height));
		fprintf(gpFile, "createSwapchain: swapchain Image Width x height = %d x %d (in else)\n", vkExtent2D_Swapchain.width, vkExtent2D_Swapchain.height);
	}
	

	//Step 5: Set swapchain image usage flag
	VkImageUsageFlags vkImageUsageFlags = VK_IMAGE_USAGE_COLOR_ATTACHMENT_BIT | VK_IMAGE_USAGE_TRANSFER_SRC_BIT;

	//Step 6: decide whether to use pre transformed presentation
	VkSurfaceTransformFlagBitsKHR vkSurfaceTransformFlagBitsKHR;
	if (vkSurfaceCapabilitiesKHR.supportedTransforms & VK_SURFACE_TRANSFORM_IDENTITY_BIT_KHR)
	{
		vkSurfaceTransformFlagBitsKHR = VK_SURFACE_TRANSFORM_IDENTITY_BIT_KHR;
	}
	else
	{
		vkSurfaceTransformFlagBitsKHR = vkSurfaceCapabilitiesKHR.currentTransform;
	}

	//Step 7: presentation mode
	vkResult = getPhysicalDevicePresentMode();
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createSwapchain: getPhysicalDevicePresentMode() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "createSwapchain: getPhysicalDevicePresentMode() Successful!!\n");
	}

	//Step 7: Initialize VkSwapchainCreateInfoStructure
	VkSwapchainCreateInfoKHR vkSwapchainCreateInfoKHR;
	memset((void *)&vkSwapchainCreateInfoKHR, 0, sizeof(VkSwapchainCreateInfoKHR));

	vkSwapchainCreateInfoKHR.sType = VK_STRUCTURE_TYPE_SWAPCHAIN_CREATE_INFO_KHR;
	vkSwapchainCreateInfoKHR.pNext = NULL;
	vkSwapchainCreateInfoKHR.flags = 0;
	vkSwapchainCreateInfoKHR.surface = vkSurfaceKHR;
	vkSwapchainCreateInfoKHR.minImageCount = desiredNumberOfSwapchainImageCount;
	vkSwapchainCreateInfoKHR.imageFormat = vkFormat_color;
	vkSwapchainCreateInfoKHR.imageColorSpace = vkColorSpaceKHR;
	vkSwapchainCreateInfoKHR.imageExtent.width = vkExtent2D_Swapchain.width;
	vkSwapchainCreateInfoKHR.imageExtent.height = vkExtent2D_Swapchain.height;
	vkSwapchainCreateInfoKHR.imageUsage = vkImageUsageFlags;
	vkSwapchainCreateInfoKHR.preTransform = vkSurfaceTransformFlagBitsKHR;
	vkSwapchainCreateInfoKHR.imageArrayLayers = 1;
	vkSwapchainCreateInfoKHR.imageSharingMode = VK_SHARING_MODE_EXCLUSIVE;
	vkSwapchainCreateInfoKHR.compositeAlpha = VK_COMPOSITE_ALPHA_OPAQUE_BIT_KHR;
	vkSwapchainCreateInfoKHR.presentMode = vkPresentModeKHR;
	vkSwapchainCreateInfoKHR.clipped = VK_TRUE;

	//Step 8: Create Swapchain
	vkResult = vkCreateSwapchainKHR(vkDevice, &vkSwapchainCreateInfoKHR, NULL, &vkSwapchainKHR);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createSwapchain: vkCreateSwapchainKHR() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "createSwapchain: vkCreateSwapchainKHR() Successful!!\n");
	}

	fprintf(gpFile, "\n\n----------CREATE SWAPCHAIN() END----------\n\n");
	return vkResult;
}

//Create Swapchain Images and their corresponding image views
VkResult createImagesAndImageViews(void)
{
	//function prototypes
	VkResult getSupportedDepthFormat(void);

	//variable declarations
	VkResult vkResult = VK_SUCCESS;

	//code
	fprintf(gpFile, "\n\n----------CREATE IMAGES AND IMAGE VIEWS() START----------\n\n");

	//---------------------------------------- FOR COLOR IMAGE ----------------------------------------

	//Step 1: get swapchain Image count
	vkResult = vkGetSwapchainImagesKHR(vkDevice, vkSwapchainKHR, &swapchainImageCount, NULL);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createImagesAndImageViews: First call to vkGetSwapchainImagesKHR() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else if (swapchainImageCount == 0)
	{
		fprintf(gpFile, "createImagesAndImageViews: First call to vkGetSwapchainImagesKHR() returned 0 swapchain Images");
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "createImagesAndImageViews: First Call to vkGetSwapchainImagesKHR() Successful! Swapchain Image Count = %d.\n", swapchainImageCount);
	}

	//Step 2: Allocate and fill array of swapchain images
	swapchainImages_array = (VkImage *)malloc(swapchainImageCount * sizeof(VkImage));
	if (swapchainImages_array == NULL)
	{
		fprintf(gpFile, "createImagesAndImageViews: Memory Allocation to swapchainImages_array Failed!!, exiting now!\n");
		vkResult = VK_ERROR_INITIALIZATION_FAILED;
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "createImagesAndImageViews: Memory Allocation to swapchainImages_array Successful!!\n");
	}

	vkResult = vkGetSwapchainImagesKHR(vkDevice, vkSwapchainKHR, &swapchainImageCount, swapchainImages_array);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createImagesAndImageViews: Second call to vkGetSwapchainImagesKHR() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "createImagesAndImageViews: Second Call to vkGetSwapchainImagesKHR() Successful!!\n");
	}

	//Step 3: Allocate and fill array of swapchain image views
	swapchainImageViews_array = (VkImageView *)malloc(swapchainImageCount * sizeof(VkImageView));
	if (swapchainImageViews_array == NULL)
	{
		fprintf(gpFile, "createImagesAndImageViews: Memory Allocation to swapchainImageViews_array Failed!!, exiting now!\n");
		vkResult = VK_ERROR_INITIALIZATION_FAILED;
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "createImagesAndImageViews: Memory Allocation to swapchainImageViews_array Successful!!\n");
	}

	//Step 4: Initialize VkImageViewCreateInfo struct
	VkImageViewCreateInfo vkImageViewCreateInfo;
	memset((void *)&vkImageViewCreateInfo, 0, sizeof(VkImageViewCreateInfo));

	vkImageViewCreateInfo.sType = VK_STRUCTURE_TYPE_IMAGE_VIEW_CREATE_INFO;
	vkImageViewCreateInfo.pNext = NULL;
	vkImageViewCreateInfo.flags = 0;
	vkImageViewCreateInfo.format = vkFormat_color;
	vkImageViewCreateInfo.components.r = VK_COMPONENT_SWIZZLE_R;
	vkImageViewCreateInfo.components.g = VK_COMPONENT_SWIZZLE_G;
	vkImageViewCreateInfo.components.b = VK_COMPONENT_SWIZZLE_B;
	vkImageViewCreateInfo.components.a = VK_COMPONENT_SWIZZLE_A;
	vkImageViewCreateInfo.subresourceRange.aspectMask = VK_IMAGE_ASPECT_COLOR_BIT;
	vkImageViewCreateInfo.subresourceRange.baseMipLevel = 0;
	vkImageViewCreateInfo.subresourceRange.levelCount = 1;
	vkImageViewCreateInfo.subresourceRange.baseArrayLayer = 0;
	vkImageViewCreateInfo.subresourceRange.layerCount = 1;

	vkImageViewCreateInfo.viewType = VK_IMAGE_VIEW_TYPE_2D;
	
	//Step 5: Fill image view array using above struct
	for(uint32_t i = 0; i < swapchainImageCount; i++)
	{
		vkImageViewCreateInfo.image = swapchainImages_array[i];
		vkResult = vkCreateImageView(vkDevice, &vkImageViewCreateInfo, NULL, &swapchainImageViews_array[i]);
		if (vkResult != VK_SUCCESS)
		{
			fprintf(gpFile, "createImagesAndImageViews: vkCreateImageView failed for iteration %d!! (ERROR = %d)\n", i, vkResult);
			return vkResult;
		}
		else 
		{
			fprintf(gpFile, "createImagesAndImageViews: vkCreateImageView successful for iteration %d!!\n", i);
		}
	}

	//---------------------------------------- FOR DEPTH IMAGE ----------------------------------------
	vkResult = getSupportedDepthFormat();
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createImagesAndImageViews: getSupportedDepthFormat() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "createImagesAndImageViews: getSupportedDepthFormat() Successful!!\n");
	}

	//For depth image, initialize VkImageCreateInfo
	VkImageCreateInfo vkImageCreateInfo;
	memset((void *)&vkImageCreateInfo, 0, sizeof(VkImageCreateInfo));

	vkImageCreateInfo.sType = VK_STRUCTURE_TYPE_IMAGE_CREATE_INFO;
	vkImageCreateInfo.pNext = NULL;
	vkImageCreateInfo.flags = 0;
	vkImageCreateInfo.imageType = VK_IMAGE_TYPE_2D;
	vkImageCreateInfo.format = vkFormat_depth;
	vkImageCreateInfo.extent.width = winWidth;
	vkImageCreateInfo.extent.height = winHeight;
	vkImageCreateInfo.extent.depth = 1;
	vkImageCreateInfo.mipLevels = 1;
	vkImageCreateInfo.arrayLayers = 1;
	vkImageCreateInfo.samples = VK_SAMPLE_COUNT_1_BIT;
	vkImageCreateInfo.tiling = VK_IMAGE_TILING_OPTIMAL;
	vkImageCreateInfo.usage = VK_IMAGE_USAGE_DEPTH_STENCIL_ATTACHMENT_BIT;

	vkResult = vkCreateImage(vkDevice, &vkImageCreateInfo, NULL, &vkImage_depth);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createImagesAndImageViews: vkCreateImage() Failed (ERROR: %d)!!\n", vkResult);
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "createImagesAndImageViews: vkCreateImage() Successful!!\n");
	}

	//---------- Memory Requirements for Depth Image ----------
	//get memory requirements
	VkMemoryRequirements vkMemoryRequirements;
	memset((void *)&vkMemoryRequirements, 0, sizeof(VkMemoryRequirements));

	vkGetImageMemoryRequirements(vkDevice, vkImage_depth, &vkMemoryRequirements);

	//allocate memory info
	VkMemoryAllocateInfo vkMemoryAllocateInfo;
	memset((void *)&vkMemoryAllocateInfo, 0, sizeof(VkMemoryAllocateInfo));

	vkMemoryAllocateInfo.sType = VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO;
	vkMemoryAllocateInfo.pNext = NULL;
	vkMemoryAllocateInfo.allocationSize = vkMemoryRequirements.size;
	vkMemoryAllocateInfo.memoryTypeIndex = 0;
	
	for (uint32_t i = 0; i < vkPhysicalDeviceMemoryProperties.memoryTypeCount; i++)
	{
		if ((vkMemoryRequirements.memoryTypeBits & 1) == 1)
		{
			if (vkPhysicalDeviceMemoryProperties.memoryTypes[i].propertyFlags & VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT)
			{
				vkMemoryAllocateInfo.memoryTypeIndex = i;
				break;
			}
		}
		vkMemoryRequirements.memoryTypeBits >>= 1;
	}

	//allocate this memory
	vkResult = vkAllocateMemory(vkDevice, &vkMemoryAllocateInfo, NULL, &vkDeviceMemory_depth);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createImagesAndImageViews: vkAllocateMemory failed!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createImagesAndImageViews: vkAllocateMemory successful!!\n");
	}

	//bind vulkan memory
	vkResult = vkBindImageMemory(vkDevice, vkImage_depth, vkDeviceMemory_depth, 0);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createImagesAndImageViews: vkBindBufferMemory failed!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createImagesAndImageViews: vkBindBufferMemory successful!!\n");
	}

	//Create Image View for above depth image
	memset((void *)&vkImageViewCreateInfo, 0, sizeof(VkImageViewCreateInfo));

	vkImageViewCreateInfo.sType = VK_STRUCTURE_TYPE_IMAGE_VIEW_CREATE_INFO;
	vkImageViewCreateInfo.pNext = NULL;
	vkImageViewCreateInfo.flags = 0;
	vkImageViewCreateInfo.format = vkFormat_depth;
	vkImageViewCreateInfo.subresourceRange.aspectMask = VK_IMAGE_ASPECT_DEPTH_BIT | VK_IMAGE_ASPECT_STENCIL_BIT;
	vkImageViewCreateInfo.subresourceRange.baseMipLevel = 0;
	vkImageViewCreateInfo.subresourceRange.levelCount = 1;
	vkImageViewCreateInfo.subresourceRange.baseArrayLayer = 0;
	vkImageViewCreateInfo.subresourceRange.layerCount = 1;
	vkImageViewCreateInfo.viewType = VK_IMAGE_VIEW_TYPE_2D;
	vkImageViewCreateInfo.image = vkImage_depth;

	vkResult = vkCreateImageView(vkDevice, &vkImageViewCreateInfo, NULL, &vkImageView_depth);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createImagesAndImageViews: vkCreateImageView failed!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createImagesAndImageViews: vkCreateImageView successful!!\n");
	}

	fprintf(gpFile, "\n\n----------CREATE IMAGES AND IMAGE VIEWS() END----------\n\n");
	return vkResult;
}

VkResult getSupportedDepthFormat(void)
{
	//variable declarations
	VkResult vkResult = VK_SUCCESS;

	//code
	VkFormat vkFormat_depth_array[] = {
		VK_FORMAT_D32_SFLOAT_S8_UINT,
		VK_FORMAT_D32_SFLOAT,
		VK_FORMAT_D24_UNORM_S8_UINT,
		VK_FORMAT_D16_UNORM_S8_UINT,
		VK_FORMAT_D16_UNORM,
	};

	for (uint32_t i = 0; i < sizeof(vkFormat_depth_array) / sizeof(vkFormat_depth_array[0]); i++)
	{
		VkFormatProperties vkFormatProperties;
		memset((void *)&vkFormatProperties, 0, sizeof(VkFormatProperties));

		vkGetPhysicalDeviceFormatProperties(vkPhysicalDevice_selected, vkFormat_depth_array[i], &vkFormatProperties);

		if (vkFormatProperties.optimalTilingFeatures & VK_FORMAT_FEATURE_DEPTH_STENCIL_ATTACHMENT_BIT)
		{
			vkFormat_depth = vkFormat_depth_array[i];
			vkResult = VK_SUCCESS;
			break;
		}
	}

	return vkResult;
}

//Create Command Pool
VkResult createCommandPool(void)
{
	//variable declarations
	VkResult vkResult = VK_SUCCESS;

	//code
	//Step 1: declare and initialize command pool create info
	VkCommandPoolCreateInfo vkCommandPoolCreateInfo;
	memset((void *)&vkCommandPoolCreateInfo, 0, sizeof(VkCommandPoolCreateInfo));

	vkCommandPoolCreateInfo.sType = VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO;
	vkCommandPoolCreateInfo.pNext = NULL;
	vkCommandPoolCreateInfo.flags = VK_COMMAND_POOL_CREATE_RESET_COMMAND_BUFFER_BIT;
	vkCommandPoolCreateInfo.queueFamilyIndex = graphicsQueueFamilyIndex_selected;

	//Step 2: create command pool
	vkResult = vkCreateCommandPool(vkDevice, &vkCommandPoolCreateInfo, NULL, &vkCommandPool);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "\n\n----------CREATE COMMAND POOL: vkCreateCommandPool failed!! (ERROR = %d)----------\n\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "\n\n----------CREATE COMMAND POOL: vkCreateCommandPool successful!!----------\n\n");
	}

	return vkResult;
}

//Create Command Buffer
VkResult createCommandBuffers(void)
{
	//variable declarations
	VkResult vkResult = VK_SUCCESS;

	//code
	fprintf(gpFile, "\n\n----------CREATE COMMAND BUFFERS() START----------\n\n");
	//Step 1: Declare and initialize command buffer allocate info struct
	VkCommandBufferAllocateInfo vkCommandBufferAllocateInfo;
	memset((void *)&vkCommandBufferAllocateInfo, 0, sizeof(VkCommandBufferAllocateInfo));

	vkCommandBufferAllocateInfo.sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO;
	vkCommandBufferAllocateInfo.pNext = NULL;
	vkCommandBufferAllocateInfo.commandBufferCount = 1;
	vkCommandBufferAllocateInfo.level = VK_COMMAND_BUFFER_LEVEL_PRIMARY;
	vkCommandBufferAllocateInfo.commandPool = vkCommandPool;

	//Step 2: Allocate command buffer
	vkCommandBuffer_array = (VkCommandBuffer *)malloc(swapchainImageCount * sizeof(VkCommandBuffer));
	if (vkCommandBuffer_array == NULL)
	{
		fprintf(gpFile, "createCommandBuffers: Memory Allocation to vkCommandBuffer_array Failed!!, exiting now!\n");
		vkResult = VK_ERROR_INITIALIZATION_FAILED;
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "createCommandBuffers: Memory Allocation to vkCommandBuffer_array Successful!!\n");
	}

	//Step 3: fill command buffers
	for (uint32_t i = 0; i < swapchainImageCount; i++)
	{
		vkResult = vkAllocateCommandBuffers(vkDevice, &vkCommandBufferAllocateInfo, &vkCommandBuffer_array[i]);
		if (vkResult != VK_SUCCESS)
		{
			fprintf(gpFile, "createCommandBuffers: vkAllocateCommandBuffers failed for iteration %d!! (ERROR = %d)\n", i, vkResult);
			return vkResult;
		}
		else 
		{
			fprintf(gpFile, "createCommandBuffers: vkAllocateCommandBuffers successful for iteration %d!!\n", i);
		}
	}

	fprintf(gpFile, "\n\n----------CREATE COMMAND BUFFERS() END----------\n\n");
	return vkResult;
}

VkResult createVertexBuffers(void)
{
	//variable declarations
	VkResult vkResult = VK_SUCCESS;

	//code
	fprintf(gpFile, "\n\n----------CREATE VERTEX BUFFERS() START----------\n\n");

	// position
	//------------------------------------------------------------
	//----------------------Vertex position-----------------------
	//------------------------------------------------------------
	//memset global vertex data struct
	memset((void *)&vertexData_position, 0, sizeof(VertexData));

	//declare and memser vk buffer create info
	VkBufferCreateInfo vkBufferCreateInfo;
	memset((void *)&vkBufferCreateInfo, 0, sizeof(VkBufferCreateInfo));

	vkBufferCreateInfo.sType = VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO;
	vkBufferCreateInfo.pNext = NULL;
	vkBufferCreateInfo.flags = 0;		//valid flags are used in scattered/sparse buffers
	vkBufferCreateInfo.size = sizeof(sphere_vertices);
	vkBufferCreateInfo.usage = VK_BUFFER_USAGE_VERTEX_BUFFER_BIT;

	//create vk buffer
	vkResult = vkCreateBuffer(vkDevice, &vkBufferCreateInfo, NULL, &vertexData_position.vkBuffer);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createVertexBuffers: vkCreateBuffer failed for vertex position data!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createVertexBuffers: vkCreateBuffer successful for vertex position data!!\n");
	}

	//get memory requirements
	VkMemoryRequirements vkMemoryRequirements;
	memset((void *)&vkMemoryRequirements, 0, sizeof(VkMemoryRequirements));

	vkGetBufferMemoryRequirements(vkDevice, vertexData_position.vkBuffer, &vkMemoryRequirements);

	//allocate memory info
	VkMemoryAllocateInfo vkMemoryAllocateInfo;
	memset((void *)&vkMemoryAllocateInfo, 0, sizeof(VkMemoryAllocateInfo));

	vkMemoryAllocateInfo.sType = VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO;
	vkMemoryAllocateInfo.pNext = NULL;
	vkMemoryAllocateInfo.allocationSize = vkMemoryRequirements.size;	//This is regional size determined and aligned by vulkan, not the byte size of our vertex buffer array
	vkMemoryAllocateInfo.memoryTypeIndex = 0;	//initial value before reassigning it in the next loop
	
	for (uint32_t i = 0; i < vkPhysicalDeviceMemoryProperties.memoryTypeCount; i++)
	{
		if ((vkMemoryRequirements.memoryTypeBits & 1) == 1)
		{
			if (vkPhysicalDeviceMemoryProperties.memoryTypes[i].propertyFlags & VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT)
			{
				vkMemoryAllocateInfo.memoryTypeIndex = i;
				break;
			}
		}
		vkMemoryRequirements.memoryTypeBits >>= 1;
	}

	//allocate this memory
	vkResult = vkAllocateMemory(vkDevice, &vkMemoryAllocateInfo, NULL, &vertexData_position.vkDeviceMemory);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createVertexBuffers: vkAllocateMemory failed for vertex position data!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createVertexBuffers: vkAllocateMemory successful for vertex position data!!\n");
	}

	//bind vulkan memory
	vkResult = vkBindBufferMemory(vkDevice, vertexData_position.vkBuffer, vertexData_position.vkDeviceMemory, 0);	//binds vulkan device memory buffer handle with vulkan buffer memory handle
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createVertexBuffers: vkBindBufferMemory failed for vertex position data!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createVertexBuffers: vkBindBufferMemory successful for vertex position data!!\n");
	}

	//vk map memory
	void *data = NULL;
	vkResult = vkMapMemory(vkDevice, vertexData_position.vkDeviceMemory, 0, vkMemoryAllocateInfo.allocationSize, 0, &data);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createVertexBuffers: vkMapMemory failed for vertex position data!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createVertexBuffers: vkMapMemory successful for vertex position data!!\n");
	}

	//copy the vertex data to the mapped local buffer data object
	memcpy(data, sphere_vertices, sizeof(sphere_vertices));		//this memory is integral aligned and not regional aligned

	//unmap memory
	vkUnmapMemory(vkDevice, vertexData_position.vkDeviceMemory);

	//------------------------------------------------------------
	//----------------------Vertex normals------------------------
	//------------------------------------------------------------
	//memset global vertex data struct
	memset((void *)&vertexData_normal, 0, sizeof(VertexData));

	//declare and memser vk buffer create info
	memset((void *)&vkBufferCreateInfo, 0, sizeof(VkBufferCreateInfo));

	vkBufferCreateInfo.sType = VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO;
	vkBufferCreateInfo.pNext = NULL;
	vkBufferCreateInfo.flags = 0;		//valid flags are used in scattered/sparse buffers
	vkBufferCreateInfo.size = sizeof(sphere_normals);
	vkBufferCreateInfo.usage = VK_BUFFER_USAGE_VERTEX_BUFFER_BIT;

	//create vk buffer
	vkResult = vkCreateBuffer(vkDevice, &vkBufferCreateInfo, NULL, &vertexData_normal.vkBuffer);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createVertexBuffers: vkCreateBuffer failed for vertex normals data!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createVertexBuffers: vkCreateBuffer successful for vertex normals data!!\n");
	}

	//get memory requirements
	memset((void *)&vkMemoryRequirements, 0, sizeof(VkMemoryRequirements));

	vkGetBufferMemoryRequirements(vkDevice, vertexData_normal.vkBuffer, &vkMemoryRequirements);

	//allocate memory info
	memset((void *)&vkMemoryAllocateInfo, 0, sizeof(VkMemoryAllocateInfo));

	vkMemoryAllocateInfo.sType = VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO;
	vkMemoryAllocateInfo.pNext = NULL;
	vkMemoryAllocateInfo.allocationSize = vkMemoryRequirements.size;	//This is regional size determined and aligned by vulkan, not the byte size of our vertex buffer array
	vkMemoryAllocateInfo.memoryTypeIndex = 0;	//initial value before reassigning it in the next loop
	
	for (uint32_t i = 0; i < vkPhysicalDeviceMemoryProperties.memoryTypeCount; i++)
	{
		if ((vkMemoryRequirements.memoryTypeBits & 1) == 1)
		{
			if (vkPhysicalDeviceMemoryProperties.memoryTypes[i].propertyFlags & VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT)
			{
				vkMemoryAllocateInfo.memoryTypeIndex = i;
				break;
			}
		}
		vkMemoryRequirements.memoryTypeBits >>= 1;
	}

	//allocate this memory
	vkResult = vkAllocateMemory(vkDevice, &vkMemoryAllocateInfo, NULL, &vertexData_normal.vkDeviceMemory);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createVertexBuffers: vkAllocateMemory failed for vertex normal data!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createVertexBuffers: vkAllocateMemory successful for vertex normal data!!\n");
	}

	//bind vulkan memory
	vkResult = vkBindBufferMemory(vkDevice, vertexData_normal.vkBuffer, vertexData_normal.vkDeviceMemory, 0);	//binds vulkan device memory buffer handle with vulkan buffer memory handle
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createVertexBuffers: vkBindBufferMemory failed for vertex normal data!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createVertexBuffers: vkBindBufferMemory successful for vertex normal data!!\n");
	}

	//vk map memory
	data = NULL;
	vkResult = vkMapMemory(vkDevice, vertexData_normal.vkDeviceMemory, 0, vkMemoryAllocateInfo.allocationSize, 0, &data);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createVertexBuffers: vkMapMemory failed for vertex normal data!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createVertexBuffers: vkMapMemory successful for vertex normal data!!\n");
	}

	//copy the vertex data to the mapped local buffer data object
	memcpy(data, sphere_normals, sizeof(sphere_normals));		//this memory is integral aligned and not regional aligned

	//unmap memory
	vkUnmapMemory(vkDevice, vertexData_normal.vkDeviceMemory);

	//------------------------------------------------------------
	//---------------------Vertex texcoords-----------------------
	//------------------------------------------------------------
	//memset global vertex data struct
	memset((void *)&vertexData_texcoord, 0, sizeof(VertexData));

	//declare and memser vk buffer create info
	memset((void *)&vkBufferCreateInfo, 0, sizeof(VkBufferCreateInfo));

	vkBufferCreateInfo.sType = VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO;
	vkBufferCreateInfo.pNext = NULL;
	vkBufferCreateInfo.flags = 0;		//valid flags are used in scattered/sparse buffers
	vkBufferCreateInfo.size = sizeof(sphere_textures);
	vkBufferCreateInfo.usage = VK_BUFFER_USAGE_VERTEX_BUFFER_BIT;

	//create vk buffer
	vkResult = vkCreateBuffer(vkDevice, &vkBufferCreateInfo, NULL, &vertexData_texcoord.vkBuffer);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createVertexBuffers: vkCreateBuffer failed for vertex texcoord data!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createVertexBuffers: vkCreateBuffer successful for vertex texcoord data!!\n");
	}

	//get memory requirements
	memset((void *)&vkMemoryRequirements, 0, sizeof(VkMemoryRequirements));

	vkGetBufferMemoryRequirements(vkDevice, vertexData_texcoord.vkBuffer, &vkMemoryRequirements);

	//allocate memory info
	memset((void *)&vkMemoryAllocateInfo, 0, sizeof(VkMemoryAllocateInfo));

	vkMemoryAllocateInfo.sType = VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO;
	vkMemoryAllocateInfo.pNext = NULL;
	vkMemoryAllocateInfo.allocationSize = vkMemoryRequirements.size;	//This is regional size determined and aligned by vulkan, not the byte size of our vertex buffer array
	vkMemoryAllocateInfo.memoryTypeIndex = 0;	//initial value before reassigning it in the next loop
	
	for (uint32_t i = 0; i < vkPhysicalDeviceMemoryProperties.memoryTypeCount; i++)
	{
		if ((vkMemoryRequirements.memoryTypeBits & 1) == 1)
		{
			if (vkPhysicalDeviceMemoryProperties.memoryTypes[i].propertyFlags & VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT)
			{
				vkMemoryAllocateInfo.memoryTypeIndex = i;
				break;
			}
		}
		vkMemoryRequirements.memoryTypeBits >>= 1;
	}

	//allocate this memory
	vkResult = vkAllocateMemory(vkDevice, &vkMemoryAllocateInfo, NULL, &vertexData_texcoord.vkDeviceMemory);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createVertexBuffers: vkAllocateMemory failed for vertex texcoord data!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createVertexBuffers: vkAllocateMemory successful for vertex texcoord data!!\n");
	}

	//bind vulkan memory
	vkResult = vkBindBufferMemory(vkDevice, vertexData_texcoord.vkBuffer, vertexData_texcoord.vkDeviceMemory, 0);	//binds vulkan device memory buffer handle with vulkan buffer memory handle
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createVertexBuffers: vkBindBufferMemory failed for vertex texcoord data!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createVertexBuffers: vkBindBufferMemory successful for vertex texcoord data!!\n");
	}

	//vk map memory
	data = NULL;
	vkResult = vkMapMemory(vkDevice, vertexData_texcoord.vkDeviceMemory, 0, vkMemoryAllocateInfo.allocationSize, 0, &data);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createVertexBuffers: vkMapMemory failed for vertex texcoord data!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createVertexBuffers: vkMapMemory successful for vertex texcoord data!!\n");
	}

	//copy the vertex data to the mapped local buffer data object
	memcpy(data, sphere_textures, sizeof(sphere_textures));		//this memory is integral aligned and not regional aligned

	//unmap memory
	vkUnmapMemory(vkDevice, vertexData_texcoord.vkDeviceMemory);

	fprintf(gpFile, "\n\n----------CREATE VERTEX BUFFERS() END----------\n\n");
	return vkResult;
}

VkResult createIndexBuffer(void)
{
	//variable declarations
	VkResult vkResult = VK_SUCCESS;

	//code
	fprintf(gpFile, "\n\n----------CREATE INDEX BUFFER() START----------\n\n");

	//memset global vertex data struct
	memset((void *)&vertexData_index, 0, sizeof(VertexData));

	//declare and memset vk buffer create info
	VkBufferCreateInfo vkBufferCreateInfo;
	memset((void *)&vkBufferCreateInfo, 0, sizeof(VkBufferCreateInfo));

	vkBufferCreateInfo.sType = VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO;
	vkBufferCreateInfo.pNext = NULL;
	vkBufferCreateInfo.flags = 0;		//valid flags are used in scattered/sparse buffers
	vkBufferCreateInfo.size = sizeof(sphere_elements);
	vkBufferCreateInfo.usage = VK_BUFFER_USAGE_INDEX_BUFFER_BIT;

	//create vk buffer
	vkResult = vkCreateBuffer(vkDevice, &vkBufferCreateInfo, NULL, &vertexData_index.vkBuffer);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createVertexBuffers: vkCreateBuffer failed for index buffer!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createVertexBuffers: vkCreateBuffer successful for index buffer!!\n");
	}

	//get memory requirements
	VkMemoryRequirements vkMemoryRequirements;
	memset((void *)&vkMemoryRequirements, 0, sizeof(VkMemoryRequirements));

	vkGetBufferMemoryRequirements(vkDevice, vertexData_index.vkBuffer, &vkMemoryRequirements);

	//allocate memory info
	VkMemoryAllocateInfo vkMemoryAllocateInfo;
	memset((void *)&vkMemoryAllocateInfo, 0, sizeof(VkMemoryAllocateInfo));

	vkMemoryAllocateInfo.sType = VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO;
	vkMemoryAllocateInfo.pNext = NULL;
	vkMemoryAllocateInfo.allocationSize = vkMemoryRequirements.size;	//This is regional size determined and aligned by vulkan, not the byte size of our vertex buffer array
	vkMemoryAllocateInfo.memoryTypeIndex = 0;	//initial value before reassigning it in the next loop
	
	for (uint32_t i = 0; i < vkPhysicalDeviceMemoryProperties.memoryTypeCount; i++)
	{
		if ((vkMemoryRequirements.memoryTypeBits & 1) == 1)
		{
			if (vkPhysicalDeviceMemoryProperties.memoryTypes[i].propertyFlags & VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT)
			{
				vkMemoryAllocateInfo.memoryTypeIndex = i;
				break;
			}
		}
		vkMemoryRequirements.memoryTypeBits >>= 1;
	}

	//allocate this memory
	vkResult = vkAllocateMemory(vkDevice, &vkMemoryAllocateInfo, NULL, &vertexData_index.vkDeviceMemory);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createVertexBuffers: vkAllocateMemory failed for index buffer!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createVertexBuffers: vkAllocateMemory successful for index buffer!!\n");
	}

	//bind vulkan memory
	vkResult = vkBindBufferMemory(vkDevice, vertexData_index.vkBuffer, vertexData_index.vkDeviceMemory, 0);	//binds vulkan device memory buffer handle with vulkan buffer memory handle
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createVertexBuffers: vkBindBufferMemory failed for index buffer!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createVertexBuffers: vkBindBufferMemory successful for index buffer!!\n");
	}

	//vk map memory
	void *data = NULL;
	vkResult = vkMapMemory(vkDevice, vertexData_index.vkDeviceMemory, 0, vkMemoryAllocateInfo.allocationSize, 0, &data);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createVertexBuffers: vkMapMemory failed for index buffer!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createVertexBuffers: vkMapMemory successful for position index buffer!!\n");
	}

	//copy the vertex data to the mapped local buffer data object
	memcpy(data, sphere_elements, sizeof(sphere_elements));		//this memory is integral aligned and not regional aligned

	//unmap memory
	vkUnmapMemory(vkDevice, vertexData_index.vkDeviceMemory);

	fprintf(gpFile, "\n\n----------CREATE INDEX BUFFERS() END----------\n\n");
	return vkResult;
}

// Uploads a CPU-side RGBA8 buffer into a sampled VkImage. Repurposed from the
// original checkerboard demo: Step 1 (procedural image generation) is gone --
// the caller now supplies `image_data` (texture_width * texture_height * 4
// bytes, R8G8B8A8). Used by createFontAtlas() for the glyph atlas.
VkResult createTexture(const uint8_t *image_data, int texture_width, int texture_height)
{
	//variable declarations
	VkResult vkResult = VK_SUCCESS;

	//code
	fprintf(gpFile, "\n\n----------CREATE TEXTURE() START----------\n\n");

	//Step 1: Image data is supplied by the caller (RGBA8, tightly packed).

	//calculate image size
	VkDeviceSize image_size = texture_width * texture_height * 4;	//4 for rgba. VkDeviceSize is internally uint64_t

	//Step 2: Put above image data into staging buffer
	VkBuffer vkBuffer_stagingBuffer = VK_NULL_HANDLE;
	VkDeviceMemory vkDeviceMemory_stagingBuffer = VK_NULL_HANDLE;

	VkBufferCreateInfo vkBufferCreateInfo_stagingBuffer;
	memset((void *)&vkBufferCreateInfo_stagingBuffer, 0, sizeof(VkBufferCreateInfo));

	vkBufferCreateInfo_stagingBuffer.sType = VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO;
	vkBufferCreateInfo_stagingBuffer.pNext = NULL;
	vkBufferCreateInfo_stagingBuffer.flags = 0;
	vkBufferCreateInfo_stagingBuffer.size = image_size;
	vkBufferCreateInfo_stagingBuffer.usage = VK_BUFFER_USAGE_TRANSFER_SRC_BIT;	//This buffer is our source for texture image data.
	vkBufferCreateInfo_stagingBuffer.sharingMode = VK_SHARING_MODE_EXCLUSIVE;

	vkResult = vkCreateBuffer(vkDevice, &vkBufferCreateInfo_stagingBuffer, NULL, &vkBuffer_stagingBuffer);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createTexture: vkCreateBuffer failed for texture staging buffer!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createTexture: vkCreateBuffer successful for texture staging buffer!!\n");
	}

	VkMemoryRequirements vkMemoryRequirements_stagingBuffer;
	memset((void *)&vkMemoryRequirements_stagingBuffer, 0, sizeof(VkMemoryRequirements));
	vkGetBufferMemoryRequirements(vkDevice, vkBuffer_stagingBuffer, &vkMemoryRequirements_stagingBuffer);

	VkMemoryAllocateInfo vkMemoryAllocateInfo_stagingBuffer;
	memset((void *)&vkMemoryAllocateInfo_stagingBuffer, 0, sizeof(VkMemoryAllocateInfo));

	vkMemoryAllocateInfo_stagingBuffer.sType = VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO;
	vkMemoryAllocateInfo_stagingBuffer.pNext = NULL;
	vkMemoryAllocateInfo_stagingBuffer.allocationSize = vkMemoryRequirements_stagingBuffer.size;
	vkMemoryAllocateInfo_stagingBuffer.memoryTypeIndex = 0;

	for (uint32_t i = 0; i < vkPhysicalDeviceMemoryProperties.memoryTypeCount; i++)
	{
		if ((vkMemoryRequirements_stagingBuffer.memoryTypeBits & 1) == 1)
		{
			if (vkPhysicalDeviceMemoryProperties.memoryTypes[i].propertyFlags & (VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT))
			{
				vkMemoryAllocateInfo_stagingBuffer.memoryTypeIndex = i;
				break;
			}
		}
		vkMemoryRequirements_stagingBuffer.memoryTypeBits >>= 1;
	}

	vkResult = vkAllocateMemory(vkDevice, &vkMemoryAllocateInfo_stagingBuffer, NULL, &vkDeviceMemory_stagingBuffer);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createTexture: vkAllocateMemory failed for texture staging buffer!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createTexture: vkAllocateMemory successful for texture staging buffer!!\n");
	}

	vkResult = vkBindBufferMemory(vkDevice, vkBuffer_stagingBuffer, vkDeviceMemory_stagingBuffer, 0);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createTexture: vkBindBufferMemory failed for texture staging buffer!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createTexture: vkBindBufferMemory successful for texture staging buffer!!\n");
	}

	//copy image data into staging buffer
	void *data = NULL;
	vkResult = vkMapMemory(vkDevice, vkDeviceMemory_stagingBuffer, 0, image_size, 0, &data);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createTexture: vkMapMemory failed for texture staging buffer!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createTexture: vkMapMemory successful for texture staging buffer!!\n");
	}

	memcpy(data, image_data, image_size);

	vkUnmapMemory(vkDevice, vkDeviceMemory_stagingBuffer);

	// (image_data is owned by the caller -- nothing to free here)

	//Step 3: Create device visible and empty VkImage
	VkImageCreateInfo vkImageCreateInfo;
	memset((void *)&vkImageCreateInfo, 0, sizeof(VkImageCreateInfo));

	vkImageCreateInfo.sType = VK_STRUCTURE_TYPE_IMAGE_CREATE_INFO;
	vkImageCreateInfo.pNext = NULL;
	vkImageCreateInfo.flags = 0;
	vkImageCreateInfo.imageType = VK_IMAGE_TYPE_2D;
	vkImageCreateInfo.format = VK_FORMAT_R8G8B8A8_UNORM;		//in some vk samples, you can find srgb here to keep this portable across mobile and desktop
	vkImageCreateInfo.extent.width = texture_width;
	vkImageCreateInfo.extent.height = texture_height;
	vkImageCreateInfo.extent.depth = 1;
	vkImageCreateInfo.mipLevels = 1;
	vkImageCreateInfo.arrayLayers = 1;
	vkImageCreateInfo.samples = VK_SAMPLE_COUNT_1_BIT;
	vkImageCreateInfo.tiling = VK_IMAGE_TILING_OPTIMAL;
	vkImageCreateInfo.usage = VK_IMAGE_USAGE_TRANSFER_DST_BIT | VK_IMAGE_USAGE_SAMPLED_BIT;		//usage 1 is transfer dst because staging buffer usage is transfer src bit 
	vkImageCreateInfo.sharingMode = VK_SHARING_MODE_EXCLUSIVE;
	vkImageCreateInfo.initialLayout = VK_IMAGE_LAYOUT_UNDEFINED;

	vkResult = vkCreateImage(vkDevice, &vkImageCreateInfo, NULL, &vkImage_texture);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createTexture: vkCreateImage failed for texture image!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createTexture: vkCreateImage successful for texture image!!\n");
	}

	VkMemoryRequirements vkMemoryRequirements_image;
	memset((void *)&vkMemoryRequirements_image, 0, sizeof(VkMemoryRequirements));

	vkGetImageMemoryRequirements(vkDevice, vkImage_texture, &vkMemoryRequirements_image);

	//allocate memory info
	VkMemoryAllocateInfo vkMemoryAllocateInfo_image;
	memset((void *)&vkMemoryAllocateInfo_image, 0, sizeof(VkMemoryAllocateInfo));

	vkMemoryAllocateInfo_image.sType = VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO;
	vkMemoryAllocateInfo_image.pNext = NULL;
	vkMemoryAllocateInfo_image.allocationSize = vkMemoryRequirements_image.size;
	vkMemoryAllocateInfo_image.memoryTypeIndex = 0;
	
	for (uint32_t i = 0; i < vkPhysicalDeviceMemoryProperties.memoryTypeCount; i++)
	{
		if ((vkMemoryRequirements_image.memoryTypeBits & 1) == 1)
		{
			if (vkPhysicalDeviceMemoryProperties.memoryTypes[i].propertyFlags & VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT)	//this make the vk image device visible only
			{
				vkMemoryAllocateInfo_image.memoryTypeIndex = i;
				break;
			}
		}
		vkMemoryRequirements_image.memoryTypeBits >>= 1;
	}

	vkResult = vkAllocateMemory(vkDevice, &vkMemoryAllocateInfo_image, NULL, &vkDeviceMemory_texture);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createTexture: vkAllocateMemory failed for texture image!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createTexture: vkAllocateMemory successful for texture image!!\n");
	}

	vkResult = vkBindImageMemory(vkDevice, vkImage_texture, vkDeviceMemory_texture, 0);

	//Step 4: Send Image transition layout to Vulkan before copying image data to staging buffer
	VkCommandBufferAllocateInfo vkCommandBufferAllocateInfo_transition_image_layout;
	memset((void *)&vkCommandBufferAllocateInfo_transition_image_layout, 0, sizeof(VkCommandBufferAllocateInfo));

	vkCommandBufferAllocateInfo_transition_image_layout.sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO;
	vkCommandBufferAllocateInfo_transition_image_layout.pNext = NULL;
	vkCommandBufferAllocateInfo_transition_image_layout.commandPool = vkCommandPool;
	vkCommandBufferAllocateInfo_transition_image_layout.commandBufferCount = 1;
	vkCommandBufferAllocateInfo_transition_image_layout.level = VK_COMMAND_BUFFER_LEVEL_PRIMARY;

	VkCommandBuffer vkCommandBuffer_transition_image_layout = VK_NULL_HANDLE;
	vkResult = vkAllocateCommandBuffers(vkDevice, &vkCommandBufferAllocateInfo_transition_image_layout, &vkCommandBuffer_transition_image_layout);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createTexture: vkAllocateCommandBuffers failed for texture image transition layout!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createTexture: vkAllocateCommandBuffers successful for texture image transition layout!!\n");
	}

	VkCommandBufferBeginInfo vkCommandBufferBeginInfo_transition_image_layout;
	memset((void *)&vkCommandBufferBeginInfo_transition_image_layout, 0, sizeof(VkCommandBufferBeginInfo));

	vkCommandBufferBeginInfo_transition_image_layout.sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO;
	vkCommandBufferBeginInfo_transition_image_layout.pNext = NULL;
	vkCommandBufferBeginInfo_transition_image_layout.flags = VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT;

	fprintf(gpFile, "createTexture: Starting Command buffer recording for texture image transition layout Command Buffer\n");
	vkResult = vkBeginCommandBuffer(vkCommandBuffer_transition_image_layout, &vkCommandBufferBeginInfo_transition_image_layout);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createTexture: vkBeginCommandBuffer failed for texture image transition layout!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createTexture: vkBeginCommandBuffer successful for texture image transition layout!!\n");
	}

	// apply pipeline barriers ################################################################################################
	VkPipelineStageFlags vkPipelineStageFlags_src = 0;
	VkPipelineStageFlags vkPipelineStageFlags_dst = 0;
	VkImageMemoryBarrier vkImageMemoryBarrier;
	memset((void *)&vkImageMemoryBarrier, 0, sizeof(VkImageMemoryBarrier));

	vkImageMemoryBarrier.sType = VK_STRUCTURE_TYPE_IMAGE_MEMORY_BARRIER;
	vkImageMemoryBarrier.pNext = NULL;
	vkImageMemoryBarrier.oldLayout = VK_IMAGE_LAYOUT_UNDEFINED;
	vkImageMemoryBarrier.newLayout = VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL;
	vkImageMemoryBarrier.srcQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED;		//possibly used for cross-queue synchronisation
	vkImageMemoryBarrier.dstQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED;
	vkImageMemoryBarrier.image = vkImage_texture;
	vkImageMemoryBarrier.subresourceRange.aspectMask = VK_IMAGE_ASPECT_COLOR_BIT;
	vkImageMemoryBarrier.subresourceRange.baseArrayLayer = 0;
	vkImageMemoryBarrier.subresourceRange.baseMipLevel = 0;
	vkImageMemoryBarrier.subresourceRange.layerCount = 1;
	vkImageMemoryBarrier.subresourceRange.levelCount = 1;

	if (vkImageMemoryBarrier.oldLayout == VK_IMAGE_LAYOUT_UNDEFINED && vkImageMemoryBarrier.newLayout == VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL)
	{
		vkImageMemoryBarrier.srcAccessMask = 0;
		vkImageMemoryBarrier.dstAccessMask = VK_ACCESS_TRANSFER_WRITE_BIT;
		
		vkPipelineStageFlags_src = VK_PIPELINE_STAGE_TOP_OF_PIPE_BIT;
		vkPipelineStageFlags_dst = VK_PIPELINE_STAGE_TRANSFER_BIT;
	}
	else if (vkImageMemoryBarrier.oldLayout == VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL && vkImageMemoryBarrier.newLayout == VK_IMAGE_LAYOUT_SHADER_READ_ONLY_OPTIMAL)
	{
		vkImageMemoryBarrier.srcAccessMask = VK_ACCESS_TRANSFER_WRITE_BIT;
		vkImageMemoryBarrier.dstAccessMask = VK_ACCESS_SHADER_READ_BIT;
		
		vkPipelineStageFlags_src = VK_PIPELINE_STAGE_TRANSFER_BIT;
		vkPipelineStageFlags_dst = VK_PIPELINE_STAGE_FRAGMENT_SHADER_BIT;
	}
	else
	{
		fprintf(gpFile, "createTexture: Unsupported texture layout transition\n");
		return VK_ERROR_INITIALIZATION_FAILED;
	}

	vkCmdPipelineBarrier(
		vkCommandBuffer_transition_image_layout, vkPipelineStageFlags_src, vkPipelineStageFlags_dst, 
		0, 
		0, NULL, 					//For global memory barriers (count, pointer to barrier array)
		0, NULL, 					//For buffer memory barriers (count, pointer to barrier array)
		1, &vkImageMemoryBarrier	//For image memory barriers (count, pointer to barrier array)
	);

	//end command buffer
	vkResult = vkEndCommandBuffer(vkCommandBuffer_transition_image_layout);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createTexture: vkEndCommandBuffer failed for texture image transition layout!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createTexture: vkEndCommandBuffer successful for texture image transition layout!!\n");
	}

	//submit command buffer to queue
	VkSubmitInfo vkSubmitInfo_transition_image_layout;
	memset((void *)&vkSubmitInfo_transition_image_layout, 0, sizeof(VkSubmitInfo));

	vkSubmitInfo_transition_image_layout.sType = VK_STRUCTURE_TYPE_SUBMIT_INFO;
	vkSubmitInfo_transition_image_layout.pNext = NULL;
	vkSubmitInfo_transition_image_layout.commandBufferCount = 1;
	vkSubmitInfo_transition_image_layout.pCommandBuffers = &vkCommandBuffer_transition_image_layout;

	vkResult = vkQueueSubmit(vkQueue, 1, &vkSubmitInfo_transition_image_layout, VK_NULL_HANDLE);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createTexture: vkQueueSubmit failed for texture image transition layout!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createTexture: vkQueueSubmit successful for texture image transition layout!!\n");
	}

	//wait for queue
	vkResult = vkQueueWaitIdle(vkQueue);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createTexture: vkQueueWaitIdle failed for texture image transition layout!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createTexture: vkQueueWaitIdle successful for texture image transition layout!!\n");
	}

	//free command buffer
	vkFreeCommandBuffers(vkDevice, vkCommandPool, 1, &vkCommandBuffer_transition_image_layout);

	//Step 5: Copy image data from staging buffer to empty vk image 
	VkCommandBufferAllocateInfo vkCommandBufferAllocateInfo_buffer_to_image_copy;
	memset((void *)&vkCommandBufferAllocateInfo_buffer_to_image_copy, 0, sizeof(VkCommandBufferAllocateInfo));

	vkCommandBufferAllocateInfo_buffer_to_image_copy.sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO;
	vkCommandBufferAllocateInfo_buffer_to_image_copy.pNext = NULL;
	vkCommandBufferAllocateInfo_buffer_to_image_copy.commandPool = vkCommandPool;
	vkCommandBufferAllocateInfo_buffer_to_image_copy.commandBufferCount = 1;
	vkCommandBufferAllocateInfo_buffer_to_image_copy.level = VK_COMMAND_BUFFER_LEVEL_PRIMARY;

	VkCommandBuffer vkCommandBuffer_buffer_to_image_copy = VK_NULL_HANDLE;
	vkResult = vkAllocateCommandBuffers(vkDevice, &vkCommandBufferAllocateInfo_buffer_to_image_copy, &vkCommandBuffer_buffer_to_image_copy);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createTexture: vkAllocateCommandBuffers failed for buffer to image copy!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createTexture: vkAllocateCommandBuffers successful for buffer to image copy!!\n");
	}

	VkCommandBufferBeginInfo vkCommandBufferBeginInfo_buffer_to_image_copy;
	memset((void *)&vkCommandBufferBeginInfo_buffer_to_image_copy, 0, sizeof(VkCommandBufferBeginInfo));

	vkCommandBufferBeginInfo_buffer_to_image_copy.sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO;
	vkCommandBufferBeginInfo_buffer_to_image_copy.pNext = NULL;
	vkCommandBufferBeginInfo_buffer_to_image_copy.flags = VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT;

	fprintf(gpFile, "createTexture: Starting Command buffer recording for buffer to image copy Command Buffer\n");
	vkResult = vkBeginCommandBuffer(vkCommandBuffer_buffer_to_image_copy, &vkCommandBufferBeginInfo_buffer_to_image_copy);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createTexture: vkBeginCommandBuffer failed for buffer to image copy!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createTexture: vkBeginCommandBuffer successful for buffer to image copy!!\n");
	}

	//copy the buffer to image
	VkBufferImageCopy vkBufferImageCopy;
	memset((void *)& vkBufferImageCopy, 0, sizeof(VkBufferImageCopy));

	vkBufferImageCopy.bufferOffset = 0;
	vkBufferImageCopy.bufferRowLength = 0;
	vkBufferImageCopy.bufferImageHeight = 0;
	vkBufferImageCopy.imageSubresource.aspectMask = VK_IMAGE_ASPECT_COLOR_BIT;
	vkBufferImageCopy.imageSubresource.mipLevel = 0;
	vkBufferImageCopy.imageSubresource.baseArrayLayer = 0;
	vkBufferImageCopy.imageSubresource.layerCount = 1;
	vkBufferImageCopy.imageOffset.x = 0;
	vkBufferImageCopy.imageOffset.y = 0;
	vkBufferImageCopy.imageOffset.z = 0;
	vkBufferImageCopy.imageExtent.width = texture_width;
	vkBufferImageCopy.imageExtent.height = texture_height;
	vkBufferImageCopy.imageExtent.depth = 1;

	//copy buffer to image
	vkCmdCopyBufferToImage(vkCommandBuffer_buffer_to_image_copy, vkBuffer_stagingBuffer, vkImage_texture, VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL, 1, &vkBufferImageCopy);

	//end command buffer
	vkResult = vkEndCommandBuffer(vkCommandBuffer_buffer_to_image_copy);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createTexture: vkEndCommandBuffer failed for buffer to image copy!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createTexture: vkEndCommandBuffer successful for buffer to image copy!!\n");
	}

	//submit command buffer to queue
	VkSubmitInfo vkSubmitInfo_buffer_to_image_copy;
	memset((void *)&vkSubmitInfo_buffer_to_image_copy, 0, sizeof(VkSubmitInfo));

	vkSubmitInfo_buffer_to_image_copy.sType = VK_STRUCTURE_TYPE_SUBMIT_INFO;
	vkSubmitInfo_buffer_to_image_copy.pNext = NULL;
	vkSubmitInfo_buffer_to_image_copy.commandBufferCount = 1;
	vkSubmitInfo_buffer_to_image_copy.pCommandBuffers = &vkCommandBuffer_buffer_to_image_copy;

	vkResult = vkQueueSubmit(vkQueue, 1, &vkSubmitInfo_buffer_to_image_copy, VK_NULL_HANDLE);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createTexture: vkQueueSubmit failed for buffer to image copy!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createTexture: vkQueueSubmit successful for buffer to image copy!!\n");
	}

	//wait for queue
	vkResult = vkQueueWaitIdle(vkQueue);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createTexture: vkQueueWaitIdle failed for buffer to image copy!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createTexture: vkQueueWaitIdle successful for buffer to image copy!!\n");
	}

	//free command buffer
	vkFreeCommandBuffers(vkDevice, vkCommandPool, 1, &vkCommandBuffer_buffer_to_image_copy);

	//Step 6: Image Layout Transition for Shaders
	// VkCommandBufferAllocateInfo vkCommandBufferAllocateInfo_transition_image_layout;
	memset((void *)&vkCommandBufferAllocateInfo_transition_image_layout, 0, sizeof(VkCommandBufferAllocateInfo));

	vkCommandBufferAllocateInfo_transition_image_layout.sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO;
	vkCommandBufferAllocateInfo_transition_image_layout.pNext = NULL;
	vkCommandBufferAllocateInfo_transition_image_layout.commandPool = vkCommandPool;
	vkCommandBufferAllocateInfo_transition_image_layout.commandBufferCount = 1;
	vkCommandBufferAllocateInfo_transition_image_layout.level = VK_COMMAND_BUFFER_LEVEL_PRIMARY;

	vkCommandBuffer_transition_image_layout = VK_NULL_HANDLE;
	vkResult = vkAllocateCommandBuffers(vkDevice, &vkCommandBufferAllocateInfo_transition_image_layout, &vkCommandBuffer_transition_image_layout);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createTexture: vkAllocateCommandBuffers failed for texture image transition layout for shader!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createTexture: vkAllocateCommandBuffers successful for texture image transition layout for shader!!\n");
	}

	// VkCommandBufferBeginInfo vkCommandBufferBeginInfo_transition_image_layout;
	memset((void *)&vkCommandBufferBeginInfo_transition_image_layout, 0, sizeof(VkCommandBufferBeginInfo));

	vkCommandBufferBeginInfo_transition_image_layout.sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO;
	vkCommandBufferBeginInfo_transition_image_layout.pNext = NULL;
	vkCommandBufferBeginInfo_transition_image_layout.flags = VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT;

	fprintf(gpFile, "createTexture: Starting Command buffer recording for texture image transition layout for shader Command Buffer\n");
	vkResult = vkBeginCommandBuffer(vkCommandBuffer_transition_image_layout, &vkCommandBufferBeginInfo_transition_image_layout);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createTexture: vkBeginCommandBuffer failed for texture image transition layout for shader!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createTexture: vkBeginCommandBuffer successful for texture image transition layout for shader!!\n");
	}

	// apply pipeline barriers ################################################################################################
	vkPipelineStageFlags_src = 0;
	vkPipelineStageFlags_dst = 0;
	// VkImageMemoryBarrier vkImageMemoryBarrier;
	memset((void *)&vkImageMemoryBarrier, 0, sizeof(VkImageMemoryBarrier));

	vkImageMemoryBarrier.sType = VK_STRUCTURE_TYPE_IMAGE_MEMORY_BARRIER;
	vkImageMemoryBarrier.pNext = NULL;
	vkImageMemoryBarrier.oldLayout = VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL;
	vkImageMemoryBarrier.newLayout = VK_IMAGE_LAYOUT_SHADER_READ_ONLY_OPTIMAL;
	vkImageMemoryBarrier.srcQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED;		//possibly used for cross-queue synchronisation
	vkImageMemoryBarrier.dstQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED;
	vkImageMemoryBarrier.image = vkImage_texture;
	vkImageMemoryBarrier.subresourceRange.aspectMask = VK_IMAGE_ASPECT_COLOR_BIT;
	vkImageMemoryBarrier.subresourceRange.baseArrayLayer = 0;
	vkImageMemoryBarrier.subresourceRange.baseMipLevel = 0;
	vkImageMemoryBarrier.subresourceRange.layerCount = 1;
	vkImageMemoryBarrier.subresourceRange.levelCount = 1;

	if (vkImageMemoryBarrier.oldLayout == VK_IMAGE_LAYOUT_UNDEFINED && vkImageMemoryBarrier.newLayout == VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL)
	{
		vkImageMemoryBarrier.srcAccessMask = 0;
		vkImageMemoryBarrier.dstAccessMask = VK_ACCESS_TRANSFER_WRITE_BIT;
		
		vkPipelineStageFlags_src = VK_PIPELINE_STAGE_TOP_OF_PIPE_BIT;
		vkPipelineStageFlags_dst = VK_PIPELINE_STAGE_TRANSFER_BIT;
	}
	else if (vkImageMemoryBarrier.oldLayout == VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL && vkImageMemoryBarrier.newLayout == VK_IMAGE_LAYOUT_SHADER_READ_ONLY_OPTIMAL)
	{
		vkImageMemoryBarrier.srcAccessMask = VK_ACCESS_TRANSFER_WRITE_BIT;
		vkImageMemoryBarrier.dstAccessMask = VK_ACCESS_SHADER_READ_BIT;
		
		vkPipelineStageFlags_src = VK_PIPELINE_STAGE_TRANSFER_BIT;
		vkPipelineStageFlags_dst = VK_PIPELINE_STAGE_FRAGMENT_SHADER_BIT;
	}
	else
	{
		fprintf(gpFile, "createTexture: Unsupported texture layout transition\n");
		return VK_ERROR_INITIALIZATION_FAILED;
	}

	vkCmdPipelineBarrier(
		vkCommandBuffer_transition_image_layout, vkPipelineStageFlags_src, vkPipelineStageFlags_dst, 
		0, 0, NULL, 0, NULL, 1, &vkImageMemoryBarrier
	);

	//end command buffer
	vkResult = vkEndCommandBuffer(vkCommandBuffer_transition_image_layout);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createTexture: vkEndCommandBuffer failed for texture image transition layout for shader!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createTexture: vkEndCommandBuffer successful for texture image transition layout for shader!!\n");
	}

	//submit command buffer to queue
	// VkSubmitInfo vkSubmitInfo_transition_image_layout;
	memset((void *)&vkSubmitInfo_transition_image_layout, 0, sizeof(VkSubmitInfo));

	vkSubmitInfo_transition_image_layout.sType = VK_STRUCTURE_TYPE_SUBMIT_INFO;
	vkSubmitInfo_transition_image_layout.pNext = NULL;
	vkSubmitInfo_transition_image_layout.commandBufferCount = 1;
	vkSubmitInfo_transition_image_layout.pCommandBuffers = &vkCommandBuffer_transition_image_layout;

	vkResult = vkQueueSubmit(vkQueue, 1, &vkSubmitInfo_transition_image_layout, VK_NULL_HANDLE);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createTexture: vkQueueSubmit failed for texture image transition layout for shader!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createTexture: vkQueueSubmit successful for texture image transition layout for shader!!\n");
	}

	//wait for queue
	vkResult = vkQueueWaitIdle(vkQueue);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createTexture: vkQueueWaitIdle failed for texture image transition layout for shader!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createTexture: vkQueueWaitIdle successful for texture image transition layout for shader!!\n");
	}

	//free command buffer
	vkFreeCommandBuffers(vkDevice, vkCommandPool, 1, &vkCommandBuffer_transition_image_layout);

	//Step 7: Free Staging Buffer
	if (vkDeviceMemory_stagingBuffer)
	{
		vkFreeMemory(vkDevice, vkDeviceMemory_stagingBuffer, NULL);
		vkDeviceMemory_stagingBuffer = VK_NULL_HANDLE;
		fprintf(gpFile, "createTexture: vkFreeMemory - Vulkan device memory for texture Staging buffer freed successfully!\n");
	}

	if (vkBuffer_stagingBuffer)
	{
		vkDestroyBuffer(vkDevice, vkBuffer_stagingBuffer, NULL);
		vkBuffer_stagingBuffer = VK_NULL_HANDLE;
		fprintf(gpFile, "createTexture: vkDestroyBuffer - Vulkan buffer for texture staging buffer destroyed successfully!\n");
	}

	//Step 8: Create Image View
	VkImageViewCreateInfo vkImageViewCreateInfo;
	memset((void *)&vkImageViewCreateInfo, 0, sizeof(VkImageViewCreateInfo));

	vkImageViewCreateInfo.sType = VK_STRUCTURE_TYPE_IMAGE_VIEW_CREATE_INFO;
	vkImageViewCreateInfo.pNext = NULL;
	vkImageViewCreateInfo.flags = 0;
	vkImageViewCreateInfo.format = VK_FORMAT_R8G8B8A8_UNORM;
	vkImageViewCreateInfo.subresourceRange.aspectMask = VK_IMAGE_ASPECT_COLOR_BIT;
	vkImageViewCreateInfo.subresourceRange.baseMipLevel = 0;
	vkImageViewCreateInfo.subresourceRange.levelCount = 1;
	vkImageViewCreateInfo.subresourceRange.baseArrayLayer = 0;
	vkImageViewCreateInfo.subresourceRange.layerCount = 1;
	vkImageViewCreateInfo.viewType = VK_IMAGE_VIEW_TYPE_2D;
	vkImageViewCreateInfo.image = vkImage_texture;

	vkResult = vkCreateImageView(vkDevice, &vkImageViewCreateInfo, NULL, &vkImageView_texture);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createTexture: vkCreateImageView for texture image view failed!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createTexture: vkCreateImageView for texture image view successful!!\n");
	}

	//Step 9: Create Texture Sampler
	VkSamplerCreateInfo vkSamplerCreateInfo;
	memset((void *)&vkSamplerCreateInfo, 0, sizeof(VkSamplerCreateInfo));

	vkSamplerCreateInfo.sType = VK_STRUCTURE_TYPE_SAMPLER_CREATE_INFO;
	vkSamplerCreateInfo.pNext = NULL;
	// LINEAR + CLAMP_TO_EDGE for crisp, non-tiling text glyphs (the original
	// checkerboard used NEAREST + REPEAT).
	vkSamplerCreateInfo.magFilter = VK_FILTER_LINEAR;
	vkSamplerCreateInfo.minFilter = VK_FILTER_LINEAR;
	vkSamplerCreateInfo.mipmapMode = VK_SAMPLER_MIPMAP_MODE_LINEAR;
	vkSamplerCreateInfo.addressModeU = VK_SAMPLER_ADDRESS_MODE_CLAMP_TO_EDGE;
	vkSamplerCreateInfo.addressModeV = VK_SAMPLER_ADDRESS_MODE_CLAMP_TO_EDGE;
	vkSamplerCreateInfo.addressModeW = VK_SAMPLER_ADDRESS_MODE_CLAMP_TO_EDGE;
	vkSamplerCreateInfo.anisotropyEnable = VK_FALSE;
	vkSamplerCreateInfo.maxAnisotropy = 16;
	vkSamplerCreateInfo.borderColor = VK_BORDER_COLOR_INT_OPAQUE_BLACK;
	vkSamplerCreateInfo.unnormalizedCoordinates = VK_FALSE;
	vkSamplerCreateInfo.compareEnable = VK_FALSE;
	vkSamplerCreateInfo.compareOp = VK_COMPARE_OP_ALWAYS;

	vkResult = vkCreateSampler(vkDevice, &vkSamplerCreateInfo, NULL, &vkSampler_texture);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createTexture: vkCreateSampler for texture sampler failed!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createTexture: vkCreateSampler for texture sampler successful!!\n");
	}

	fprintf(gpFile, "\n\n----------CREATE TEXTURE() END----------\n\n");
	return vkResult;
}

//-----------------------------------------------------------------------------
// createFontAtlas
//
// Step 10 (foundation): bake a glyph atlas for the 95 printable ASCII chars
// using GDI, then upload it via createTexture(). The atlas is RGBA8 with
// RGB forced white and ALPHA = glyph coverage, so the (future) text shader
// just samples .a as the mask -- no format change needed in createTexture.
//
// Glyphs are laid out on a fixed COLS x ROWS grid of equal cells. Each cell's
// UV rect + the glyph advance are recorded in g_glyphs[] for the later
// text-geometry builder. The DIB is created top-down (negative biHeight) so
// its row order matches Vulkan's texel order directly.
//-----------------------------------------------------------------------------
VkResult createFontAtlas(void)
{
	VkResult createTexture(const uint8_t *image_data, int texture_width, int texture_height);

	const int FONT_HEIGHT = 32;
	const int COLS = 16;
	const int ROWS = 6;            // 16 * 6 = 96 cells >= 95 glyphs

	fprintf(gpFile, "\n\n----------CREATE FONT ATLAS() START----------\n\n");

	// 1. Memory DC + font.
	HDC screenDC = GetDC(NULL);
	HDC memDC    = CreateCompatibleDC(screenDC);
	ReleaseDC(NULL, screenDC);

	HFONT font = CreateFontA(
		-FONT_HEIGHT, 0, 0, 0, FW_NORMAL, FALSE, FALSE, FALSE,
		ANSI_CHARSET, OUT_TT_PRECIS, CLIP_DEFAULT_PRECIS,
		ANTIALIASED_QUALITY, DEFAULT_PITCH | FF_DONTCARE, "Consolas");
	HFONT oldFont = (HFONT)SelectObject(memDC, font);

	// 2. Cell size from the font's max metrics (Consolas is monospace, so
	//    every glyph fits the same cell and advance == cell width-ish).
	TEXTMETRICA tm;
	GetTextMetricsA(memDC, &tm);
	int cellW  = tm.tmMaxCharWidth + 2;
	int cellH  = tm.tmHeight + 2;
	int atlasW = COLS * cellW;
	int atlasH = ROWS * cellH;

	// 3. Top-down 32-bit DIB section to draw into.
	BITMAPINFO bmi;
	memset(&bmi, 0, sizeof(bmi));
	bmi.bmiHeader.biSize        = sizeof(BITMAPINFOHEADER);
	bmi.bmiHeader.biWidth       = atlasW;
	bmi.bmiHeader.biHeight      = -atlasH;     // negative = top-down rows
	bmi.bmiHeader.biPlanes      = 1;
	bmi.bmiHeader.biBitCount    = 32;
	bmi.bmiHeader.biCompression = BI_RGB;

	void   *dibBits = NULL;
	HBITMAP dib     = CreateDIBSection(memDC, &bmi, DIB_RGB_COLORS, &dibBits, NULL, 0);
	HBITMAP oldBmp  = (HBITMAP)SelectObject(memDC, dib);

	// 4. Clear to black, draw glyphs in white.
	RECT full = { 0, 0, atlasW, atlasH };
	FillRect(memDC, &full, (HBRUSH)GetStockObject(BLACK_BRUSH));
	SetBkMode(memDC, TRANSPARENT);
	SetTextColor(memDC, RGB(255, 255, 255));

	for (int i = 0; i < 95; i++)
	{
		char c   = (char)(32 + i);
		int  col = i % COLS;
		int  row = i / COLS;
		int  x   = col * cellW;
		int  y   = row * cellH;

		TextOutA(memDC, x + 1, y + 1, &c, 1);

		int adv = 0;
		GetCharWidth32A(memDC, (UINT)(unsigned char)c, (UINT)(unsigned char)c, &adv);

		g_glyphs[i].u0      = (float)x          / (float)atlasW;
		g_glyphs[i].v0      = (float)y          / (float)atlasH;
		g_glyphs[i].u1      = (float)(x + cellW) / (float)atlasW;
		g_glyphs[i].v1      = (float)(y + cellH) / (float)atlasH;
		g_glyphs[i].advance = adv;
	}
	GdiFlush();

	// 5. Convert the BGRA DIB into an RGBA8 atlas: white RGB, alpha = coverage.
	//    Glyphs were drawn white-on-black, so any colour channel equals the
	//    antialiased coverage of that texel.
	size_t   pixelCount = (size_t)atlasW * (size_t)atlasH;
	uint8_t *rgba       = (uint8_t *)malloc(pixelCount * 4);
	if (rgba == NULL)
	{
		fprintf(gpFile, "createFontAtlas: malloc failed for atlas buffer!!\n");
		SelectObject(memDC, oldBmp);
		SelectObject(memDC, oldFont);
		DeleteObject(dib);
		DeleteObject(font);
		DeleteDC(memDC);
		return VK_ERROR_INITIALIZATION_FAILED;
	}
	const uint8_t *src = (const uint8_t *)dibBits;   // BGRA, top-down
	for (size_t p = 0; p < pixelCount; p++)
	{
		uint8_t coverage = src[p * 4 + 0];   // B channel == coverage
		rgba[p * 4 + 0] = 255;
		rgba[p * 4 + 1] = 255;
		rgba[p * 4 + 2] = 255;
		rgba[p * 4 + 3] = coverage;
	}

	// 6. Stash dims for the later text-layout step.
	g_atlasCellW = cellW;
	g_atlasCellH = cellH;
	g_atlasW     = atlasW;
	g_atlasH     = atlasH;
	fprintf(gpFile, "createFontAtlas: atlas %dx%d, cell %dx%d baked!\n",
	        atlasW, atlasH, cellW, cellH);

	// 7. Upload through the repurposed createTexture().
	VkResult vkResult = createTexture(rgba, atlasW, atlasH);

	// 8. GDI cleanup.
	free(rgba);
	SelectObject(memDC, oldBmp);
	SelectObject(memDC, oldFont);
	DeleteObject(dib);
	DeleteObject(font);
	DeleteDC(memDC);

	fprintf(gpFile, "\n\n----------CREATE FONT ATLAS() END (result=%d)----------\n\n", vkResult);
	return vkResult;
}

//-----------------------------------------------------------------------------
// createTextVertexBuffer
//
// Host-visible, persistently-mapped vertex buffer holding up to TEXT_MAX_VERTS
// glyph-quad vertices. Filled each frame by updateTextGeometry(). Sized once;
// independent of window size, so it survives resize untouched.
//-----------------------------------------------------------------------------
VkResult createTextVertexBuffer(void)
{
	VkResult vkResult = VK_SUCCESS;
	VkDeviceSize size = sizeof(TextVertex) * TEXT_MAX_VERTS;

	VkBufferCreateInfo bci;
	memset((void *)&bci, 0, sizeof(bci));
	bci.sType       = VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO;
	bci.size        = size;
	bci.usage       = VK_BUFFER_USAGE_VERTEX_BUFFER_BIT;
	bci.sharingMode = VK_SHARING_MODE_EXCLUSIVE;

	vkResult = vkCreateBuffer(vkDevice, &bci, NULL, &vkBuffer_text);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createTextVertexBuffer: vkCreateBuffer failed (ERROR = %d)\n", vkResult);
		return vkResult;
	}

	VkMemoryRequirements mr;
	memset((void *)&mr, 0, sizeof(mr));
	vkGetBufferMemoryRequirements(vkDevice, vkBuffer_text, &mr);

	VkMemoryAllocateInfo mai;
	memset((void *)&mai, 0, sizeof(mai));
	mai.sType           = VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO;
	mai.allocationSize  = mr.size;
	mai.memoryTypeIndex = 0;
	for (uint32_t i = 0; i < vkPhysicalDeviceMemoryProperties.memoryTypeCount; i++)
	{
		if ((mr.memoryTypeBits & 1) == 1)
		{
			if (vkPhysicalDeviceMemoryProperties.memoryTypes[i].propertyFlags &
			    (VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT))
			{
				mai.memoryTypeIndex = i;
				break;
			}
		}
		mr.memoryTypeBits >>= 1;
	}

	vkResult = vkAllocateMemory(vkDevice, &mai, NULL, &vkDeviceMemory_text);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createTextVertexBuffer: vkAllocateMemory failed (ERROR = %d)\n", vkResult);
		return vkResult;
	}

	vkResult = vkBindBufferMemory(vkDevice, vkBuffer_text, vkDeviceMemory_text, 0);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createTextVertexBuffer: vkBindBufferMemory failed (ERROR = %d)\n", vkResult);
		return vkResult;
	}

	// Persistent mapping (HOST_COHERENT so no explicit flushes needed).
	vkResult = vkMapMemory(vkDevice, vkDeviceMemory_text, 0, size, 0, &g_textMapped);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createTextVertexBuffer: vkMapMemory failed (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	memset(g_textMapped, 0, (size_t)size);

	fprintf(gpFile, "createTextVertexBuffer: text VB created (%d verts max)\n", TEXT_MAX_VERTS);
	return VK_SUCCESS;
}

//-----------------------------------------------------------------------------
// updateTextGeometry
//
// Refills the mapped text VB with glyph quads for `str`, laid out left-to-right
// from the top-left corner. Pixel coordinates are converted to Vulkan NDC
// (top-left origin, +Y down). Unused vertices are zeroed -> degenerate tris.
//-----------------------------------------------------------------------------
void updateTextGeometry(const char *str)
{
	if (g_textMapped == NULL || g_atlasCellW == 0)
		return;

	TextVertex *v = (TextVertex *)g_textMapped;
	int vcount = 0;

	float scaleW = (float)g_atlasCellW * TEXT_SCALE;
	float scaleH = (float)g_atlasCellH * TEXT_SCALE;
	const float startX = 14.0f;   // top-left margin, pixels
	float penX   = startX;
	float penY   = 12.0f;
	float invW   = 1.0f / (float)winWidth;
	float invH   = 1.0f / (float)winHeight;

	for (const char *pc = str; *pc && (vcount + 6) <= TEXT_MAX_VERTS; ++pc)
	{
		unsigned char c = (unsigned char)*pc;
		if (c == '\n')             // newline: carriage return + line feed
		{
			penX  = startX;
			penY += scaleH * 1.15f;
			continue;
		}
		if (c < 32 || c > 126)     // skip other control chars; advance a little
		{
			penX += scaleW * 0.5f;
			continue;
		}
		const Glyph &g = g_glyphs[c - 32];

		float x0 = penX,           y0 = penY;
		float x1 = penX + scaleW,  y1 = penY + scaleH;

		float nx0 = x0 * invW * 2.0f - 1.0f;
		float ny0 = y0 * invH * 2.0f - 1.0f;
		float nx1 = x1 * invW * 2.0f - 1.0f;
		float ny1 = y1 * invH * 2.0f - 1.0f;

		TextVertex q[6] = {
			{ { nx0, ny0 }, { g.u0, g.v0 } },
			{ { nx1, ny0 }, { g.u1, g.v0 } },
			{ { nx1, ny1 }, { g.u1, g.v1 } },
			{ { nx0, ny0 }, { g.u0, g.v0 } },
			{ { nx1, ny1 }, { g.u1, g.v1 } },
			{ { nx0, ny1 }, { g.u0, g.v1 } },
		};
		memcpy(&v[vcount], q, sizeof(q));
		vcount += 6;

		penX += (float)g.advance * TEXT_SCALE;
	}

	// Degenerate the rest so stale glyphs from a longer previous string vanish.
	if (vcount < TEXT_MAX_VERTS)
		memset(&v[vcount], 0, sizeof(TextVertex) * (size_t)(TEXT_MAX_VERTS - vcount));
}

//create uniform buffer
VkResult createUniformBuffer(void)
{
	//function declarations
	VkResult updateUniformBuffer(void);

	//variable declarations
	VkResult vkResult = VK_SUCCESS;

	//code
	fprintf(gpFile, "\n\n----------CREATE UNIFORM BUFFER() START----------\n\n");

	//declare and memset vk buffer create info
	VkBufferCreateInfo vkBufferCreateInfo;
	memset((void *)&vkBufferCreateInfo, 0, sizeof(VkBufferCreateInfo));

	vkBufferCreateInfo.sType = VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO;
	vkBufferCreateInfo.pNext = NULL;
	vkBufferCreateInfo.flags = 0;		//valid flags are used in scattered/sparse buffers
	vkBufferCreateInfo.size = sizeof(MyUniformData);
	vkBufferCreateInfo.usage = VK_BUFFER_USAGE_UNIFORM_BUFFER_BIT;

	//memset global uniform data struct
	memset((void *)&uniformData, 0, sizeof(UniformData));

	//create vk buffer
	vkResult = vkCreateBuffer(vkDevice, &vkBufferCreateInfo, NULL, &uniformData.vkBuffer);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createUniformBuffer: vkCreateBuffer failed!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createUniformBuffer: vkCreateBuffer successful!!\n");
	}

	//get memory requirements
	VkMemoryRequirements vkMemoryRequirements;
	memset((void *)&vkMemoryRequirements, 0, sizeof(VkMemoryRequirements));

	vkGetBufferMemoryRequirements(vkDevice, uniformData.vkBuffer, &vkMemoryRequirements);

	//allocate memory info
	VkMemoryAllocateInfo vkMemoryAllocateInfo;
	memset((void *)&vkMemoryAllocateInfo, 0, sizeof(VkMemoryAllocateInfo));

	vkMemoryAllocateInfo.sType = VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO;
	vkMemoryAllocateInfo.pNext = NULL;
	vkMemoryAllocateInfo.allocationSize = vkMemoryRequirements.size;	//This is regional size determined and aligned by vulkan, not the byte size of our vertex buffer array
	vkMemoryAllocateInfo.memoryTypeIndex = 0;	//initial value before reassigning it in the next loop
	
	for (uint32_t i = 0; i < vkPhysicalDeviceMemoryProperties.memoryTypeCount; i++)
	{
		if ((vkMemoryRequirements.memoryTypeBits & 1) == 1)
		{
			if (vkPhysicalDeviceMemoryProperties.memoryTypes[i].propertyFlags & VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT)
			{
				vkMemoryAllocateInfo.memoryTypeIndex = i;
				break;
			}
		}
		vkMemoryRequirements.memoryTypeBits >>= 1;
	}

	//allocate this memory
	vkResult = vkAllocateMemory(vkDevice, &vkMemoryAllocateInfo, NULL, &uniformData.vkDeviceMemory);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createUniformBuffer: vkAllocateMemory failed!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createUniformBuffer: vkAllocateMemory successful!!\n");
	}

	//bind vulkan memory
	vkResult = vkBindBufferMemory(vkDevice, uniformData.vkBuffer, uniformData.vkDeviceMemory, 0);	//binds vulkan device memory buffer handle with vulkan buffer memory handle
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createUniformBuffer: vkBindBufferMemory failed!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createUniformBuffer: vkBindBufferMemory successful!!\n");
	}

	//update uniform buffer
	vkResult = updateUniformBuffer();
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createUniformBuffer: updateUniformBuffer failed!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createUniformBuffer: updateUniformBuffer successful!!\n");
	}

	fprintf(gpFile, "\n\n----------CREATE UNIFORM BUFFER() END----------\n\n");
	return vkResult;
}

//update uniform buffer
VkResult updateUniformBuffer(void)
{
	//variable declarations
	VkResult vkResult = VK_SUCCESS;

	//code
	MyUniformData myUniformData;
	memset((void *)&myUniformData, 0, sizeof(MyUniformData));

	//------------------------------------------------------------
	//---------------------MVP MATRIX UNIFORMS--------------------
	//------------------------------------------------------------

	// Model matrix: the planet stays at the world origin and only carries
	// its own axial spin (Q/E). The camera -- not the model -- now provides
	// the distance and viewing angle.
	myUniformData.modelMatrix = glm::rotate(glm::mat4(1.0f), anglePlanet,
	                                        glm::vec3(0.0f, 1.0f, 0.0f));

	// View matrix: orbital camera. Place the eye on a sphere of radius
	// gCamDistance around the origin, parameterised by yaw (around +Y) and
	// pitch (elevation), and aim it at the planet centre.
	glm::vec3 eye;
	eye.x = gCamDistance * cosf(gCamPitch) * sinf(gCamYaw);
	eye.y = gCamDistance * sinf(gCamPitch);
	eye.z = gCamDistance * cosf(gCamPitch) * cosf(gCamYaw);
	myUniformData.viewMatrix = glm::lookAt(eye,
	                                       glm::vec3(0.0f, 0.0f, 0.0f),
	                                       glm::vec3(0.0f, 1.0f, 0.0f));

	glm::mat4 perspectiveProjectionMatrix = glm::perspective(
		glm::radians(45.0f),
		(float)winWidth / (float)winHeight,
		0.1f,
		100.0f
	);
	perspectiveProjectionMatrix[1][1] = perspectiveProjectionMatrix[1][1] * (-1.0f);
	myUniformData.projectionMatrix = perspectiveProjectionMatrix;

	//------------------------------------------------------------
	//----------------------LIGHTING UNIFORMS---------------------
	//------------------------------------------------------------

	//lights
	myUniformData.lightAmbient[0] = 0.01f;
	myUniformData.lightAmbient[1] = 0.01f;
	myUniformData.lightAmbient[2] = 0.01f;
	myUniformData.lightAmbient[3] = 1.0f;

	myUniformData.lightDiffuse[0] = 1.0f;
	myUniformData.lightDiffuse[1] = 1.0f;
	myUniformData.lightDiffuse[2] = 1.0f;
	myUniformData.lightDiffuse[3] = 1.0f;

	myUniformData.lightSpecular[0] = 1.0f;
	myUniformData.lightSpecular[1] = 1.0f;
	myUniformData.lightSpecular[2] = 1.0f;
	myUniformData.lightSpecular[3] = 1.0f;

	// ----- Host star world placement -------------------------------------
	// STAR_WORLD_POS is now treated as a *direction* reference; the actual
	// distance comes from the orbital semi-major axis (pl_orbsmax, AU) since
	// that IS the star<->planet distance. AU is mapped to scene units
	// logarithmically (1 AU -> 8 units, +4 units per decade) and clamped so
	// the star stays outside the planet and within camera reach. When the
	// orbit is unknown we keep the reference distance (|STAR_WORLD_POS|).
	float refMag = sqrtf(STAR_WORLD_POS[0]*STAR_WORLD_POS[0]
	                   + STAR_WORLD_POS[1]*STAR_WORLD_POS[1]
	                   + STAR_WORLD_POS[2]*STAR_WORLD_POS[2]);
	float starDir[3] = { STAR_WORLD_POS[0]/refMag,
	                     STAR_WORLD_POS[1]/refMag,
	                     STAR_WORLD_POS[2]/refMag };

	float starDist        = refMag;       // fallback when orbit unknown
	float starVisualRadius = STAR_RADIUS; // fallback when radius unknown
	if (!g_planets.empty())
	{
		const PlanetParams &pc = g_planets[g_currentPlanet];

		float au = pc.orbit_smax_au;
		if (au == au && au > 0.0f)        // au == au is false for NaN
		{
			float d = (abs(8.0f + 4.0f * log10f(au)) + 1.0f) * 5.0f;
			if (d < MIN_STAR_DIST)  d = MIN_STAR_DIST;
			if (d > MAX_STAR_DIST) d = MAX_STAR_DIST;
			starDist = d;
		}

		float rs = pc.star.radius_solar;
		if (rs == rs && rs > 0.0f)        // not NaN
		{
			float f = rs;
			if (f < 0.4f) f = 0.4f;
			if (f > 2.5f) f = 2.5f;
			starVisualRadius = STAR_RADIUS * f;
		}
	}
	float starWorldPos[3] = { starDir[0]*starDist,
	                          starDir[1]*starDist,
	                          starDir[2]*starDist };

	// Light originates at the host star. The planet vertex shader computes
	// lightDirection = lightPosition - eyeCoordinates (EYE space), so we
	// transform the star's world position by the view matrix here on the CPU.
	// That keeps the lit hemisphere facing the visible star as the camera
	// orbits. lightDiffuse / lightSpecular are tinted by the star colour below.
	glm::vec4 eyeLightPos = myUniformData.viewMatrix
		* glm::vec4(starWorldPos[0], starWorldPos[1], starWorldPos[2], 1.0f);
	myUniformData.lightPosition[0] = eyeLightPos.x;
	myUniformData.lightPosition[1] = eyeLightPos.y;
	myUniformData.lightPosition[2] = eyeLightPos.z;
	myUniformData.lightPosition[3] = 1.0f;

	// Host-star sphere transform: translate to the computed world position,
	// scale to the visual radius. The glow halo auto-tracks this size
	// (starGlow.vert recovers the scale from the matrix).
	myUniformData.starModelMatrix =
		glm::scale(
			glm::translate(glm::mat4(1.0f),
			               glm::vec3(starWorldPos[0], starWorldPos[1], starWorldPos[2])),
			glm::vec3(starVisualRadius));

	//materials
	myUniformData.materialAmbient[0] = 0.0f;
	myUniformData.materialAmbient[1] = 0.0f;
	myUniformData.materialAmbient[2] = 0.0f;
	myUniformData.materialAmbient[3] = 1.0f;

	myUniformData.materialDiffuse[0] = 0.4f;
	myUniformData.materialDiffuse[1] = 0.2f;
	myUniformData.materialDiffuse[2] = 0.8f;
	myUniformData.materialDiffuse[3] = 1.0f;

	myUniformData.materialSpecular[0] = 0.7f;
	myUniformData.materialSpecular[1] = 0.7f;
	myUniformData.materialSpecular[2] = 0.7f;
	myUniformData.materialSpecular[3] = 1.0f;

	myUniformData.materialShininess = 128.0f;

	if (bLight == TRUE)
	{
		myUniformData.lKeyPressed = 1;
	}
	else
	{
		myUniformData.lKeyPressed = 0;
	}

	// Wall-clock seconds since renderer start. Drives star twinkle in the
	// skybox shader; nothing else reads it today.
	static ULONGLONG s_startTickMs = 0;
	ULONGLONG nowMs = GetTickCount64();
	if (s_startTickMs == 0) s_startTickMs = nowMs;
	myUniformData.timeSeconds = (float)((nowMs - s_startTickMs) * 0.001);

	//------------------------------------------------------------
	//-------------------PLANET UNIFORMS--------------------------
	//------------------------------------------------------------
	// Pull the currently-selected planet (set by VK_LEFT / VK_RIGHT) and
	// pack it into the new vec4 slots. If g_planets is empty for any reason
	// we leave the new fields zeroed (the memset above handles that).
	if (!g_planets.empty())
	{
		const PlanetParams &p = g_planets[g_currentPlanet];

		// Surface block: zeroed for pure gas giants (has_surface == 0). When
		// missing we fall back to a neutral grey so the shader still has
		// *something* to display in the rare "unknown" case where neither
		// surface nor gas branches make sense.
		if (p.has_surface)
		{
			myUniformData.surfaceLandColor[0] = p.surface.land_color_rgb[0];
			myUniformData.surfaceLandColor[1] = p.surface.land_color_rgb[1];
			myUniformData.surfaceLandColor[2] = p.surface.land_color_rgb[2];
			myUniformData.surfaceLandColor[3] = p.surface.land_fraction;

			myUniformData.surfaceWaterColor[0] = p.surface.water_color_rgb[0];
			myUniformData.surfaceWaterColor[1] = p.surface.water_color_rgb[1];
			myUniformData.surfaceWaterColor[2] = p.surface.water_color_rgb[2];
			myUniformData.surfaceWaterColor[3] = p.surface.ice_fraction;

			myUniformData.surfaceIceColor[0] = p.surface.ice_color_rgb[0];
			myUniformData.surfaceIceColor[1] = p.surface.ice_color_rgb[1];
			myUniformData.surfaceIceColor[2] = p.surface.ice_color_rgb[2];
			myUniformData.surfaceIceColor[3] = p.surface.land_variation;

			myUniformData.surfaceNoise[0] = p.surface.noise_scale;
			myUniformData.surfaceNoise[1] = (float)p.surface.noise_octaves;
		}
		else
		{
			// neutral grey fallback so a pure gas giant still has a sane
			// .xyz value if the shader accidentally samples surfaceLandColor.
			myUniformData.surfaceLandColor[0] = 0.5f;
			myUniformData.surfaceLandColor[1] = 0.5f;
			myUniformData.surfaceLandColor[2] = 0.5f;
			myUniformData.surfaceLandColor[3] = 1.0f;
		}

		// Atmosphere block (always present in JSON).
		myUniformData.atmosphereColor[0] = p.atmosphere.color_linear_rgb[0];
		myUniformData.atmosphereColor[1] = p.atmosphere.color_linear_rgb[1];
		myUniformData.atmosphereColor[2] = p.atmosphere.color_linear_rgb[2];
		myUniformData.atmosphereColor[3] = p.atmosphere.present ? 1.0f : 0.0f;

		myUniformData.atmosphereParams[0] = p.atmosphere.thickness_rel;
		myUniformData.atmosphereParams[1] = p.atmosphere.density;

		// Gas block: similar fallback (neutral) when missing.
		if (p.has_gas)
		{
			myUniformData.gasBandColorA[0] = p.gas.band_color_a_rgb[0];
			myUniformData.gasBandColorA[1] = p.gas.band_color_a_rgb[1];
			myUniformData.gasBandColorA[2] = p.gas.band_color_a_rgb[2];
			myUniformData.gasBandColorA[3] = (float)p.gas.band_count;

			myUniformData.gasBandColorB[0] = p.gas.band_color_b_rgb[0];
			myUniformData.gasBandColorB[1] = p.gas.band_color_b_rgb[1];
			myUniformData.gasBandColorB[2] = p.gas.band_color_b_rgb[2];
			myUniformData.gasBandColorB[3] = p.gas.turbulence;
		}
		else
		{
			// fallback so the shader's gaseous branch has something sane.
			myUniformData.gasBandColorA[0] = 0.5f;
			myUniformData.gasBandColorA[1] = 0.5f;
			myUniformData.gasBandColorA[2] = 0.5f;
			myUniformData.gasBandColorA[3] = 8.0f;
			myUniformData.gasBandColorB[0] = 0.7f;
			myUniformData.gasBandColorB[1] = 0.7f;
			myUniformData.gasBandColorB[2] = 0.7f;
			myUniformData.gasBandColorB[3] = 0.3f;
		}

		// Star block (always populated by the estimator).
		myUniformData.starColor[0] = p.star.color_linear_rgb[0];
		myUniformData.starColor[1] = p.star.color_linear_rgb[1];
		myUniformData.starColor[2] = p.star.color_linear_rgb[2];
		myUniformData.starColor[3] = p.star.luminosity_relative;

		// Tint the light by the host star's colour (Step 6). The planet is
		// now lit by light of the star's actual hue (warm for K/M dwarfs,
		// blue-white for hot stars) instead of pure white. Done here on the
		// CPU so the shaders stay unchanged. Ambient is left near-black.
		myUniformData.lightDiffuse[0] = p.star.color_linear_rgb[0];
		myUniformData.lightDiffuse[1] = p.star.color_linear_rgb[1];
		myUniformData.lightDiffuse[2] = p.star.color_linear_rgb[2];
		myUniformData.lightDiffuse[3] = 1.0f;

		myUniformData.lightSpecular[0] = p.star.color_linear_rgb[0];
		myUniformData.lightSpecular[1] = p.star.color_linear_rgb[1];
		myUniformData.lightSpecular[2] = p.star.color_linear_rgb[2];
		myUniformData.lightSpecular[3] = 1.0f;

		// Scalars (gaseousBlend, seed, classification packed as floats).
		myUniformData.planetScalars[0] = p.gaseous_blend;
		myUniformData.planetScalars[1] = (float)p.seed;
		myUniformData.planetScalars[2] = (float)(int)p.classification;

		// Cloud block (rendered on the atmosphere shell). coverage 0 = none.
		myUniformData.cloudColor[0] = p.clouds.color_rgb[0];
		myUniformData.cloudColor[1] = p.clouds.color_rgb[1];
		myUniformData.cloudColor[2] = p.clouds.color_rgb[2];
		myUniformData.cloudColor[3] = p.clouds.coverage;
		myUniformData.cloudParams[0] = p.clouds.opacity;
		myUniformData.cloudParams[1] = p.clouds.reflectivity;
		myUniformData.cloudParams[2] = bAtmosphere ? 1.0f : 0.0f;   // shell on/off ('C')
		myUniformData.cloudParams[3] = 0.0f;
	}

	//map uniform buffer
	void *data = NULL;
	vkResult = vkMapMemory(vkDevice, uniformData.vkDeviceMemory, 0, sizeof(MyUniformData), 0, &data);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "updateUniformBuffer: vkMapMemory failed!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}

	//copy uniform data to the mapped buffer
	memcpy(data, &myUniformData, sizeof(MyUniformData));

	//unmap memory
	vkUnmapMemory(vkDevice, uniformData.vkDeviceMemory);

	return vkResult;
}

VkResult createShader(const char *szFileName, VkShaderModule *pShaderModule)
{
	//variable declarations
	VkResult vkResult = VK_SUCCESS;

	//code
	fprintf(gpFile, "\n\n----------CREATE SHADERS() START----------\n\n");
	//declare file pointer
	FILE *fp = NULL;
	size_t size;

	fp = fopen(szFileName, "rb");
	if (fp == NULL)
	{
		fprintf(gpFile, "createShaders: Failed to open %s!!\n", szFileName);
		vkResult = VK_ERROR_INITIALIZATION_FAILED;
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "createShaders: %s shader file opened successfully!!\n", szFileName);
	}

	//seek to eof and get size
	fseek(fp, 0L, SEEK_END);
	size = ftell(fp);
	if (size == 0)
	{
		fprintf(gpFile, "createShaders: file size of %s is ZERO, exiting now!!\n", szFileName);
		vkResult = VK_ERROR_INITIALIZATION_FAILED;
		return vkResult;
	}

	fseek(fp, 0L, SEEK_SET);

	//read file data
	char *shaderData = (char *)malloc(sizeof(char) * size);
	if (shaderData == NULL)
	{
		fprintf(gpFile, "createShaders: Memory Allocation to shaderData for vertex shader Failed!!, exiting now!\n");
		vkResult = VK_ERROR_INITIALIZATION_FAILED;
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "createShaders: Memory Allocation to shaderData for vertex shader Successful!!\n");
	}

	size_t retval = fread(shaderData, size, 1, fp);
	if (retval == 0)
	{
		fprintf(gpFile, "createShaders: Failed to read %s into shaderData!!\n", szFileName);
		vkResult = VK_ERROR_INITIALIZATION_FAILED;
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "createShaders: %s shader file read into shaderData successfully!!\n", szFileName);
	}

	//close file pointer
	fclose(fp);

	//shader module create info
	VkShaderModuleCreateInfo vkShaderModuleCreateInfo;
	memset((void *)&vkShaderModuleCreateInfo, 0, sizeof(VkShaderModuleCreateInfo));

	vkShaderModuleCreateInfo.sType = VK_STRUCTURE_TYPE_SHADER_MODULE_CREATE_INFO;
	vkShaderModuleCreateInfo.pNext = NULL;
	vkShaderModuleCreateInfo.flags = 0;		//this is reserved, hence must be zero
	vkShaderModuleCreateInfo.codeSize = size;
	vkShaderModuleCreateInfo.pCode = (uint32_t *)shaderData;

	vkResult = vkCreateShaderModule(vkDevice, &vkShaderModuleCreateInfo, NULL, pShaderModule);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createShaders: vkCreateShaderModule failed for %s!! (ERROR = %d)\n", szFileName, vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createShaders: vkCreateShaderModule successful for %s!!\n", szFileName);
	}

	if (shaderData)
	{
		free(shaderData);
		shaderData = NULL;
	}

	fprintf(gpFile, "createShaders: shader Module for %s created successfully!!\n", szFileName);

	return vkResult;
}

//create descriptor set layout
VkResult createDescriptorSetLayout(void)
{
	//variable declarations
	VkResult vkResult = VK_SUCCESS;

	//code
	fprintf(gpFile, "\n\n----------CREATE DESCRIPTOR SET LAYOUT() START----------\n\n");

	//initialize descriptor set bindings:
	//  binding 0 = uniform buffer (vertex + fragment)  -- the existing UBO
	//  binding 1 = combined image sampler (fragment)   -- the glyph atlas (Step 10)
	// Adding binding 1 is safe for the existing pipelines: shaders that don't
	// reference it simply ignore it.
	VkDescriptorSetLayoutBinding vkDescriptorSetLayoutBinding_Array[2];
	memset((void *)vkDescriptorSetLayoutBinding_Array, 0, sizeof(vkDescriptorSetLayoutBinding_Array));

	vkDescriptorSetLayoutBinding_Array[0].descriptorType = VK_DESCRIPTOR_TYPE_UNIFORM_BUFFER;
	vkDescriptorSetLayoutBinding_Array[0].binding = 0;	//this 0 relates to the 0 number binding in the vertex shader
	vkDescriptorSetLayoutBinding_Array[0].descriptorCount = 1;
	vkDescriptorSetLayoutBinding_Array[0].stageFlags = VK_SHADER_STAGE_VERTEX_BIT | VK_SHADER_STAGE_FRAGMENT_BIT;
	vkDescriptorSetLayoutBinding_Array[0].pImmutableSamplers = NULL;

	vkDescriptorSetLayoutBinding_Array[1].descriptorType = VK_DESCRIPTOR_TYPE_COMBINED_IMAGE_SAMPLER;
	vkDescriptorSetLayoutBinding_Array[1].binding = 1;	//binding 1 in text.frag
	vkDescriptorSetLayoutBinding_Array[1].descriptorCount = 1;
	vkDescriptorSetLayoutBinding_Array[1].stageFlags = VK_SHADER_STAGE_FRAGMENT_BIT;
	vkDescriptorSetLayoutBinding_Array[1].pImmutableSamplers = NULL;

	//desc set layout create info
	VkDescriptorSetLayoutCreateInfo vkDescriptorSetLayoutCreateInfo;
	memset((void *)&vkDescriptorSetLayoutCreateInfo, 0, sizeof(VkDescriptorSetLayoutCreateInfo));

	vkDescriptorSetLayoutCreateInfo.sType = VK_STRUCTURE_TYPE_DESCRIPTOR_SET_LAYOUT_CREATE_INFO;
	vkDescriptorSetLayoutCreateInfo.pNext = NULL;
	vkDescriptorSetLayoutCreateInfo.flags = 0;
	vkDescriptorSetLayoutCreateInfo.bindingCount = 2;
	vkDescriptorSetLayoutCreateInfo.pBindings = vkDescriptorSetLayoutBinding_Array;

	//before this point, there were no uniforms, hence no bindingsm, so the members bindingCount and pBindings were not used
	//In this application and henceforth, our shaders are going to have atleast one uniform i.e. atleast one descriptor set and hence
	//above 2 members will be used by the new type VkDescriptorSetLayoutBinding

	//create descriptor set layout
	vkResult = vkCreateDescriptorSetLayout(vkDevice, &vkDescriptorSetLayoutCreateInfo, NULL, &vkDescriptorSetLayout);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createDescriptorSetLayout: vkCreateDescriptorSetLayout failed!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createDescriptorSetLayout: vkCreateDescriptorSetLayout successful!!\n");
	}

	fprintf(gpFile, "\n\n----------CREATE DESCRIPTOR SET LAYOUT() END----------\n\n");
	return vkResult;
}

//create pipeline layout
VkResult createPipelineLayout(void)
{
	//variable declarations
	VkResult vkResult = VK_SUCCESS;

	//code
	fprintf(gpFile, "\n\n----------CREATE PIPELINE LAYOUT() START----------\n\n");
	
	//pipeline layout create info
	VkPipelineLayoutCreateInfo vkPipelineLayoutCreateInfo;
	memset((void *)&vkPipelineLayoutCreateInfo, 0, sizeof(VkPipelineLayoutCreateInfo));

	vkPipelineLayoutCreateInfo.sType = VK_STRUCTURE_TYPE_PIPELINE_LAYOUT_CREATE_INFO;
	vkPipelineLayoutCreateInfo.pNext = NULL;
	vkPipelineLayoutCreateInfo.flags = 0;
	vkPipelineLayoutCreateInfo.setLayoutCount = 1;
	vkPipelineLayoutCreateInfo.pSetLayouts = &vkDescriptorSetLayout;
	vkPipelineLayoutCreateInfo.pushConstantRangeCount = 0;
	vkPipelineLayoutCreateInfo.pPushConstantRanges = NULL;

	//create pipeline layout
	vkResult = vkCreatePipelineLayout(vkDevice, &vkPipelineLayoutCreateInfo, NULL, &vkPipelineLayout);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createPipelineLayout: vkCreatePipelineLayout failed!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createPipelineLayout: vkCreatePipelineLayout successful!!\n");
	}

	fprintf(gpFile, "\n\n----------CREATE PIPELINE LAYOUT() END----------\n\n");
	return vkResult;
}

VkResult createDescriptorPool(void)
{
	//variable declarations
	VkResult vkResult = VK_SUCCESS;

	//code
	fprintf(gpFile, "\n\n----------CREATE DESCRIPTOR POOL() START----------\n\n");
	
	//pool sizes: one UBO (binding 0) + one combined image sampler (binding 1).
	VkDescriptorPoolSize vkDescriptorPoolSize_Array[2];
	memset((void *)vkDescriptorPoolSize_Array, 0, sizeof(vkDescriptorPoolSize_Array));

	vkDescriptorPoolSize_Array[0].type = VK_DESCRIPTOR_TYPE_UNIFORM_BUFFER;
	vkDescriptorPoolSize_Array[0].descriptorCount = 1;

	vkDescriptorPoolSize_Array[1].type = VK_DESCRIPTOR_TYPE_COMBINED_IMAGE_SAMPLER;
	vkDescriptorPoolSize_Array[1].descriptorCount = 1;

	//create descriptor pool
	VkDescriptorPoolCreateInfo vkDescriptorPoolCreateInfo;
	memset((void *)&vkDescriptorPoolCreateInfo, 0, sizeof(VkDescriptorPoolCreateInfo));

	vkDescriptorPoolCreateInfo.sType = VK_STRUCTURE_TYPE_DESCRIPTOR_POOL_CREATE_INFO;
	vkDescriptorPoolCreateInfo.pNext = NULL;
	vkDescriptorPoolCreateInfo.flags = 0;
	vkDescriptorPoolCreateInfo.poolSizeCount = 2;
	vkDescriptorPoolCreateInfo.pPoolSizes = vkDescriptorPoolSize_Array;
	vkDescriptorPoolCreateInfo.maxSets = 1;

	vkResult = vkCreateDescriptorPool(vkDevice, &vkDescriptorPoolCreateInfo, NULL, &vkDescriptorPool);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createDescriptorPool: vkCreateDescriptorPool failed!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createDescriptorPool: vkCreateDescriptorPool successful!!\n");
	}

	fprintf(gpFile, "\n\n----------CREATE DESCRIPTOR POOL() END----------\n\n");
	return vkResult;
}

VkResult createDescriptorSet(void)
{
	//variable declarations
	VkResult vkResult = VK_SUCCESS;

	//code
	fprintf(gpFile, "\n\n----------CREATE DESCRIPTOR SET() START----------\n\n");

	//initialize descriptor set allocation info
	VkDescriptorSetAllocateInfo vkDescriptorSetAllocateInfo;
	memset((void *)&vkDescriptorSetAllocateInfo, 0, sizeof(VkDescriptorSetAllocateInfo));

	vkDescriptorSetAllocateInfo.sType = VK_STRUCTURE_TYPE_DESCRIPTOR_SET_ALLOCATE_INFO;
	vkDescriptorSetAllocateInfo.pNext = NULL;
	vkDescriptorSetAllocateInfo.descriptorPool = vkDescriptorPool;
	vkDescriptorSetAllocateInfo.descriptorSetCount = 1;
	vkDescriptorSetAllocateInfo.pSetLayouts = &vkDescriptorSetLayout;

	vkResult = vkAllocateDescriptorSets(vkDevice, &vkDescriptorSetAllocateInfo, &vkDescriptorSet);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createDescriptorSet: vkAllocateDescriptorSets failed!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createDescriptorSet: vkAllocateDescriptorSets successful!!\n");
	}

	//describe whether we want a buffer or an image as uniform
	VkDescriptorBufferInfo vkDescriptorBufferInfo;
	memset((void *)&vkDescriptorBufferInfo, 0, sizeof(VkDescriptorBufferInfo));

	vkDescriptorBufferInfo.buffer = uniformData.vkBuffer;
	vkDescriptorBufferInfo.offset = 0;
	vkDescriptorBufferInfo.range = sizeof(MyUniformData);

	//update the above descriptor set directly to the shader
	//there are two ways to update
	//1. writing this directly to the shader OR
	//2. copying from one shader to another.
	// copying works only when the descriptor set has already been written to another shader before i.e. this data is already in the gpu and we simply copy the descriptor set data within the gpu across shaders
	
	// Image info for binding 1 (the glyph atlas). The atlas was created by
	// createFontAtlas() earlier in initialize(), so the view + sampler are
	// valid here.
	VkDescriptorImageInfo vkDescriptorImageInfo;
	memset((void *)&vkDescriptorImageInfo, 0, sizeof(VkDescriptorImageInfo));
	vkDescriptorImageInfo.sampler     = vkSampler_texture;
	vkDescriptorImageInfo.imageView   = vkImageView_texture;
	vkDescriptorImageInfo.imageLayout = VK_IMAGE_LAYOUT_SHADER_READ_ONLY_OPTIMAL;

	VkWriteDescriptorSet vkWriteDescriptorSet_Array[2];
	memset((void *)vkWriteDescriptorSet_Array, 0, sizeof(vkWriteDescriptorSet_Array));

	// binding 0: uniform buffer
	vkWriteDescriptorSet_Array[0].sType = VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET;
	vkWriteDescriptorSet_Array[0].pNext = NULL;
	vkWriteDescriptorSet_Array[0].dstSet = vkDescriptorSet;
	vkWriteDescriptorSet_Array[0].dstArrayElement = 0;
	vkWriteDescriptorSet_Array[0].descriptorCount = 1;
	vkWriteDescriptorSet_Array[0].descriptorType = VK_DESCRIPTOR_TYPE_UNIFORM_BUFFER;
	vkWriteDescriptorSet_Array[0].pBufferInfo = &vkDescriptorBufferInfo;
	vkWriteDescriptorSet_Array[0].pImageInfo = NULL;
	vkWriteDescriptorSet_Array[0].pTexelBufferView = NULL;
	vkWriteDescriptorSet_Array[0].dstBinding = 0;

	// binding 1: glyph atlas (combined image sampler)
	vkWriteDescriptorSet_Array[1].sType = VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET;
	vkWriteDescriptorSet_Array[1].pNext = NULL;
	vkWriteDescriptorSet_Array[1].dstSet = vkDescriptorSet;
	vkWriteDescriptorSet_Array[1].dstArrayElement = 0;
	vkWriteDescriptorSet_Array[1].descriptorCount = 1;
	vkWriteDescriptorSet_Array[1].descriptorType = VK_DESCRIPTOR_TYPE_COMBINED_IMAGE_SAMPLER;
	vkWriteDescriptorSet_Array[1].pBufferInfo = NULL;
	vkWriteDescriptorSet_Array[1].pImageInfo = &vkDescriptorImageInfo;
	vkWriteDescriptorSet_Array[1].pTexelBufferView = NULL;
	vkWriteDescriptorSet_Array[1].dstBinding = 1;

	//update descriptor sets
	vkUpdateDescriptorSets(vkDevice, 2, vkWriteDescriptorSet_Array, 0, NULL);
	fprintf(gpFile, "createDescriptorSet: vkUpdateDescriptorSets completed writing descriptor sets successfully!!\n");

	fprintf(gpFile, "\n\n----------CREATE DESCRIPTOR SET() END----------\n\n");
	return vkResult;
}

//Render Pass Creation
VkResult createRenderPass(void)
{
	//variable declarations
	VkResult vkResult = VK_SUCCESS;
	const uint32_t numAttachments = 2;	//this was one, and now after adding depth, this is 2

	//code
	fprintf(gpFile, "\n\n----------CREATE RENDER PASS() START----------\n\n");
	//Step 1: Declare and initialize VkAttachmentDescription
	VkAttachmentDescription vkAttachmentDescription_array[numAttachments];
	memset((void *)vkAttachmentDescription_array, 0, sizeof(VkAttachmentDescription) * _ARRAYSIZE(vkAttachmentDescription_array));

	//For Color
	vkAttachmentDescription_array[0].flags = 0;
	vkAttachmentDescription_array[0].format = vkFormat_color;
	vkAttachmentDescription_array[0].samples = VK_SAMPLE_COUNT_1_BIT;
	vkAttachmentDescription_array[0].loadOp = VK_ATTACHMENT_LOAD_OP_CLEAR;
	vkAttachmentDescription_array[0].storeOp = VK_ATTACHMENT_STORE_OP_STORE;
	vkAttachmentDescription_array[0].stencilLoadOp = VK_ATTACHMENT_LOAD_OP_DONT_CARE;
	vkAttachmentDescription_array[0].stencilStoreOp = VK_ATTACHMENT_STORE_OP_DONT_CARE;
	vkAttachmentDescription_array[0].initialLayout = VK_IMAGE_LAYOUT_UNDEFINED;
	vkAttachmentDescription_array[0].finalLayout = VK_IMAGE_LAYOUT_PRESENT_SRC_KHR;

	//For Depth
	vkAttachmentDescription_array[1].flags = 0;
	vkAttachmentDescription_array[1].format = vkFormat_depth;
	vkAttachmentDescription_array[1].samples = VK_SAMPLE_COUNT_1_BIT;
	vkAttachmentDescription_array[1].loadOp = VK_ATTACHMENT_LOAD_OP_CLEAR;
	vkAttachmentDescription_array[1].storeOp = VK_ATTACHMENT_STORE_OP_STORE;
	vkAttachmentDescription_array[1].stencilLoadOp = VK_ATTACHMENT_LOAD_OP_DONT_CARE;
	vkAttachmentDescription_array[1].stencilStoreOp = VK_ATTACHMENT_STORE_OP_DONT_CARE;
	vkAttachmentDescription_array[1].initialLayout = VK_IMAGE_LAYOUT_UNDEFINED;
	vkAttachmentDescription_array[1].finalLayout = VK_IMAGE_LAYOUT_DEPTH_STENCIL_ATTACHMENT_OPTIMAL;

	//Step 2: Declare and Initialize VkAttachmentReferences
	//For Color
	VkAttachmentReference vkAttachmentReference_color;
	memset((void *)&vkAttachmentReference_color, 0, sizeof(VkAttachmentReference));

	vkAttachmentReference_color.attachment = 0;
	vkAttachmentReference_color.layout = VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL;

	//For Depth
	VkAttachmentReference vkAttachmentReference_depth;
	memset((void *)&vkAttachmentReference_depth, 0, sizeof(VkAttachmentReference));

	vkAttachmentReference_depth.attachment = 1;		//Attachment is at 1st index
	vkAttachmentReference_depth.layout = VK_IMAGE_LAYOUT_DEPTH_STENCIL_ATTACHMENT_OPTIMAL;

	//Step 3: Declare and Initialize VkSubpassDescription
	VkSubpassDescription vkSubpassDescription;
	memset((void *)&vkSubpassDescription, 0, sizeof(VkSubpassDescription));

	vkSubpassDescription.flags = 0;
	vkSubpassDescription.pipelineBindPoint = VK_PIPELINE_BIND_POINT_GRAPHICS;
	vkSubpassDescription.inputAttachmentCount = 0;
	vkSubpassDescription.pInputAttachments = NULL;
	vkSubpassDescription.colorAttachmentCount = 1; //equal to count of attachment references
	vkSubpassDescription.pColorAttachments = &vkAttachmentReference_color;
	vkSubpassDescription.pResolveAttachments = NULL;
	vkSubpassDescription.pDepthStencilAttachment = &vkAttachmentReference_depth;
	vkSubpassDescription.preserveAttachmentCount = 0;
	vkSubpassDescription.pPreserveAttachments = NULL;

	//Step 4: declare and initialize renderpass create info structure
	VkRenderPassCreateInfo vkRenderPassCreateInfo;
	memset((void *)&vkRenderPassCreateInfo, 0, sizeof(VkRenderPassCreateInfo));

	vkRenderPassCreateInfo.sType = VK_STRUCTURE_TYPE_RENDER_PASS_CREATE_INFO;
	vkRenderPassCreateInfo.flags = 0;
	vkRenderPassCreateInfo.pNext = NULL;
	vkRenderPassCreateInfo.attachmentCount = _ARRAYSIZE(vkAttachmentDescription_array);
	vkRenderPassCreateInfo.pAttachments = vkAttachmentDescription_array;
	vkRenderPassCreateInfo.subpassCount = 1;
	vkRenderPassCreateInfo.pSubpasses = &vkSubpassDescription;
	vkRenderPassCreateInfo.dependencyCount = 0;
	vkRenderPassCreateInfo.pDependencies = NULL;
	
	//Step 5: Create Renderpass
	vkResult = vkCreateRenderPass(vkDevice, &vkRenderPassCreateInfo, NULL, &vkRenderPass);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createRenderPass: vkCreateRenderPass failed!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createRenderPass: vkCreateRenderPass successful!!\n");
	}

	fprintf(gpFile, "\n\n----------CREATE RENDER PASS() END----------\n\n");
	return vkResult;
}

//Create Vulkan pipeline
VkResult createPipeline(void)
{
	//variable declarations
	VkResult vkResult = VK_SUCCESS;

	//code
	fprintf(gpFile, "\n\n----------CREATE PIPELINE() START----------\n\n");

	//--------------------------- PIPELINE STATE OBJECTS ---------------------------

	//---------------------------
	// Vertex Input State
	//---------------------------
	//describes the vertex buffer
	VkVertexInputBindingDescription vkVertexInputBindingDescription_Array[3];
	memset((void *)vkVertexInputBindingDescription_Array, 0, sizeof(VkVertexInputBindingDescription) * _ARRAYSIZE(vkVertexInputBindingDescription_Array));

	//position input binding
	vkVertexInputBindingDescription_Array[0].binding = 0;	//corresponds to location = 0 in vertex shader
	vkVertexInputBindingDescription_Array[0].stride = sizeof(float) * 3;
	vkVertexInputBindingDescription_Array[0].inputRate = VK_VERTEX_INPUT_RATE_VERTEX;

	//normal input binding
	vkVertexInputBindingDescription_Array[1].binding = 1;	//corresponds to location = 1 in vertex shader
	vkVertexInputBindingDescription_Array[1].stride = sizeof(float) * 3;
	vkVertexInputBindingDescription_Array[1].inputRate = VK_VERTEX_INPUT_RATE_VERTEX;

	//texture input binding
	vkVertexInputBindingDescription_Array[2].binding = 2;	//corresponds to location = 2 in vertex shader
	vkVertexInputBindingDescription_Array[2].stride = sizeof(float) * 2;
	vkVertexInputBindingDescription_Array[2].inputRate = VK_VERTEX_INPUT_RATE_VERTEX;

	//describes the attribute used in the vertex shader
	VkVertexInputAttributeDescription vkVertexInputAttributeDescription_Array[3];
	memset((void *)vkVertexInputAttributeDescription_Array, 0, sizeof(VkVertexInputAttributeDescription) * _ARRAYSIZE(vkVertexInputAttributeDescription_Array));

	//position input attributes
	vkVertexInputAttributeDescription_Array[0].binding = 0;
	vkVertexInputAttributeDescription_Array[0].location = 0;
	vkVertexInputAttributeDescription_Array[0].format = VK_FORMAT_R32G32B32_SFLOAT;
	vkVertexInputAttributeDescription_Array[0].offset = 0;

	//normal input attributes
	vkVertexInputAttributeDescription_Array[1].binding = 1;
	vkVertexInputAttributeDescription_Array[1].location = 1;
	vkVertexInputAttributeDescription_Array[1].format = VK_FORMAT_R32G32B32_SFLOAT;
	vkVertexInputAttributeDescription_Array[1].offset = 0;

	//texture input attributes
	vkVertexInputAttributeDescription_Array[2].binding = 2;
	vkVertexInputAttributeDescription_Array[2].location = 2;
	vkVertexInputAttributeDescription_Array[2].format = VK_FORMAT_R32G32_SFLOAT;	//for texcoords
	vkVertexInputAttributeDescription_Array[2].offset = 0;

	//vertex input pipeline state object
	VkPipelineVertexInputStateCreateInfo vkPipelineVertexInputStateCreateInfo;
	memset((void *)&vkPipelineVertexInputStateCreateInfo, 0, sizeof(VkPipelineVertexInputStateCreateInfo));

	vkPipelineVertexInputStateCreateInfo.sType = VK_STRUCTURE_TYPE_PIPELINE_VERTEX_INPUT_STATE_CREATE_INFO;
	vkPipelineVertexInputStateCreateInfo.pNext = NULL;
	vkPipelineVertexInputStateCreateInfo.flags = 0;
	vkPipelineVertexInputStateCreateInfo.vertexBindingDescriptionCount = _ARRAYSIZE(vkVertexInputBindingDescription_Array);
	vkPipelineVertexInputStateCreateInfo.pVertexBindingDescriptions = vkVertexInputBindingDescription_Array;
	vkPipelineVertexInputStateCreateInfo.vertexAttributeDescriptionCount = _ARRAYSIZE(vkVertexInputAttributeDescription_Array);
	vkPipelineVertexInputStateCreateInfo.pVertexAttributeDescriptions = vkVertexInputAttributeDescription_Array;

	//---------------------------
	// Input Assembly State
	//---------------------------
	VkPipelineInputAssemblyStateCreateInfo vkPipelineInputAssemblyStateCreateInfo;
	memset((void *)&vkPipelineInputAssemblyStateCreateInfo, 0, sizeof(VkPipelineInputAssemblyStateCreateInfo));

	vkPipelineInputAssemblyStateCreateInfo.sType = VK_STRUCTURE_TYPE_PIPELINE_INPUT_ASSEMBLY_STATE_CREATE_INFO;
	vkPipelineInputAssemblyStateCreateInfo.pNext = NULL;
	vkPipelineInputAssemblyStateCreateInfo.flags = 0;	//********************************************************************************************************************************************************************************************
	vkPipelineInputAssemblyStateCreateInfo.topology = VK_PRIMITIVE_TOPOLOGY_TRIANGLE_LIST;
	vkPipelineInputAssemblyStateCreateInfo.primitiveRestartEnable = VK_FALSE;

	//---------------------------
	// Rasterizer State
	//---------------------------
	VkPipelineRasterizationStateCreateInfo vkPipelineRasterizationStateCreateInfo;
	memset((void *)&vkPipelineRasterizationStateCreateInfo, 0, sizeof(VkPipelineRasterizationStateCreateInfo));

	vkPipelineRasterizationStateCreateInfo.sType = VK_STRUCTURE_TYPE_PIPELINE_RASTERIZATION_STATE_CREATE_INFO;
	vkPipelineRasterizationStateCreateInfo.pNext = NULL;
	vkPipelineRasterizationStateCreateInfo.flags = 0;
	vkPipelineRasterizationStateCreateInfo.polygonMode = VK_POLYGON_MODE_FILL;
	vkPipelineRasterizationStateCreateInfo.cullMode = VK_CULL_MODE_NONE;		//if it is a line / point, mention both front and back cull mode to avoid rasterizer to compute culling for objects that don't require it
	vkPipelineRasterizationStateCreateInfo.frontFace = VK_FRONT_FACE_COUNTER_CLOCKWISE;		//winding order of points
	vkPipelineRasterizationStateCreateInfo.lineWidth = 1.0f;						//Line width is dependent on the implementation of vulkan in the respective os and mostly, the default value is atleast 1

	//---------------------------
	// Color Blend State
	//---------------------------
	VkPipelineColorBlendAttachmentState vkPipelineColorBlendAttachmentState_Array[1];
	memset((void *)vkPipelineColorBlendAttachmentState_Array, 0, sizeof(VkPipelineColorBlendAttachmentState) * _ARRAYSIZE(vkPipelineColorBlendAttachmentState_Array));

	vkPipelineColorBlendAttachmentState_Array[0].colorWriteMask = 0xf;
		//defines which colors should be masked. 0xf means show all colors. If this variable is not defined, it is memeset to 0 and no color is visible
	vkPipelineColorBlendAttachmentState_Array[0].blendEnable = VK_FALSE;

	VkPipelineColorBlendStateCreateInfo vkPipelineColorBlendStateCreateInfo;
	memset((void *)&vkPipelineColorBlendStateCreateInfo, 0, sizeof(VkPipelineColorBlendStateCreateInfo));

	vkPipelineColorBlendStateCreateInfo.sType = VK_STRUCTURE_TYPE_PIPELINE_COLOR_BLEND_STATE_CREATE_INFO;
	vkPipelineColorBlendStateCreateInfo.pNext = NULL;
	vkPipelineColorBlendStateCreateInfo.flags = 0;
	vkPipelineColorBlendStateCreateInfo.attachmentCount = _ARRAYSIZE(vkPipelineColorBlendAttachmentState_Array);
	vkPipelineColorBlendStateCreateInfo.pAttachments = vkPipelineColorBlendAttachmentState_Array;

	//---------------------------
	// Viewport Scissor State
	//---------------------------
	VkPipelineViewportStateCreateInfo vkPipelineViewportStateCreateInfo;
	memset((void *)&vkPipelineViewportStateCreateInfo, 0, sizeof(VkPipelineViewportStateCreateInfo));

	vkPipelineViewportStateCreateInfo.sType = VK_STRUCTURE_TYPE_PIPELINE_VIEWPORT_STATE_CREATE_INFO;
	vkPipelineViewportStateCreateInfo.pNext = NULL;
	vkPipelineViewportStateCreateInfo.flags = 0;
	vkPipelineViewportStateCreateInfo.viewportCount = 1;	//we can specify multiple viewports as an array
	vkPipelineViewportStateCreateInfo.scissorCount = 1;
	//viewport and scissor counts of this structure must be the same

	//memset and initialize globally declared viewport structure
	memset((void *)&vkViewport, 0, sizeof(VkViewport));
	vkViewport.x = 0;
	vkViewport.y = 0;
	vkViewport.width = (float)vkExtent2D_Swapchain.width;
	vkViewport.height = (float)vkExtent2D_Swapchain.height;
	vkViewport.minDepth = 0.0f;
	vkViewport.maxDepth = 1.0f;
	//pass pointer of this struct to viewport create info
	vkPipelineViewportStateCreateInfo.pViewports = &vkViewport;
	
	//memset and initialize scissor rect
	memset((void *)&vkRect2D_scissor, 0, sizeof(VkRect2D));
	vkRect2D_scissor.offset.x = 0;
	vkRect2D_scissor.offset.y = 0;
	vkRect2D_scissor.extent.width = vkExtent2D_Swapchain.width;
	vkRect2D_scissor.extent.height = vkExtent2D_Swapchain.height;
	//pass pointer of this struct to viewport create info
	vkPipelineViewportStateCreateInfo.pScissors = &vkRect2D_scissor;

	//---------------------------
	// Depth Stencil State
	//---------------------------
	VkPipelineDepthStencilStateCreateInfo vkPipelineDepthStencilStateCreateInfo;
	memset((void *)&vkPipelineDepthStencilStateCreateInfo, 0, sizeof(VkPipelineDepthStencilStateCreateInfo));

	vkPipelineDepthStencilStateCreateInfo.sType = VK_STRUCTURE_TYPE_PIPELINE_DEPTH_STENCIL_STATE_CREATE_INFO;
	vkPipelineDepthStencilStateCreateInfo.depthTestEnable = VK_TRUE;
	vkPipelineDepthStencilStateCreateInfo.depthWriteEnable = VK_TRUE;
	vkPipelineDepthStencilStateCreateInfo.depthCompareOp = VK_COMPARE_OP_LESS_OR_EQUAL;
	vkPipelineDepthStencilStateCreateInfo.depthBoundsTestEnable = VK_FALSE;
	vkPipelineDepthStencilStateCreateInfo.back.failOp = VK_STENCIL_OP_KEEP;
	vkPipelineDepthStencilStateCreateInfo.back.passOp = VK_STENCIL_OP_KEEP;
	vkPipelineDepthStencilStateCreateInfo.back.compareOp = VK_COMPARE_OP_ALWAYS;
	vkPipelineDepthStencilStateCreateInfo.stencilTestEnable = VK_FALSE;
	vkPipelineDepthStencilStateCreateInfo.front = vkPipelineDepthStencilStateCreateInfo.back;
	vkPipelineDepthStencilStateCreateInfo.pNext = NULL;
	vkPipelineDepthStencilStateCreateInfo.flags = 0;

	//---------------------------
	// Dynamic State
	//---------------------------
	//We currently don't use any dynamic states

	//---------------------------
	// Multi Sample State
	//---------------------------
	VkPipelineMultisampleStateCreateInfo vkPipelineMultisampleStateCreateInfo;
	memset((void *)&vkPipelineMultisampleStateCreateInfo, 0, sizeof(VkPipelineMultisampleStateCreateInfo));

	vkPipelineMultisampleStateCreateInfo.sType = VK_STRUCTURE_TYPE_PIPELINE_MULTISAMPLE_STATE_CREATE_INFO;
	vkPipelineMultisampleStateCreateInfo.pNext = NULL;
	vkPipelineMultisampleStateCreateInfo.flags = 0;
	vkPipelineMultisampleStateCreateInfo.rasterizationSamples = VK_SAMPLE_COUNT_1_BIT;

	//---------------------------
	// Shader State
	//---------------------------
	//For the shader state, we have to create an array
	VkPipelineShaderStageCreateInfo vkPipelineShaderStageCreateInfo_Array[2];
	memset((void *)vkPipelineShaderStageCreateInfo_Array, 0, sizeof(VkPipelineShaderStageCreateInfo) * _ARRAYSIZE(vkPipelineShaderStageCreateInfo_Array));

	//Vertex Shader
	vkPipelineShaderStageCreateInfo_Array[0].sType = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO;
	vkPipelineShaderStageCreateInfo_Array[0].pNext = NULL;
	vkPipelineShaderStageCreateInfo_Array[0].flags = 0;
	vkPipelineShaderStageCreateInfo_Array[0].stage = VK_SHADER_STAGE_VERTEX_BIT;
	vkPipelineShaderStageCreateInfo_Array[0].module = vkShaderModule_vertex_shader;
	vkPipelineShaderStageCreateInfo_Array[0].pName = "main";
	vkPipelineShaderStageCreateInfo_Array[0].pSpecializationInfo = NULL;	//pass info about precompiled variables

	//Fragment Shader
	vkPipelineShaderStageCreateInfo_Array[1].sType = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO;
	vkPipelineShaderStageCreateInfo_Array[1].pNext = NULL;
	vkPipelineShaderStageCreateInfo_Array[1].flags = 0;
	vkPipelineShaderStageCreateInfo_Array[1].stage = VK_SHADER_STAGE_FRAGMENT_BIT;
	vkPipelineShaderStageCreateInfo_Array[1].module = vkShaderModule_fragment_shader;
	vkPipelineShaderStageCreateInfo_Array[1].pName = "main";
	vkPipelineShaderStageCreateInfo_Array[1].pSpecializationInfo = NULL;

	//---------------------------
	// Tessellation State
	//---------------------------
	//We currently don't have tessellation shaders so, we are skipping this state
	
	//--------------------------- PIPELINE CACHE ---------------------------

	//As pipelines are created from pipeline cache, we will create pipeline cache object
	VkPipelineCacheCreateInfo vkPipelineCacheCreateInfo;
	memset((void *)&vkPipelineCacheCreateInfo, 0, sizeof(VkPipelineCacheCreateInfo));

	vkPipelineCacheCreateInfo.sType = VK_STRUCTURE_TYPE_PIPELINE_CACHE_CREATE_INFO;
	vkPipelineCacheCreateInfo.pNext = NULL;
	vkPipelineCacheCreateInfo.flags = 0;
	
	//create pipeline cache
	VkPipelineCache vkPipelineCache = VK_NULL_HANDLE;
	vkResult = vkCreatePipelineCache(vkDevice, &vkPipelineCacheCreateInfo, NULL, &vkPipelineCache);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createPipeline: vkCreatePipelineCache Failed!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createPipeline: vkCreatePipelineCache Successful!!\n");
	}

	//--------------------------- CREATE GRAPHICS PIPELINE ---------------------------

	VkGraphicsPipelineCreateInfo vkGraphicsPipelineCreateInfo;
	memset((void *)&vkGraphicsPipelineCreateInfo, 0, sizeof(VkGraphicsPipelineCreateInfo));

	vkGraphicsPipelineCreateInfo.sType = VK_STRUCTURE_TYPE_GRAPHICS_PIPELINE_CREATE_INFO;
	vkGraphicsPipelineCreateInfo.pNext = NULL;
	vkGraphicsPipelineCreateInfo.flags = 0;
	vkGraphicsPipelineCreateInfo.pVertexInputState = &vkPipelineVertexInputStateCreateInfo;
	vkGraphicsPipelineCreateInfo.pInputAssemblyState = &vkPipelineInputAssemblyStateCreateInfo;
	vkGraphicsPipelineCreateInfo.pRasterizationState = &vkPipelineRasterizationStateCreateInfo;
	vkGraphicsPipelineCreateInfo.pColorBlendState = &vkPipelineColorBlendStateCreateInfo;
	vkGraphicsPipelineCreateInfo.pViewportState = &vkPipelineViewportStateCreateInfo;
	vkGraphicsPipelineCreateInfo.pDepthStencilState = &vkPipelineDepthStencilStateCreateInfo;
	vkGraphicsPipelineCreateInfo.pDynamicState = NULL;
	vkGraphicsPipelineCreateInfo.pMultisampleState = &vkPipelineMultisampleStateCreateInfo;
	vkGraphicsPipelineCreateInfo.stageCount = _ARRAYSIZE(vkPipelineShaderStageCreateInfo_Array);
	vkGraphicsPipelineCreateInfo.pStages = vkPipelineShaderStageCreateInfo_Array;
	vkGraphicsPipelineCreateInfo.pTessellationState = NULL;
	vkGraphicsPipelineCreateInfo.layout = vkPipelineLayout;
	vkGraphicsPipelineCreateInfo.renderPass = vkRenderPass;
	vkGraphicsPipelineCreateInfo.subpass = 0;
	vkGraphicsPipelineCreateInfo.basePipelineHandle = VK_NULL_HANDLE;	//if you have an existing pipeline which you want to set as the base for this pipeline, pass the handle here
	vkGraphicsPipelineCreateInfo.basePipelineIndex = 0;		//This is when you have multiple pipelines

	//Create The Pipeline!!
	vkResult = vkCreateGraphicsPipelines(vkDevice, vkPipelineCache, 1, &vkGraphicsPipelineCreateInfo, NULL, &vkPipeline);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createPipeline: vkCreateGraphicsPipelines Failed!! (ERROR = %d)\n", vkResult);

		//destroy pipeline cache
		vkDestroyPipelineCache(vkDevice, vkPipelineCache, NULL);
		vkPipelineCache = VK_NULL_HANDLE;

		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createPipeline: vkCreateGraphicsPipelines Successful!!\n");
	}

	//destroy pipeline cache
	vkDestroyPipelineCache(vkDevice, vkPipelineCache, NULL);
	vkPipelineCache = VK_NULL_HANDLE;

	fprintf(gpFile, "\n\n----------CREATE PIPELINE() END----------\n\n");
	return vkResult;
}

//-----------------------------------------------------------------------------
// createAuxPipelines
//
// Builds the skybox + atmosphere pipelines. Both share the planet pipeline's
// VkPipelineLayout, VkRenderPass, viewport, scissor, and multisample state
// (set up by createPipeline above). They differ in:
//
//   skybox      -- no vertex inputs (fullscreen tri from gl_VertexIndex),
//                  no depth test, no depth write, no culling.
//   atmosphere  -- same vertex inputs as planet (sphere mesh), depth test
//                  on but depth write OFF (composited over the planet),
//                  cull back faces, additive blending (ONE/ONE).
//
// Both reuse vkPipelineLayout so descriptor binding from the command buffer
// stays the same -- one vkCmdBindDescriptorSets covers all three pipelines.
//-----------------------------------------------------------------------------
VkResult createAuxPipelines(void)
{
	VkResult vkResult = VK_SUCCESS;
	fprintf(gpFile, "\n----------CREATE AUX PIPELINES() START----------\n");

	// --- shared state -------------------------------------------------------

	VkPipelineInputAssemblyStateCreateInfo ia = {};
	ia.sType    = VK_STRUCTURE_TYPE_PIPELINE_INPUT_ASSEMBLY_STATE_CREATE_INFO;
	ia.topology = VK_PRIMITIVE_TOPOLOGY_TRIANGLE_LIST;

	VkPipelineViewportStateCreateInfo vp = {};
	vp.sType         = VK_STRUCTURE_TYPE_PIPELINE_VIEWPORT_STATE_CREATE_INFO;
	vp.viewportCount = 1;
	vp.pViewports    = &vkViewport;
	vp.scissorCount  = 1;
	vp.pScissors     = &vkRect2D_scissor;

	VkPipelineMultisampleStateCreateInfo ms = {};
	ms.sType                = VK_STRUCTURE_TYPE_PIPELINE_MULTISAMPLE_STATE_CREATE_INFO;
	ms.rasterizationSamples = VK_SAMPLE_COUNT_1_BIT;

	VkPipelineCacheCreateInfo cacheCI = {};
	cacheCI.sType = VK_STRUCTURE_TYPE_PIPELINE_CACHE_CREATE_INFO;
	VkPipelineCache cache = VK_NULL_HANDLE;
	vkResult = vkCreatePipelineCache(vkDevice, &cacheCI, NULL, &cache);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createAuxPipelines: vkCreatePipelineCache failed (ERROR = %d)\n", vkResult);
		return vkResult;
	}

	// --- 1) SKYBOX ----------------------------------------------------------
	//
	// Vertex inputs: NONE -- the vert shader generates a fullscreen triangle
	// from gl_VertexIndex \in {0,1,2}. We bind no VB at draw time.
	{
		VkPipelineVertexInputStateCreateInfo vi = {};
		vi.sType = VK_STRUCTURE_TYPE_PIPELINE_VERTEX_INPUT_STATE_CREATE_INFO;
		// vertexBindingDescriptionCount = 0, etc. (zero-init)

		VkPipelineRasterizationStateCreateInfo rs = {};
		rs.sType       = VK_STRUCTURE_TYPE_PIPELINE_RASTERIZATION_STATE_CREATE_INFO;
		rs.polygonMode = VK_POLYGON_MODE_FILL;
		rs.cullMode    = VK_CULL_MODE_NONE;
		rs.frontFace   = VK_FRONT_FACE_COUNTER_CLOCKWISE;
		rs.lineWidth   = 1.0f;

		VkPipelineColorBlendAttachmentState cba = {};
		cba.colorWriteMask = 0xf;
		cba.blendEnable    = VK_FALSE;
		VkPipelineColorBlendStateCreateInfo cb = {};
		cb.sType           = VK_STRUCTURE_TYPE_PIPELINE_COLOR_BLEND_STATE_CREATE_INFO;
		cb.attachmentCount = 1;
		cb.pAttachments    = &cba;

		// Skybox draws first; we don't want it to occlude the planet, and
		// we don't want it to be occluded by leftover depth (the buffer is
		// cleared to 1.0 anyway). Easiest: disable both depth test and write.
		VkPipelineDepthStencilStateCreateInfo ds = {};
		ds.sType            = VK_STRUCTURE_TYPE_PIPELINE_DEPTH_STENCIL_STATE_CREATE_INFO;
		ds.depthTestEnable  = VK_FALSE;
		ds.depthWriteEnable = VK_FALSE;
		ds.depthCompareOp   = VK_COMPARE_OP_ALWAYS;
		ds.back.failOp      = VK_STENCIL_OP_KEEP;
		ds.back.passOp      = VK_STENCIL_OP_KEEP;
		ds.back.compareOp   = VK_COMPARE_OP_ALWAYS;
		ds.front            = ds.back;

		VkPipelineShaderStageCreateInfo stages[2] = {};
		stages[0].sType  = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO;
		stages[0].stage  = VK_SHADER_STAGE_VERTEX_BIT;
		stages[0].module = vkShaderModule_skybox_vert;
		stages[0].pName  = "main";
		stages[1].sType  = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO;
		stages[1].stage  = VK_SHADER_STAGE_FRAGMENT_BIT;
		stages[1].module = vkShaderModule_skybox_frag;
		stages[1].pName  = "main";

		VkGraphicsPipelineCreateInfo gp = {};
		gp.sType               = VK_STRUCTURE_TYPE_GRAPHICS_PIPELINE_CREATE_INFO;
		gp.pVertexInputState   = &vi;
		gp.pInputAssemblyState = &ia;
		gp.pRasterizationState = &rs;
		gp.pColorBlendState    = &cb;
		gp.pViewportState      = &vp;
		gp.pDepthStencilState  = &ds;
		gp.pMultisampleState   = &ms;
		gp.stageCount          = 2;
		gp.pStages             = stages;
		gp.layout              = vkPipelineLayout;
		gp.renderPass          = vkRenderPass;
		gp.subpass             = 0;
		gp.basePipelineHandle  = VK_NULL_HANDLE;
		gp.basePipelineIndex   = 0;

		vkResult = vkCreateGraphicsPipelines(vkDevice, cache, 1, &gp, NULL, &vkPipeline_skybox);
		if (vkResult != VK_SUCCESS)
		{
			fprintf(gpFile, "createAuxPipelines: skybox vkCreateGraphicsPipelines failed (ERROR = %d)\n", vkResult);
			vkDestroyPipelineCache(vkDevice, cache, NULL);
			return vkResult;
		}
		fprintf(gpFile, "createAuxPipelines: skybox pipeline created!\n");
	}

	// --- 2) ATMOSPHERE ------------------------------------------------------
	//
	// Vertex inputs: same as the planet pipeline (sphere VBs at bindings 0/1/2)
	// since we reuse the existing sphere mesh, just scaled in the vert shader.
	{
		VkVertexInputBindingDescription bindings[3] = {};
		bindings[0].binding = 0; bindings[0].stride = sizeof(float) * 3; bindings[0].inputRate = VK_VERTEX_INPUT_RATE_VERTEX;
		bindings[1].binding = 1; bindings[1].stride = sizeof(float) * 3; bindings[1].inputRate = VK_VERTEX_INPUT_RATE_VERTEX;
		bindings[2].binding = 2; bindings[2].stride = sizeof(float) * 2; bindings[2].inputRate = VK_VERTEX_INPUT_RATE_VERTEX;

		VkVertexInputAttributeDescription attrs[3] = {};
		attrs[0].binding = 0; attrs[0].location = 0; attrs[0].format = VK_FORMAT_R32G32B32_SFLOAT;
		attrs[1].binding = 1; attrs[1].location = 1; attrs[1].format = VK_FORMAT_R32G32B32_SFLOAT;
		attrs[2].binding = 2; attrs[2].location = 2; attrs[2].format = VK_FORMAT_R32G32_SFLOAT;

		VkPipelineVertexInputStateCreateInfo vi = {};
		vi.sType                           = VK_STRUCTURE_TYPE_PIPELINE_VERTEX_INPUT_STATE_CREATE_INFO;
		vi.vertexBindingDescriptionCount   = 3;
		vi.pVertexBindingDescriptions      = bindings;
		vi.vertexAttributeDescriptionCount = 3;
		vi.pVertexAttributeDescriptions    = attrs;

		VkPipelineRasterizationStateCreateInfo rs = {};
		rs.sType       = VK_STRUCTURE_TYPE_PIPELINE_RASTERIZATION_STATE_CREATE_INFO;
		rs.polygonMode = VK_POLYGON_MODE_FILL;
		// Cull back-faces -- we want the camera-facing front of the shell
		// to be visible from outside the planet. (Don't render the far side
		// shell from inside the planet sphere; it'd add a constant tint over
		// the whole disc.)
		rs.cullMode    = VK_CULL_MODE_BACK_BIT;
		rs.frontFace   = VK_FRONT_FACE_COUNTER_CLOCKWISE;
		rs.lineWidth   = 1.0f;

		// Premultiplied alpha: out = src.rgb + dst.rgb*(1 - src.a). This lets
		// the one shell carry BOTH occluding clouds (alpha hides the surface)
		// AND the additive scattering glow (added into rgb without touching
		// alpha, so it still brightens the limb where alpha ~ 0). The fragment
		// shader outputs premultiplied colour.
		VkPipelineColorBlendAttachmentState cba = {};
		cba.colorWriteMask         = 0xf;
		cba.blendEnable            = VK_TRUE;
		cba.srcColorBlendFactor    = VK_BLEND_FACTOR_ONE;
		cba.dstColorBlendFactor    = VK_BLEND_FACTOR_ONE_MINUS_SRC_ALPHA;
		cba.colorBlendOp           = VK_BLEND_OP_ADD;
		cba.srcAlphaBlendFactor    = VK_BLEND_FACTOR_ONE;
		cba.dstAlphaBlendFactor    = VK_BLEND_FACTOR_ONE_MINUS_SRC_ALPHA;
		cba.alphaBlendOp           = VK_BLEND_OP_ADD;
		VkPipelineColorBlendStateCreateInfo cb = {};
		cb.sType           = VK_STRUCTURE_TYPE_PIPELINE_COLOR_BLEND_STATE_CREATE_INFO;
		cb.attachmentCount = 1;
		cb.pAttachments    = &cba;

		// Depth: test enabled (so atmosphere clips behind closer geometry),
		// but write disabled (we don't want to occlude post-atmosphere passes).
		VkPipelineDepthStencilStateCreateInfo ds = {};
		ds.sType            = VK_STRUCTURE_TYPE_PIPELINE_DEPTH_STENCIL_STATE_CREATE_INFO;
		ds.depthTestEnable  = VK_TRUE;
		ds.depthWriteEnable = VK_FALSE;
		ds.depthCompareOp   = VK_COMPARE_OP_LESS_OR_EQUAL;
		ds.back.failOp      = VK_STENCIL_OP_KEEP;
		ds.back.passOp      = VK_STENCIL_OP_KEEP;
		ds.back.compareOp   = VK_COMPARE_OP_ALWAYS;
		ds.front            = ds.back;

		VkPipelineShaderStageCreateInfo stages[2] = {};
		stages[0].sType  = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO;
		stages[0].stage  = VK_SHADER_STAGE_VERTEX_BIT;
		stages[0].module = vkShaderModule_atmosphere_vert;
		stages[0].pName  = "main";
		stages[1].sType  = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO;
		stages[1].stage  = VK_SHADER_STAGE_FRAGMENT_BIT;
		stages[1].module = vkShaderModule_atmosphere_frag;
		stages[1].pName  = "main";

		VkGraphicsPipelineCreateInfo gp = {};
		gp.sType               = VK_STRUCTURE_TYPE_GRAPHICS_PIPELINE_CREATE_INFO;
		gp.pVertexInputState   = &vi;
		gp.pInputAssemblyState = &ia;
		gp.pRasterizationState = &rs;
		gp.pColorBlendState    = &cb;
		gp.pViewportState      = &vp;
		gp.pDepthStencilState  = &ds;
		gp.pMultisampleState   = &ms;
		gp.stageCount          = 2;
		gp.pStages             = stages;
		gp.layout              = vkPipelineLayout;
		gp.renderPass          = vkRenderPass;
		gp.subpass             = 0;
		gp.basePipelineHandle  = VK_NULL_HANDLE;
		gp.basePipelineIndex   = 0;

		vkResult = vkCreateGraphicsPipelines(vkDevice, cache, 1, &gp, NULL, &vkPipeline_atmosphere);
		if (vkResult != VK_SUCCESS)
		{
			fprintf(gpFile, "createAuxPipelines: atmosphere vkCreateGraphicsPipelines failed (ERROR = %d)\n", vkResult);
			vkDestroyPipelineCache(vkDevice, cache, NULL);
			return vkResult;
		}
		fprintf(gpFile, "createAuxPipelines: atmosphere pipeline created!\n");
	}

	// --- 3) HOST STAR -------------------------------------------------------
	//
	// Same sphere VBs as the planet; placed + scaled by starModelMatrix in
	// the vert shader. Emissive flat colour, opaque, depth test + write on so
	// it occludes / is occluded by the planet like normal solid geometry.
	{
		VkVertexInputBindingDescription bindings[3] = {};
		bindings[0].binding = 0; bindings[0].stride = sizeof(float) * 3; bindings[0].inputRate = VK_VERTEX_INPUT_RATE_VERTEX;
		bindings[1].binding = 1; bindings[1].stride = sizeof(float) * 3; bindings[1].inputRate = VK_VERTEX_INPUT_RATE_VERTEX;
		bindings[2].binding = 2; bindings[2].stride = sizeof(float) * 2; bindings[2].inputRate = VK_VERTEX_INPUT_RATE_VERTEX;

		VkVertexInputAttributeDescription attrs[3] = {};
		attrs[0].binding = 0; attrs[0].location = 0; attrs[0].format = VK_FORMAT_R32G32B32_SFLOAT;
		attrs[1].binding = 1; attrs[1].location = 1; attrs[1].format = VK_FORMAT_R32G32B32_SFLOAT;
		attrs[2].binding = 2; attrs[2].location = 2; attrs[2].format = VK_FORMAT_R32G32_SFLOAT;

		VkPipelineVertexInputStateCreateInfo vi = {};
		vi.sType                           = VK_STRUCTURE_TYPE_PIPELINE_VERTEX_INPUT_STATE_CREATE_INFO;
		vi.vertexBindingDescriptionCount   = 3;
		vi.pVertexBindingDescriptions      = bindings;
		vi.vertexAttributeDescriptionCount = 3;
		vi.pVertexAttributeDescriptions    = attrs;

		VkPipelineRasterizationStateCreateInfo rs = {};
		rs.sType       = VK_STRUCTURE_TYPE_PIPELINE_RASTERIZATION_STATE_CREATE_INFO;
		rs.polygonMode = VK_POLYGON_MODE_FILL;
		rs.cullMode    = VK_CULL_MODE_BACK_BIT;
		rs.frontFace   = VK_FRONT_FACE_COUNTER_CLOCKWISE;
		rs.lineWidth   = 1.0f;

		VkPipelineColorBlendAttachmentState cba = {};
		cba.colorWriteMask = 0xf;
		cba.blendEnable    = VK_FALSE;
		VkPipelineColorBlendStateCreateInfo cb = {};
		cb.sType           = VK_STRUCTURE_TYPE_PIPELINE_COLOR_BLEND_STATE_CREATE_INFO;
		cb.attachmentCount = 1;
		cb.pAttachments    = &cba;

		VkPipelineDepthStencilStateCreateInfo ds = {};
		ds.sType            = VK_STRUCTURE_TYPE_PIPELINE_DEPTH_STENCIL_STATE_CREATE_INFO;
		ds.depthTestEnable  = VK_TRUE;
		ds.depthWriteEnable = VK_TRUE;
		ds.depthCompareOp   = VK_COMPARE_OP_LESS_OR_EQUAL;
		ds.back.failOp      = VK_STENCIL_OP_KEEP;
		ds.back.passOp      = VK_STENCIL_OP_KEEP;
		ds.back.compareOp   = VK_COMPARE_OP_ALWAYS;
		ds.front            = ds.back;

		VkPipelineShaderStageCreateInfo stages[2] = {};
		stages[0].sType  = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO;
		stages[0].stage  = VK_SHADER_STAGE_VERTEX_BIT;
		stages[0].module = vkShaderModule_star_vert;
		stages[0].pName  = "main";
		stages[1].sType  = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO;
		stages[1].stage  = VK_SHADER_STAGE_FRAGMENT_BIT;
		stages[1].module = vkShaderModule_star_frag;
		stages[1].pName  = "main";

		VkGraphicsPipelineCreateInfo gp = {};
		gp.sType               = VK_STRUCTURE_TYPE_GRAPHICS_PIPELINE_CREATE_INFO;
		gp.pVertexInputState   = &vi;
		gp.pInputAssemblyState = &ia;
		gp.pRasterizationState = &rs;
		gp.pColorBlendState    = &cb;
		gp.pViewportState      = &vp;
		gp.pDepthStencilState  = &ds;
		gp.pMultisampleState   = &ms;
		gp.stageCount          = 2;
		gp.pStages             = stages;
		gp.layout              = vkPipelineLayout;
		gp.renderPass          = vkRenderPass;
		gp.subpass             = 0;
		gp.basePipelineHandle  = VK_NULL_HANDLE;
		gp.basePipelineIndex   = 0;

		vkResult = vkCreateGraphicsPipelines(vkDevice, cache, 1, &gp, NULL, &vkPipeline_star);
		if (vkResult != VK_SUCCESS)
		{
			fprintf(gpFile, "createAuxPipelines: star vkCreateGraphicsPipelines failed (ERROR = %d)\n", vkResult);
			vkDestroyPipelineCache(vkDevice, cache, NULL);
			return vkResult;
		}
		fprintf(gpFile, "createAuxPipelines: star pipeline created!\n");
	}

	// --- 4) STAR GLOW (fake bloom) ------------------------------------------
	//
	// Enlarged sphere (scaled up in starGlow.vert) drawn additively over the
	// star. Same sphere VBs; differs from the opaque star pipeline only in
	// the fixed-function state that can't be shared: ADDITIVE blend + depth
	// write OFF. Depth test stays on so the planet still occludes the glow.
	{
		VkVertexInputBindingDescription bindings[3] = {};
		bindings[0].binding = 0; bindings[0].stride = sizeof(float) * 3; bindings[0].inputRate = VK_VERTEX_INPUT_RATE_VERTEX;
		bindings[1].binding = 1; bindings[1].stride = sizeof(float) * 3; bindings[1].inputRate = VK_VERTEX_INPUT_RATE_VERTEX;
		bindings[2].binding = 2; bindings[2].stride = sizeof(float) * 2; bindings[2].inputRate = VK_VERTEX_INPUT_RATE_VERTEX;

		VkVertexInputAttributeDescription attrs[3] = {};
		attrs[0].binding = 0; attrs[0].location = 0; attrs[0].format = VK_FORMAT_R32G32B32_SFLOAT;
		attrs[1].binding = 1; attrs[1].location = 1; attrs[1].format = VK_FORMAT_R32G32B32_SFLOAT;
		attrs[2].binding = 2; attrs[2].location = 2; attrs[2].format = VK_FORMAT_R32G32_SFLOAT;

		VkPipelineVertexInputStateCreateInfo vi = {};
		vi.sType                           = VK_STRUCTURE_TYPE_PIPELINE_VERTEX_INPUT_STATE_CREATE_INFO;
		vi.vertexBindingDescriptionCount   = 3;
		vi.pVertexBindingDescriptions      = bindings;
		vi.vertexAttributeDescriptionCount = 3;
		vi.pVertexAttributeDescriptions    = attrs;

		VkPipelineRasterizationStateCreateInfo rs = {};
		rs.sType       = VK_STRUCTURE_TYPE_PIPELINE_RASTERIZATION_STATE_CREATE_INFO;
		rs.polygonMode = VK_POLYGON_MODE_FILL;
		rs.cullMode    = VK_CULL_MODE_BACK_BIT;   // near hemisphere of the glow sphere
		rs.frontFace   = VK_FRONT_FACE_COUNTER_CLOCKWISE;
		rs.lineWidth   = 1.0f;

		VkPipelineColorBlendAttachmentState cba = {};
		cba.colorWriteMask      = 0xf;
		cba.blendEnable         = VK_TRUE;
		cba.srcColorBlendFactor = VK_BLEND_FACTOR_ONE;
		cba.dstColorBlendFactor = VK_BLEND_FACTOR_ONE;
		cba.colorBlendOp        = VK_BLEND_OP_ADD;
		cba.srcAlphaBlendFactor = VK_BLEND_FACTOR_ONE;
		cba.dstAlphaBlendFactor = VK_BLEND_FACTOR_ZERO;
		cba.alphaBlendOp        = VK_BLEND_OP_ADD;
		VkPipelineColorBlendStateCreateInfo cb = {};
		cb.sType           = VK_STRUCTURE_TYPE_PIPELINE_COLOR_BLEND_STATE_CREATE_INFO;
		cb.attachmentCount = 1;
		cb.pAttachments    = &cba;

		VkPipelineDepthStencilStateCreateInfo ds = {};
		ds.sType            = VK_STRUCTURE_TYPE_PIPELINE_DEPTH_STENCIL_STATE_CREATE_INFO;
		ds.depthTestEnable  = VK_TRUE;
		ds.depthWriteEnable = VK_FALSE;
		ds.depthCompareOp   = VK_COMPARE_OP_LESS_OR_EQUAL;
		ds.back.failOp      = VK_STENCIL_OP_KEEP;
		ds.back.passOp      = VK_STENCIL_OP_KEEP;
		ds.back.compareOp   = VK_COMPARE_OP_ALWAYS;
		ds.front            = ds.back;

		VkPipelineShaderStageCreateInfo stages[2] = {};
		stages[0].sType  = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO;
		stages[0].stage  = VK_SHADER_STAGE_VERTEX_BIT;
		stages[0].module = vkShaderModule_starGlow_vert;
		stages[0].pName  = "main";
		stages[1].sType  = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO;
		stages[1].stage  = VK_SHADER_STAGE_FRAGMENT_BIT;
		stages[1].module = vkShaderModule_starGlow_frag;
		stages[1].pName  = "main";

		VkGraphicsPipelineCreateInfo gp = {};
		gp.sType               = VK_STRUCTURE_TYPE_GRAPHICS_PIPELINE_CREATE_INFO;
		gp.pVertexInputState   = &vi;
		gp.pInputAssemblyState = &ia;
		gp.pRasterizationState = &rs;
		gp.pColorBlendState    = &cb;
		gp.pViewportState      = &vp;
		gp.pDepthStencilState  = &ds;
		gp.pMultisampleState   = &ms;
		gp.stageCount          = 2;
		gp.pStages             = stages;
		gp.layout              = vkPipelineLayout;
		gp.renderPass          = vkRenderPass;
		gp.subpass             = 0;
		gp.basePipelineHandle  = VK_NULL_HANDLE;
		gp.basePipelineIndex   = 0;

		vkResult = vkCreateGraphicsPipelines(vkDevice, cache, 1, &gp, NULL, &vkPipeline_starGlow);
		if (vkResult != VK_SUCCESS)
		{
			fprintf(gpFile, "createAuxPipelines: starGlow vkCreateGraphicsPipelines failed (ERROR = %d)\n", vkResult);
			vkDestroyPipelineCache(vkDevice, cache, NULL);
			return vkResult;
		}
		fprintf(gpFile, "createAuxPipelines: starGlow pipeline created!\n");
	}

	// --- 5) TEXT (HUD overlay) ----------------------------------------------
	//
	// Interleaved vec2 pos + vec2 uv at binding 0 (NOT the sphere layout).
	// Alpha-blended, no depth test/write, no culling -- a flat 2D overlay
	// drawn last. Reuses the shared pipeline layout (binding 1 = atlas).
	{
		VkVertexInputBindingDescription binding = {};
		binding.binding   = 0;
		binding.stride    = sizeof(float) * 4;   // pos.xy + uv.xy
		binding.inputRate = VK_VERTEX_INPUT_RATE_VERTEX;

		VkVertexInputAttributeDescription attrs[2] = {};
		attrs[0].binding = 0; attrs[0].location = 0; attrs[0].format = VK_FORMAT_R32G32_SFLOAT; attrs[0].offset = 0;
		attrs[1].binding = 0; attrs[1].location = 1; attrs[1].format = VK_FORMAT_R32G32_SFLOAT; attrs[1].offset = sizeof(float) * 2;

		VkPipelineVertexInputStateCreateInfo vi = {};
		vi.sType                           = VK_STRUCTURE_TYPE_PIPELINE_VERTEX_INPUT_STATE_CREATE_INFO;
		vi.vertexBindingDescriptionCount   = 1;
		vi.pVertexBindingDescriptions      = &binding;
		vi.vertexAttributeDescriptionCount = 2;
		vi.pVertexAttributeDescriptions    = attrs;

		VkPipelineRasterizationStateCreateInfo rs = {};
		rs.sType       = VK_STRUCTURE_TYPE_PIPELINE_RASTERIZATION_STATE_CREATE_INFO;
		rs.polygonMode = VK_POLYGON_MODE_FILL;
		rs.cullMode    = VK_CULL_MODE_NONE;
		rs.frontFace   = VK_FRONT_FACE_COUNTER_CLOCKWISE;
		rs.lineWidth   = 1.0f;

		// Standard alpha blend: src.a over dst.
		VkPipelineColorBlendAttachmentState cba = {};
		cba.colorWriteMask      = 0xf;
		cba.blendEnable         = VK_TRUE;
		cba.srcColorBlendFactor = VK_BLEND_FACTOR_SRC_ALPHA;
		cba.dstColorBlendFactor = VK_BLEND_FACTOR_ONE_MINUS_SRC_ALPHA;
		cba.colorBlendOp        = VK_BLEND_OP_ADD;
		cba.srcAlphaBlendFactor = VK_BLEND_FACTOR_ONE;
		cba.dstAlphaBlendFactor = VK_BLEND_FACTOR_ZERO;
		cba.alphaBlendOp        = VK_BLEND_OP_ADD;
		VkPipelineColorBlendStateCreateInfo cb = {};
		cb.sType           = VK_STRUCTURE_TYPE_PIPELINE_COLOR_BLEND_STATE_CREATE_INFO;
		cb.attachmentCount = 1;
		cb.pAttachments    = &cba;

		VkPipelineDepthStencilStateCreateInfo ds = {};
		ds.sType            = VK_STRUCTURE_TYPE_PIPELINE_DEPTH_STENCIL_STATE_CREATE_INFO;
		ds.depthTestEnable  = VK_FALSE;
		ds.depthWriteEnable = VK_FALSE;
		ds.depthCompareOp   = VK_COMPARE_OP_ALWAYS;
		ds.back.failOp      = VK_STENCIL_OP_KEEP;
		ds.back.passOp      = VK_STENCIL_OP_KEEP;
		ds.back.compareOp   = VK_COMPARE_OP_ALWAYS;
		ds.front            = ds.back;

		VkPipelineShaderStageCreateInfo stages[2] = {};
		stages[0].sType  = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO;
		stages[0].stage  = VK_SHADER_STAGE_VERTEX_BIT;
		stages[0].module = vkShaderModule_text_vert;
		stages[0].pName  = "main";
		stages[1].sType  = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO;
		stages[1].stage  = VK_SHADER_STAGE_FRAGMENT_BIT;
		stages[1].module = vkShaderModule_text_frag;
		stages[1].pName  = "main";

		VkGraphicsPipelineCreateInfo gp = {};
		gp.sType               = VK_STRUCTURE_TYPE_GRAPHICS_PIPELINE_CREATE_INFO;
		gp.pVertexInputState   = &vi;
		gp.pInputAssemblyState = &ia;
		gp.pRasterizationState = &rs;
		gp.pColorBlendState    = &cb;
		gp.pViewportState      = &vp;
		gp.pDepthStencilState  = &ds;
		gp.pMultisampleState   = &ms;
		gp.stageCount          = 2;
		gp.pStages             = stages;
		gp.layout              = vkPipelineLayout;
		gp.renderPass          = vkRenderPass;
		gp.subpass             = 0;
		gp.basePipelineHandle  = VK_NULL_HANDLE;
		gp.basePipelineIndex   = 0;

		vkResult = vkCreateGraphicsPipelines(vkDevice, cache, 1, &gp, NULL, &vkPipeline_text);
		if (vkResult != VK_SUCCESS)
		{
			fprintf(gpFile, "createAuxPipelines: text vkCreateGraphicsPipelines failed (ERROR = %d)\n", vkResult);
			vkDestroyPipelineCache(vkDevice, cache, NULL);
			return vkResult;
		}
		fprintf(gpFile, "createAuxPipelines: text pipeline created!\n");
	}

	vkDestroyPipelineCache(vkDevice, cache, NULL);
	fprintf(gpFile, "----------CREATE AUX PIPELINES() END----------\n");
	return VK_SUCCESS;
}

//create frame buffers
VkResult createFramebuffers(void)
{
	//variable declarations
	VkResult vkResult = VK_SUCCESS;

	//code
	fprintf(gpFile, "\n\n----------CREATE FRAME BUFFERS() START----------\n\n");

	//allocate framebuffer array
	vkFramebuffer_array = (VkFramebuffer *)malloc(sizeof(VkFramebuffer) * swapchainImageCount);
	if (vkFramebuffer_array == NULL)
	{
		fprintf(gpFile, "createFramebuffers: Memory Allocation to vkFramebuffer_array Failed!!, exiting now!\n");
		vkResult = VK_ERROR_INITIALIZATION_FAILED;
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "createFramebuffers: Memory Allocation to vkFramebuffer_array Successful!!\n");
	}

	//loop to create fb for each swapchain image
	for (uint32_t i = 0; i < swapchainImageCount; i++)
	{
		//Declare array of VkImageView
		VkImageView vkImageView_attachments_array[2];	//so far it was one, now it is 2 after adding depth
		memset((void *)vkImageView_attachments_array, 0, sizeof(VkImageView) * _ARRAYSIZE(vkImageView_attachments_array));

		//Declare VkFrameBuffer
		VkFramebufferCreateInfo vkFramebufferCreateInfo;
		memset((void *)&vkFramebufferCreateInfo, 0, sizeof(VkFramebufferCreateInfo));

		vkFramebufferCreateInfo.sType = VK_STRUCTURE_TYPE_FRAMEBUFFER_CREATE_INFO;
		vkFramebufferCreateInfo.pNext = NULL;
		vkFramebufferCreateInfo.flags = 0;
		vkFramebufferCreateInfo.renderPass = vkRenderPass;
		vkFramebufferCreateInfo.attachmentCount = _ARRAYSIZE(vkImageView_attachments_array);
		vkFramebufferCreateInfo.pAttachments = vkImageView_attachments_array;
		vkFramebufferCreateInfo.width = vkExtent2D_Swapchain.width;
		vkFramebufferCreateInfo.height = vkExtent2D_Swapchain.height;
		vkFramebufferCreateInfo.layers = 1;		//Remember to assign this as 1 *****

		vkImageView_attachments_array[0] = swapchainImageViews_array[i];
		vkImageView_attachments_array[1] = vkImageView_depth;

		vkResult = vkCreateFramebuffer(vkDevice, &vkFramebufferCreateInfo, NULL, &vkFramebuffer_array[i]);
		if (vkResult != VK_SUCCESS)
		{
			fprintf(gpFile, "createFramebuffers: vkCreateFramebuffer failed for Buffer no. %d!! (ERROR = %d)\n", i, vkResult);
			return vkResult;
		}
		else 
		{
			fprintf(gpFile, "createFramebuffers: vkCreateFramebuffer successful for Buffer no. %d!!\n", i);
		}
	}

	fprintf(gpFile, "\n\n----------CREATE FRAME BUFFERS() END----------\n\n");
	return vkResult;
}

VkResult createSemaphores(void)
{
	//variable declarations
	VkResult vkResult = VK_SUCCESS;

	//code
	fprintf(gpFile, "\n\n----------CREATE SEMAPHORES() START----------\n\n");
	VkSemaphoreCreateInfo vkSemaphoreCreateInfo;
	memset((void *)&vkSemaphoreCreateInfo, 0, sizeof(VkSemaphoreCreateInfo));

	vkSemaphoreCreateInfo.sType = VK_STRUCTURE_TYPE_SEMAPHORE_CREATE_INFO;
	vkSemaphoreCreateInfo.pNext = NULL;
	vkSemaphoreCreateInfo.flags = 0;

	vkResult = vkCreateSemaphore(vkDevice, &vkSemaphoreCreateInfo, NULL, &vkSemaphore_Backbuffer);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createSemaphores: vkCreateSemaphore Failed for Backbuffer semaphore!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createSemaphores: vkCreateSemaphore successful for Backbuffer semaphore!!\n");
	}

	vkResult = vkCreateSemaphore(vkDevice, &vkSemaphoreCreateInfo, NULL, &vkSemaphore_RenderComplete);
	if (vkResult != VK_SUCCESS)
	{
		fprintf(gpFile, "createSemaphores: vkCreateSemaphore Failed for Render Completion Semaphore!! (ERROR = %d)\n", vkResult);
		return vkResult;
	}
	else 
	{
		fprintf(gpFile, "createSemaphores: vkCreateSemaphore successful for Render Completion Semaphore!!\n");
	}

	fprintf(gpFile, "\n\n----------CREATE SEMAPHORES() END----------\n\n");
	return vkResult;
}

VkResult createFences(void)
{
	//variable declarations
	VkResult vkResult = VK_SUCCESS;

	//code
	fprintf(gpFile, "\n\n----------CREATE FENCES() START----------\n\n");
	VkFenceCreateInfo vkFenceCreateInfo;
	memset((void *)&vkFenceCreateInfo, 0, sizeof(VkFenceCreateInfo));

	vkFenceCreateInfo.sType = VK_STRUCTURE_TYPE_FENCE_CREATE_INFO;
	vkFenceCreateInfo.pNext = NULL;
	vkFenceCreateInfo.flags = VK_FENCE_CREATE_SIGNALED_BIT;

	vkFence_Array = (VkFence *)malloc(sizeof(VkFence) * swapchainImageCount);
	if (vkFence_Array == NULL)
	{
		fprintf(gpFile, "createFences: Memory Allocation to vkFence_Array Failed!!, exiting now!\n");
		vkResult = VK_ERROR_INITIALIZATION_FAILED;
		return vkResult;
	}
	else
	{
		fprintf(gpFile, "createFences: Memory Allocation to vkFence_Array Successful!!\n");
	}
	
	for (uint32_t i = 0; i < swapchainImageCount; i++)
	{
		vkResult = vkCreateFence(vkDevice, &vkFenceCreateInfo, NULL, &vkFence_Array[i]);
		if (vkResult != VK_SUCCESS)
		{
			fprintf(gpFile, "createFences: vkCreateFence() Failed for Fence no: %d!! (ERROR: %d)\n", i, vkResult);
			return vkResult;
		}
		else
		{
			fprintf(gpFile, "createFences: vkCreateFence() Successful for Fence no: %d!!\n", i);
		}
	}

	fprintf(gpFile, "\n\n----------CREATE FENCES() END----------\n\n");
	return vkResult;
}

VkResult buildCommandBuffers(void)
{
	//variable declarations
	VkResult vkResult = VK_SUCCESS;

	//code
	fprintf(gpFile, "\n\n----------BUILD COMMAND BUFFERS() START----------\n\n");
	//Loop Per Swapchain Image
	for (uint32_t i = 0; i < swapchainImageCount; i++)
	{
		fprintf(gpFile, "\n\n----------BUILDING COMMAND BUFFER FOR BUFFER NO. %d----------\n", i);

		//reset command buffers
		vkResult = vkResetCommandBuffer(vkCommandBuffer_array[i], 0);
		if (vkResult != VK_SUCCESS)
		{
			fprintf(gpFile, "\n\tbuildCommandBuffers: vkResetCommandBuffer() Failed (ERROR: %d)!!", vkResult);
			return vkResult;
		}
		else
		{
			fprintf(gpFile, "\n\tbuildCommandBuffers: vkResetCommandBuffer() Successful!!");
		}

		//fill command buffer begin info
		VkCommandBufferBeginInfo vkCommandBufferBeginInfo;
		memset((void *)&vkCommandBufferBeginInfo, 0, sizeof(VkCommandBufferBeginInfo));

		vkCommandBufferBeginInfo.sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO;
		vkCommandBufferBeginInfo.pNext = NULL;
		vkCommandBufferBeginInfo.flags = 0;

		//Begin the command buffer
		vkResult = vkBeginCommandBuffer(vkCommandBuffer_array[i], &vkCommandBufferBeginInfo);
		if (vkResult != VK_SUCCESS)
		{
			fprintf(gpFile, "\n\tbuildCommandBuffers: vkBeginCommandBuffer() Failed (ERROR: %d)!!", vkResult);
			return vkResult;
		}
		else
		{
			fprintf(gpFile, "\n\tbuildCommandBuffers: vkBeginCommandBuffer() Successful!!");
		}

		//Set clear values
		VkClearValue vkClearValue_Array[2];
		memset((void *)vkClearValue_Array, 0, sizeof(VkClearValue) * _ARRAYSIZE(vkClearValue_Array));

		vkClearValue_Array[0].color = vkClearColorValue;
		vkClearValue_Array[1].depthStencil = vkClearDepthStencilValue;

		//Fill renderpass begin info structure
		VkRenderPassBeginInfo vkRenderPassBeginInfo;
		memset((void *)&vkRenderPassBeginInfo, 0, sizeof(VkRenderPassBeginInfo));

		vkRenderPassBeginInfo.sType = VK_STRUCTURE_TYPE_RENDER_PASS_BEGIN_INFO;
		vkRenderPassBeginInfo.pNext = NULL;
		vkRenderPassBeginInfo.renderPass = vkRenderPass;
		vkRenderPassBeginInfo.renderArea.offset.x = 0;
		vkRenderPassBeginInfo.renderArea.offset.y = 0;
		vkRenderPassBeginInfo.renderArea.extent.width = vkExtent2D_Swapchain.width;
		vkRenderPassBeginInfo.renderArea.extent.height = vkExtent2D_Swapchain.height;
		vkRenderPassBeginInfo.clearValueCount = _ARRAYSIZE(vkClearValue_Array);
		vkRenderPassBeginInfo.pClearValues = vkClearValue_Array;
		vkRenderPassBeginInfo.framebuffer = vkFramebuffer_array[i];

		//Begin renderpass --------------------------------------------------------------------------------
		vkCmdBeginRenderPass(vkCommandBuffer_array[i], &vkRenderPassBeginInfo, VK_SUBPASS_CONTENTS_INLINE);

		// All three pipelines share the same VkPipelineLayout, so one
		// descriptor-set binding covers them all.
		vkCmdBindDescriptorSets(vkCommandBuffer_array[i], VK_PIPELINE_BIND_POINT_GRAPHICS, vkPipelineLayout, 0, 1, &vkDescriptorSet, 0, NULL);

		// ----- (1) Skybox -- fullscreen triangle, depth disabled -------------
		// Step 7. No VB needed; the vert shader emits clip-space corners from
		// gl_VertexIndex \in {0,1,2}.
		vkCmdBindPipeline(vkCommandBuffer_array[i], VK_PIPELINE_BIND_POINT_GRAPHICS, vkPipeline_skybox);
		vkCmdDraw(vkCommandBuffer_array[i], 3, 1, 0, 0);

		// ----- (2) Planet -- the existing sphere draw ------------------------
		vkCmdBindPipeline(vkCommandBuffer_array[i], VK_PIPELINE_BIND_POINT_GRAPHICS, vkPipeline);

		//Bind vertex position buffer
		VkDeviceSize vkDeviceSize_offset_position[1];
		memset((void *)vkDeviceSize_offset_position, 0, sizeof(VkDeviceSize) * _ARRAYSIZE(vkDeviceSize_offset_position));
		vkCmdBindVertexBuffers(vkCommandBuffer_array[i], 0, 1, &vertexData_position.vkBuffer, vkDeviceSize_offset_position);

		//Bind vertex normal buffer
		VkDeviceSize vkDeviceSize_offset_normal[1];
		memset((void *)vkDeviceSize_offset_normal, 0, sizeof(VkDeviceSize) * _ARRAYSIZE(vkDeviceSize_offset_normal));
		vkCmdBindVertexBuffers(vkCommandBuffer_array[i], 1, 1, &vertexData_normal.vkBuffer, vkDeviceSize_offset_normal);

		//Bind vertex texcoord buffer
		VkDeviceSize vkDeviceSize_offset_texcoord[1];
		memset((void *)vkDeviceSize_offset_texcoord, 0, sizeof(VkDeviceSize) * _ARRAYSIZE(vkDeviceSize_offset_texcoord));
		vkCmdBindVertexBuffers(vkCommandBuffer_array[i], 2, 1, &vertexData_texcoord.vkBuffer, vkDeviceSize_offset_texcoord);

		//bind index buffer
		vkCmdBindIndexBuffer(vkCommandBuffer_array[i], vertexData_index.vkBuffer, 0, VK_INDEX_TYPE_UINT16);

		vkCmdDrawIndexed(vkCommandBuffer_array[i], numElements, 1, 0, 0, 1);

		// ----- (3) Atmosphere -- additive shell over the planet --------------
		// Step 8. Reuses the same sphere VBs/IB just bound above. The vert
		// shader scales the vertices outward; the frag shader discards when
		// atmosphereColor.w (the "present" flag) is 0.
		vkCmdBindPipeline(vkCommandBuffer_array[i], VK_PIPELINE_BIND_POINT_GRAPHICS, vkPipeline_atmosphere);
		vkCmdDrawIndexed(vkCommandBuffer_array[i], numElements, 1, 0, 0, 1);

		// ----- (4) Host star -- emissive sphere at the light position --------
		// Step 6. Reuses the same sphere VBs/IB; the vert shader repositions
		// and scales it via starModelMatrix. Opaque with depth write.
		vkCmdBindPipeline(vkCommandBuffer_array[i], VK_PIPELINE_BIND_POINT_GRAPHICS, vkPipeline_star);
		vkCmdDrawIndexed(vkCommandBuffer_array[i], numElements, 1, 0, 0, 1);

		// ----- (5) Star glow -- additive bloom halo over the star ------------
		// Enlarged sphere (scaled in starGlow.vert), additively blended so it
		// brightens the star disc and fades into a halo. Same sphere VBs/IB;
		// drawn after the star so it adds on top.
		vkCmdBindPipeline(vkCommandBuffer_array[i], VK_PIPELINE_BIND_POINT_GRAPHICS, vkPipeline_starGlow);
		vkCmdDrawIndexed(vkCommandBuffer_array[i], numElements, 1, 0, 0, 1);

		// ----- (6) Text overlay (HUD) ----------------------------------------
		// Step 10. Binds its own interleaved pos+uv VB to binding 0 (replacing
		// the sphere position binding for this draw) and samples the glyph
		// atlas via descriptor binding 1. Always draws TEXT_MAX_VERTS; glyphs
		// past the current label are degenerate. Content is refreshed each
		// frame by updateTextGeometry().
		vkCmdBindPipeline(vkCommandBuffer_array[i], VK_PIPELINE_BIND_POINT_GRAPHICS, vkPipeline_text);
		VkDeviceSize vkDeviceSize_offset_text[1] = { 0 };
		vkCmdBindVertexBuffers(vkCommandBuffer_array[i], 0, 1, &vkBuffer_text, vkDeviceSize_offset_text);
		vkCmdDraw(vkCommandBuffer_array[i], TEXT_MAX_VERTS, 1, 0, 0);

		//End Renderpass   --------------------------------------------------------------------------------
		vkCmdEndRenderPass(vkCommandBuffer_array[i]);

		//End Command Buffer recording
		vkResult = vkEndCommandBuffer(vkCommandBuffer_array[i]);
		if (vkResult != VK_SUCCESS)
		{
			fprintf(gpFile, "\n\tbuildCommandBuffers: vkEndCommandBuffer() Failed (ERROR: %d)!!", vkResult);
		}
		else
		{
			fprintf(gpFile, "\n\tbuildCommandBuffers: vkEndCommandBuffer() Successful!!");
		}
		fprintf(gpFile, "\n\n----------ENDING COMMAND BUFFER RECORDING FOR BUFFER NO. %d----------\n\n", i);
	}

	fprintf(gpFile, "\n\n----------BUILD COMMAND BUFFER() END----------\n\n");
	return vkResult;
}

VKAPI_ATTR VkBool32 VKAPI_CALL debugReportCallback (
	VkDebugReportFlagsEXT vkDebugReportFlagsEXT,
	VkDebugReportObjectTypeEXT vkDebugReportObjectTypeEXT,
	uint64_t object, size_t location, int32_t messageCode, 
	const char* pLayerPrefix, const char* pMessage, 
	void *pUserData
)
{
	//code
	fprintf(gpFile, "\n\n--------------------------------------------------------------------------------------------------------------");
	fprintf(gpFile, "----------------------------------------SDJ_VALIDATION START--------------------------------------------------");
	fprintf(gpFile, "--------------------------------------------------------------------------------------------------------------\n\n");

	fprintf(gpFile, "SDJ_VALIDATION: debugReportCallback: %s (%d) = %s\n", pLayerPrefix, messageCode, pMessage);

	fprintf(gpFile, "\n\n--------------------------------------------------------------------------------------------------------------");
	fprintf(gpFile, "-----------------------------------------SDJ_VALIDATION END---------------------------------------------------");
	fprintf(gpFile, "--------------------------------------------------------------------------------------------------------------\n\n");

	return VK_FALSE;
}
