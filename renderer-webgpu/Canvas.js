var canvas = null;
var bFullscreen = false;

//exposure of the HDR scene in stops (EV), applied as a 2^EV multiplier by the post pass before tone mapping
const EXPOSURE_EV = -0.75;

//render target related constants
const SCENE_COLOR_FORMAT = "rgba16float";           //linear HDR
const SCENE_DEPTH_FORMAT = "depth24plus-stencil8";
const SCENE_SAMPLE_COUNT = 4;                       //MSAA samples of the scene pass

//the canvas is rendered at device resolution: window.devicePixelRatio, at most this much (bounds the GPU cost)
const MAX_PIXEL_RATIO = 2.0;

//sphere mesh resolution (the planet, atmosphere, star and glow share the mesh)
const SPHERE_SLICES = 256;
const SPHERE_STACKS = 128;

//terrain of solid planets: baked into two rgba16float cube maps (with mips) whenever the planet changes
const TERRAIN_FACE_SIZE = 1024;             //texels per cube face side, a power of two
const TERRAIN_HISTOGRAM_BINS = 4096;        //as BINS in the bake shaders
//fine detail: Wang corner tiles, generated once at startup
const DETAIL_SIZE = 256;                    //texels per tile side
const DETAIL_LAYERS = 16;                   //one tile per combination of 2 corner types
const DETAIL_TILES = 14.0;                  //tiles per planet radius

//the light of the host star keeps only this much of the star's colour (eyes and cameras white balance)
const STAR_LIGHT_TINT = 0.35;

//genome parameters in upload order (ten vec4, genome0..genome9), as genome.PARAM_NAMES of the pipeline
const GENOME_PARAM_NAMES =
[
    "continent_scale", "continent_octaves", "continent_gain", "continent_lacunarity",
    "warp_strength", "warp_scale", "ridge_strength", "ridge_scale",
    "ridge_sharpness", "mountain_coverage", "height_contrast", "bump_strength",
    "crater_density", "crater_scale", "crater_depth", "crater_erosion",
    "dune_strength", "dune_scale", "flow_direction", "flow_stretch",
    "crack_amount", "crack_scale", "crack_width", "crack_emission",
    "crack_color_r", "crack_color_g", "crack_color_b", "volcanism",
    "liquid_level", "liquid_type", "liquid_roughness", "liquid_scatter",
    "liquid_deep_r", "liquid_deep_g", "liquid_deep_b", "shoreline_width",
    "ice_coverage", "ice_edge_noise", "snow_line", "detail_strength",
];
//neutral values for a planet without a genome block (older planets.json)
const GENOME_DEFAULTS =
[
    2.0, 6.0, 0.5, 2.05,
    0.5, 2.0, 0.4, 4.0,
    2.0, 0.3, 1.0, 0.5,
    0.05, 8.0, 0.3, 0.7,
    0.0, 25.0, 0.0, 2.0,
    0.0, 5.0, 0.02, 0.0,
    0.05, 0.05, 0.04, 0.0,
    0.0, 1.0, 0.2, 0.3,
    0.01, 0.04, 0.12, 0.03,
    0.0, 0.4, 1.0, 0.5,
];

//-------------------- MyUniformData: the WGSL struct and its offsets --------------------
//The single definition of the uniform struct. Both the WGSL source (concatenated into every 3D shader) and the
//offsets used by updateUniformBuffer() are built from this list, hence append new fields at the end of it.
//The first 576 bytes are the exact MyUniformData layout of Vk.cpp.
const MY_UNIFORM_FIELDS =
[
    //mvp uniforms
    ["modelMatrix", "mat4x4<f32>"],
    ["viewMatrix", "mat4x4<f32>"],
    ["projectionMatrix", "mat4x4<f32>"],
    //lighting uniforms
    ["lightAmbient", "vec4<f32>"],
    ["lightDiffuse", "vec4<f32>"],
    ["lightSpecular", "vec4<f32>"],
    ["lightPosition", "vec4<f32>"],
    //material uniforms
    ["materialAmbient", "vec4<f32>"],
    ["materialDiffuse", "vec4<f32>"],
    ["materialSpecular", "vec4<f32>"],
    ["materialShininess", "f32"],
    //key press uniform
    ["lKeyPressed", "u32"],
    //wall-clock seconds since start (star twinkle, cloud drift), then padding to the 16 byte boundary
    ["timeSeconds", "f32"],
    ["_pad_after_time", "f32"],
    //planet / star / atmosphere / gas params
    ["surfaceLandColor", "vec4<f32>"],
    ["surfaceWaterColor", "vec4<f32>"],
    ["surfaceIceColor", "vec4<f32>"],
    ["surfaceNoise", "vec4<f32>"],
    ["atmosphereColor", "vec4<f32>"],
    ["atmosphereParams", "vec4<f32>"],
    ["gasBandColorA", "vec4<f32>"],
    ["gasBandColorB", "vec4<f32>"],
    ["starColor", "vec4<f32>"],
    ["planetScalars", "vec4<f32>"],
    //host star world transform
    ["starModelMatrix", "mat4x4<f32>"],
    //cloud params
    ["cloudColor", "vec4<f32>"],
    ["cloudParams", "vec4<f32>"],
    //appended for WebGPU (WGSL has no inverse(), hence computed on CPU)
    ["normalMatrix", "mat4x4<f32>"],
    ["starNormalMatrix", "mat4x4<f32>"],
    ["inverseViewProjectionMatrix", "mat4x4<f32>"],
    //terrain genome, GENOME_PARAM_NAMES in order
    ["genome0", "vec4<f32>"],
    ["genome1", "vec4<f32>"],
    ["genome2", "vec4<f32>"],
    ["genome3", "vec4<f32>"],
    ["genome4", "vec4<f32>"],
    ["genome5", "vec4<f32>"],
    ["genome6", "vec4<f32>"],
    ["genome7", "vec4<f32>"],
    ["genome8", "vec4<f32>"],
    ["genome9", "vec4<f32>"],
    ["genomeExtra", "vec4<f32>"],       //x = atmosphere_factor, rest spare
    //noise offsets derived from the integer seed
    ["terrainSeed0", "vec4<f32>"],
    ["terrainSeed1", "vec4<f32>"],
];
const myUniformLayout = createUniformLayout("MyUniformData", MY_UNIFORM_FIELDS);
const shaderSourceCode_myUniformData = myUniformLayout.shaderSourceCode;

//-------------------- WGSL shared by the terrain bake and the planet shader --------------------
const shaderSourceCode_noise3 =
    //3D gradient noise on an integer hash (no sin(), no short repeat period)
    "fn hash4(cell: vec3<i32>) -> vec4<f32> " +
    "{" +
        "var v: vec4<u32> = vec4<u32>(bitcast<vec3<u32>>(cell), 2891336453u) * 1664525u + 1013904223u;" +
        "v.x += v.y * v.w;" +
        "v.y += v.z * v.x;" +
        "v.z += v.x * v.y;" +
        "v.w += v.y * v.z;" +
        "v = v ^ (v >> vec4<u32>(16u));" +
        "v.x += v.y * v.w;" +
        "v.y += v.z * v.x;" +
        "v.z += v.x * v.y;" +
        "v.w += v.y * v.z;" +
        "return vec4<f32>(v >> vec4<u32>(8u)) * (1.0 / 16777216.0);" +
    "}" +
    //the cheaper 3 component form (pcg3d), for the gradients, which are evaluated far more often
    "fn gradientDot(cell: vec3<i32>, d: vec3<f32>) -> f32 " +
    "{" +
        "var v: vec3<u32> = bitcast<vec3<u32>>(cell) * 1664525u + 1013904223u;" +
        "v.x += v.y * v.z;" +
        "v.y += v.z * v.x;" +
        "v.z += v.x * v.y;" +
        "v = v ^ (v >> vec3<u32>(16u));" +
        "v.x += v.y * v.z;" +
        "v.y += v.z * v.x;" +
        "v.z += v.x * v.y;" +
        "return dot(vec3<f32>(v >> vec3<u32>(8u)) * (2.0 / 16777216.0) - 1.0, d);" +
    "}" +
    "fn noise3(p: vec3<f32>) -> f32 " +
    "{" +
        "let cell: vec3<f32> = floor(p);" +
        "let i: vec3<i32> = vec3<i32>(cell);" +
        "let f: vec3<f32> = p - cell;" +
        "let u: vec3<f32> = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);" +
        "let a: f32 = mix(gradientDot(i, f), gradientDot(i + vec3<i32>(1, 0, 0), f - vec3<f32>(1.0, 0.0, 0.0)), u.x);" +
        "let b: f32 = mix(gradientDot(i + vec3<i32>(0, 1, 0), f - vec3<f32>(0.0, 1.0, 0.0)), gradientDot(i + vec3<i32>(1, 1, 0), f - vec3<f32>(1.0, 1.0, 0.0)), u.x);" +
        "let c: f32 = mix(gradientDot(i + vec3<i32>(0, 0, 1), f - vec3<f32>(0.0, 0.0, 1.0)), gradientDot(i + vec3<i32>(1, 0, 1), f - vec3<f32>(1.0, 0.0, 1.0)), u.x);" +
        "let d: f32 = mix(gradientDot(i + vec3<i32>(0, 1, 1), f - vec3<f32>(0.0, 1.0, 1.0)), gradientDot(i + vec3<i32>(1, 1, 1), f - vec3<f32>(1.0, 1.0, 1.0)), u.x);" +
        "return mix(mix(a, b, u.y), mix(c, d, u.y), u.z);" +
    "}" +
    //footprint = size of one sample in units of p: octaves finer than that fade out
    "fn fbm3d(pIn: vec3<f32>, octaves: i32, gain: f32, lacunarity: f32, footprintIn: f32) -> f32 " +
    "{" +
        "var p: vec3<f32> = pIn;" +
        "var footprint: f32 = footprintIn;" +
        "var amplitude: f32 = 0.5;" +
        "var total: f32 = 0.0;" +
        "for (var i: i32 = 0; i < octaves; i++) " +
        "{" +
            "let fade: f32 = 1.0 - smoothstep(0.3, 0.8, footprint);" +
            "if (fade <= 0.0) " +
            "{" +
                "break;" +
            "}" +
            "total += amplitude * fade * noise3(p);" +
            "p = p * lacunarity + vec3<f32>(17.3, 9.1, 13.7);" +
            "footprint *= lacunarity;" +
            "amplitude *= gain;" +
        "}" +
        "return total;" +
    "}" +
    //ice where this is positive. It is relative to the threshold found by the bake (0 while baking): latitude, ragged by noise, and higher ground first.
    //Shared by the bake (histogram) and the planet shader, so the covered fraction matches.
    "fn iceField(n: vec3<f32>, elevation: f32, footprint: f32, threshold: f32, margin: f32) -> f32 " +
    "{" +
        "let ice: vec4<f32> = uMyUniformData.genome9;" +
        //a nearly global shell has its bare patches anywhere, not in one latitude band
        "let latitudeWeight: f32 = 1.0 - smoothstep(0.65, 0.97, ice.x);" +
        "var base: f32 = abs(n.y) * latitudeWeight;" +
        "if (ice.z < 0.999) " +
        "{" +
            "base += 0.3 * smoothstep(ice.z - 0.15, ice.z + 0.25, elevation);" +
        "}" +
        "let amount: f32 = 0.3 + 0.9 * ice.y;" +
        "let p: vec3<f32> = n * 2.3 + uMyUniformData.terrainSeed1.yzx;" +
        "let coarse: f32 = base + amount * fbm3d(p, 4, 0.62, 2.0, footprint * 2.3);" +
        //the finer octaves (16 times the frequency on) cannot move a point this far from the edge across it
        "if (abs(coarse - threshold) > margin * amount) " +
        "{" +
            "return coarse - threshold;" +
        "}" +
        "let fine: f32 = fbm3d(p * 16.0 + vec3<f32>(3.7, 1.9, 8.2), 5, 0.62, 2.0, footprint * 36.8);" +
        "return coarse + amount * 0.147763 * fine - threshold;" +
    "}";

//WebGPU related variables
var clearColor;
let device = null;
let context = null;
let queue = null;
let canvasFormat = null;
let animationFrameId = null;
let buffer_position_sphere = null;
let buffer_normal_sphere = null;
let buffer_index_sphere = null;
let render_pipeline_planet = null;
let render_pipeline_skybox = null;
let render_pipeline_atmosphere = null;
let render_pipeline_star = null;
let render_pipeline_starGlow = null;
let render_pipeline_text = null;
let buffer_myUniformData = null;
let bindingGroup_myUniformData = null;
let buffer_position_text = null;
let buffer_texcoord_text = null;
let texture_fontAtlas = null;
let sampler_fontAtlas = null;
let bindingGroup_fontAtlas = null;
let perspectiveProjectionMatrix = null;
let depthTexture = null;                //multisampled, as the scene color target
let texture_sceneColorMSAA = null;      //HDR target of the scene pass
let texture_sceneColor = null;          //its single sample resolve, read by the post pass
let render_pipeline_post = null;
let bindGroupLayout_post = null;
let bindingGroup_post = null;

//terrain related variables
let texture_terrainNormal = null;
let texture_terrainMask = null;
let texture_detail = null;
let sampler_terrain = null;
let buffer_terrainHeight = null;
let buffer_terrainHistogram = null;
let buffer_terrainLevels = null;
let bindingGroup_terrain = null;
let bindingGroup_bake = null;
let bindingGroups_terrainMip = null;
let compute_pipeline_bakeHeight = null;
let compute_pipeline_histogramHeight = null;
let compute_pipeline_quantileHeight = null;
let compute_pipeline_histogramIce = null;
let compute_pipeline_quantileIce = null;
let compute_pipeline_bakeFinal = null;
let compute_pipeline_mip = null;
var g_bakedPlanet = null;                 //planet object whose terrain is in the cube maps
var gTerrainBakeMs = 0.0;               //submit to completion of the last bake

//GPU timing related variables ('T' toggles the readout)
let querySet_timing = null;             //stays null when the GPU has no timestamp queries
let buffer_timingResolve = null;
let buffer_timingRead = null;
var bShowTiming = false;
var bTimingReadPending = false;
var gTimings = null;                    //smoothed milliseconds {scene, post}

//sphere related variables
var numIndices_sphere = 0;

//lighting related variables
var bLight = true;
var bAtmosphere = true;    //'C' toggles the atmosphere shell (and its clouds)

//text HUD related variables (port of the font atlas / text vertex buffer globals of Vk.cpp)
//g_glyphs[i] = {u0, v0, u1, v1, advance} for the 95 printable ASCII chars (32..126):
//the glyph's cell rect in atlas UV space and the pen step in pixels.
var g_glyphs = [];
var g_atlasCellW = 0;               //cell (and quad) size in pixels
var g_atlasCellH = 0;
var g_atlasW = 0;
var g_atlasH = 0;
const TEXT_MAX_CHARS = 128;         //planet label
const TIMING_MAX_CHARS = 64;        //GPU timing readout
const TEXT_MAX_VERTS = (TEXT_MAX_CHARS + TIMING_MAX_CHARS) * 6;
const TEXT_SCALE = 0.85;            //glyph size multiplier
var g_pixelRatio = 1.0;             //canvas pixels per CSS pixel, set by resize()
var g_atlasPixelRatio = 1.0;        //ratio the font atlas was baked at
var g_pixelRatioQuery = null;       //MediaQueryList watching window.devicePixelRatio

//exoplanet parameter data (port of Params.cpp), loaded from data/planets.json at startup.
//g_currentPlanet is the index into g_planets that the renderer shows.
const g_planetsJsonPath = "../data/planets.json";
var g_planets = [];
var g_currentPlanet = 0;
var bUniformLogPending = false;     //log the packed uniform values once per planet change

//planet rotation (Y-axis), eased toward a target angular velocity in update()
var anglePlanet = 0.0;              //current rotation angle, radians
var gPlanetAngVel = 0.0;            //current angular velocity, rad/sec
var gLastUpdateTickMs = 0;          //0 = first frame, will be primed
var gStartTickMs = 0;               //0 = first frame, will be primed
var timeSeconds = 0.0;              //wall-clock seconds since the first update (skybox star twinkle, cloud drift)
const PLANET_ROT_RATE = 1.5;        //top speed when key held, rad/sec
const PLANET_ROT_SMOOTHING = 2.0;   //higher = quicker accel/decel

//Q / E key state, set on keydown / keyup and cleared on window blur
//(replaces GetAsyncKeyState() polling in update() of Vk.cpp)
var bKeyQPressed = false;
var bKeyEPressed = false;

//planets.json hot reload ('R'): ignore further presses while a reload is in flight
var bReloadInProgress = false;

//orbital camera: the planet stays at the world origin, the camera orbits it on a sphere of radius gCamDistance
var gCamYaw = 0.0;                  //radians, around world +Y
var gCamPitch = 0.0;                //radians
var gCamDistance = 2.0;             //world units from the planet centre
const CAM_MIN_DIST = 1.05;          //stop just outside the planet
const CAM_MAX_DIST = 20.0;
const CAM_PITCH_LIMIT = 1.5;        //~85.9 deg; keeps lookAt's up vector valid
const CAM_ORBIT_SENS = 0.005;       //radians per pixel of drag
const CAM_ZOOM_STEP = 0.85;         //multiplicative distance change per wheel notch

//mouse drag state (LMB orbits the camera)
var bMouseDragging = false;
var gLastMouseX = 0;
var gLastMouseY = 0;

//host star: STAR_WORLD_POS is a direction reference, the distance comes from orbit_smax_au
const STAR_WORLD_POS = [8.0, 3.0, 8.0];
const STAR_RADIUS = 1.5;
const MIN_STAR_DIST = 5.0;
const MAX_STAR_DIST = 100.0;

//animation related
var requestAnimationFrame =
    window.requestAnimationFrame ||
    window.mozRequestAnimationFrame ||      /*mozilla*/
    window.webkitRequestAnimationFrame ||   /*safari*/
    window.oRequestAnimationFrame ||        /*opera*/
    window.msRequestAnimationFrame;         /*edge*/

var cancelAnimationFrame =
    window.cancelAnimationFrame ||
    window.mozCancelRequestAnimationFrame ||      /*mozilla*/
    window.mozCancelAnimationFrame ||
    window.webkitCancelRequestAnimationFrame ||   /*safari*/
    window.webkitCancelAnimationFrame ||
    window.oCancelRequestAnimationFrame ||        /*opera*/
    window.oCancelAnimationFrame ||
    window.msCancelRequestAnimationFrame ||         /*edge*/
    window.msCancelAnimationFrame;

//onload function
// The async keyword abstracts communication b/w javascript main thread and GPU execution.
// This is done to avoid browser to get locked by long wait for GPU completions
async function main()
{
    //code
    //get canvas
    canvas = document.getElementById("Exoplanet Visualizer");
    if (!canvas)
        console.log("Obtaining canvas failed!!\n");
    else
        console.log("Obtaining canvas successful!!\n");

    //register event handlers
    window.addEventListener("resize", resize, false);
    watchPixelRatio();
    window.addEventListener("keydown", keyDown, false);
    window.addEventListener("keyup", keyUp, false);
    window.addEventListener("blur", onBlur, false);

    //LMB drag starts on the canvas; move / up are tracked on the window so a drag that leaves the canvas
    //keeps orbiting and still ends (as SetCapture() in Vk.cpp)
    canvas.addEventListener("mousedown", mouseDown, false);
    window.addEventListener("mousemove", mouseMove, false);
    window.addEventListener("mouseup", mouseUp, false);

    //wheel zoom calls preventDefault() so the page does not scroll, hence the listener must not be passive
    canvas.addEventListener("wheel", mouseWheel, { passive: false });

    document.addEventListener("fullscreenchange", onFullscreenChange, false);
    document.addEventListener("webkitfullscreenchange", onFullscreenChange, false);

    //initialize webGPU
    // 1. Get GPU interface
    const GPU = navigator.gpu;
    if (GPU == null)
    {
        console.log("WebGPU not supported by this browser!!\n");
        showWebGPUMessage("WebGPU is not available in this browser. Please open this page in a recent version of Chrome or Edge.");
        throw Error("WebGPU not supported by this browser!!");
    }
    else
    {
        console.log("WebGPU supported on this browser!!\n");
    }

    // 2. Get GPU adapter object from it's interface
    const adapter = await GPU.requestAdapter();
    // here, await means to not wait too much for the GPU to respond but for the CPU to wait for the command buffer operations to complete.
    if (adapter == null)
    {
        console.log("Adapter not found!!\n");
        showWebGPUMessage("WebGPU is not available on this device: no suitable GPU was found. Please check that hardware acceleration is enabled and the graphics driver is up to date, or try a recent version of Chrome or Edge.");
        throw Error("Adapter not found!!");
    }
    else
    {
        console.log("Adapter found!!\n");
    }

    // 3. get device from gpu adapter
    //    Timestamp queries are optional: without them everything works except the GPU timing readout
    const requiredFeatures = adapter.features.has("timestamp-query") ? ["timestamp-query"] : [];
    device = await adapter.requestDevice({ requiredFeatures: requiredFeatures });
    if (device == null)
    {
        console.log("device not found!!\n");
        throw Error("device not found!!");
    }
    else
    {
        console.log("device found!!\n");
    }

    // 4. As browser many platforms, the device may get lost, possibly due to reset, switch off, GPU device switch or disconnection
    // In such circumstances, we may not have a capturable error.
    device.addEventListener("uncapturederror", onUncapturedError);
    device.lost.then(onDeviceLost);

    // 5. Load exoplanet parameters before initialize (as Vk.cpp does before the Vulkan setup).
    // If this fails, there is nothing to render, hence loadPlanets() throws.
    g_planets = await loadPlanets("default");
    g_currentPlanet = 0;
    logCurrentPlanet();

    //call stub functions
    //initialize
    initialize();

    //resize
    resize();

    //display
    display();
}

// Hides the canvas and shows _message on the page. Called when WebGPU is not available.
function showWebGPUMessage(_message)
{
    //code
    canvas.style.display = "none";

    const messageElement = document.getElementById("webgpuMessage");
    messageElement.textContent = _message;
    messageElement.style.display = "block";
}

//Event handler callback functions
function onUncapturedError(event)
{
    console.error("WebGPU uncaptured error: ", event.error.message);
}

function onDeviceLost(info)
{
    console.warn("WebGPU device lost: ", info.reason, " Message: ", info.message);
    //display() returns early once device is null, so the animation loop stops by itself
    animationFrameId = null;
    context = null;
    canvasFormat = null;
    device = null;
    queue = null;
    buffer_position_sphere = null;
    buffer_normal_sphere = null;
    buffer_index_sphere = null;
    render_pipeline_planet = null;
    render_pipeline_skybox = null;
    render_pipeline_atmosphere = null;
    render_pipeline_star = null;
    render_pipeline_starGlow = null;
    render_pipeline_text = null;
    buffer_myUniformData = null;
    bindingGroup_myUniformData = null;
    buffer_position_text = null;
    buffer_texcoord_text = null;
    texture_fontAtlas = null;
    sampler_fontAtlas = null;
    bindingGroup_fontAtlas = null;
    perspectiveProjectionMatrix = null;
    depthTexture = null;
    numIndices_sphere = 0;
    texture_sceneColorMSAA = null;
    texture_sceneColor = null;
    render_pipeline_post = null;
    bindGroupLayout_post = null;
    bindingGroup_post = null;
    texture_terrainNormal = null;
    texture_terrainMask = null;
    texture_detail = null;
    sampler_terrain = null;
    buffer_terrainHeight = null;
    buffer_terrainHistogram = null;
    buffer_terrainLevels = null;
    bindingGroup_terrain = null;
    bindingGroup_bake = null;
    bindingGroups_terrainMip = null;
    compute_pipeline_bakeHeight = null;
    compute_pipeline_histogramHeight = null;
    compute_pipeline_quantileHeight = null;
    compute_pipeline_histogramIce = null;
    compute_pipeline_quantileIce = null;
    compute_pipeline_bakeFinal = null;
    compute_pipeline_mip = null;
    g_bakedPlanet = null;
    querySet_timing = null;
    buffer_timingResolve = null;
    buffer_timingRead = null;
    bTimingReadPending = false;
    gTimings = null;
}

// Device pixels per CSS pixel to render with
function getPixelRatio()
{
    //code
    return Math.min(window.devicePixelRatio || 1.0, MAX_PIXEL_RATIO);
}

// The "resize" event need not fire when only devicePixelRatio changes (window moved to another monitor),
// hence watch a media query which stops matching then. It names one ratio, so it is renewed after every change.
function watchPixelRatio()
{
    //code
    unwatchPixelRatio();
    g_pixelRatioQuery = window.matchMedia("(resolution: " + (window.devicePixelRatio || 1.0) + "dppx)");
    g_pixelRatioQuery.addEventListener("change", onPixelRatioChange, false);
}

function unwatchPixelRatio()
{
    //code
    if (g_pixelRatioQuery != null)
    {
        g_pixelRatioQuery.removeEventListener("change", onPixelRatioChange, false);
        g_pixelRatioQuery = null;
    }
}

function onPixelRatioChange()
{
    //code
    watchPixelRatio();
    resize();
}

function toggleFullscreen()
{
    //code
    var fullscreen_element =
        document.fullscreenElement ||
        document.mozFullScreenElement ||
        document.webkitFullscreenElement ||
        document.msFullscreenElement ||
        null;

    if (fullscreen_element == null)     //if not fullscreen
    {
        if (canvas.requestFullscreen)
            canvas.requestFullscreen();
        else if (canvas.mozRequestFullScreen)
            canvas.mozRequestFullScreen();
        else if (canvas.webkitRequestFullscreen)
            canvas.webkitRequestFullscreen();
        else if (canvas.msRequestFullscreen)
            canvas.msRequestFullscreen();

        //In WebGL, we initialized bFullscreen here without considering async operations.
        //In webGPU, we have to consider async cross browser fullscreen compatibility. Hence, we will initialize this in onFullscreenChange
    }
    else
    {
        if (document.exitFullscreen)
            document.exitFullscreen();
        else if (document.mozExitFullScreen)
            document.mozExitFullScreen();
        else if (document.webkitExitFullscreen)
            document.webkitExitFullscreen();
        else if (document.msExitFullscreen)
            document.msExitFullscreen();
    }
}

function onFullscreenChange()
{
    //code
    var fullscreen_element =
        document.fullscreenElement ||
        document.mozFullScreenElement ||
        document.webkitFullscreenElement ||
        document.msFullscreenElement ||
        null;

    if (fullscreen_element != null)
    {
        bFullscreen = true;
    }
    else
    {
        bFullscreen = false;
    }

    resize();
}

// Writes the index / name / class of g_planets[g_currentPlanet] to the console and the document title
// (port of LogCurrentPlanet in Vk.cpp). Called whenever the user navigates.
function logCurrentPlanet()
{
    //code
    if (g_planets.length == 0)
    {
        console.log("Planet: <none loaded>\n");
        document.title = "Exoplanet Visualizer";
        return;
    }

    const p = g_planets[g_currentPlanet];
    let clsStr = "unknown";
    if (p.classification == 0)
    {
        clsStr = "terrestrial";
    }
    else if (p.classification == 1)
    {
        clsStr = "gaseous";
    }

    console.log("Planet [" + (g_currentPlanet + 1) + "/" + g_planets.length + "]: " + p.name.padEnd(32) +
                "  (" + clsStr + ", blend=" + p.gaseous_blend.toFixed(2) + ")\n");

    // also push the planet info into the title bar, as SetWindowTextA() in Vk.cpp
    document.title = p.name + "  [" + clsStr + "]  (" + (g_currentPlanet + 1) + " / " + g_planets.length + ")";

    // log the packed uniform values on the next updateUniformBuffer()
    bUniformLogPending = true;
}

// Re-reads planets.json into g_planets while the app is running (port of ReloadPlanetsJson in Vk.cpp).
// Triggered by the 'R' key so a re-run of the Python pipeline is reflected without reloading the page.
// The browser cache is bypassed (cache "no-store"). On failure the previous planets are kept;
// on success g_currentPlanet is clamped into the new array. Frames keep rendering the old data meanwhile.
async function reloadPlanetsJson()
{
    //code
    if (bReloadInProgress == true)
    {
        return;
    }
    bReloadInProgress = true;

    console.log("reloadPlanetsJson: re-reading " + g_planetsJsonPath + " ...\n");

    let fresh = null;
    try
    {
        fresh = await loadPlanets("no-store");
    }
    catch (error)
    {
        fresh = null;
        console.log("reloadPlanetsJson: " + error.message + "\n");
    }

    if (fresh == null || fresh.length == 0)
    {
        console.log("reloadPlanetsJson: reload FAILED, keeping previous " + g_planets.length + " planets\n");
        bReloadInProgress = false;
        return;
    }

    g_planets = fresh;
    if (g_currentPlanet >= g_planets.length)
    {
        g_currentPlanet = g_planets.length - 1;
    }
    if (g_currentPlanet < 0)
    {
        g_currentPlanet = 0;
    }
    logCurrentPlanet();

    bReloadInProgress = false;
}

//-------------------- PLANET DATA (port of Params.cpp) --------------------
// Loads data/planets.json ({version, planets: [...]}) and returns the array of planets.
// The caller assigns it to g_planets, so a failed reload leaves g_planets untouched.
// Each planet object mirrors PlanetParams in Params.h, with the same field names.
// Missing / null floats -> NaN, ints -> 0, rgb -> zeros, strings -> "" (as the cJSON readers do).
// _fetchCache: fetch() cache mode, "default" at startup, "no-store" for the 'R' reload.
async function loadPlanets(_fetchCache)
{
    //code
    const planets = [];

    const response = await fetch(g_planetsJsonPath, { cache: _fetchCache });
    if (response == null || response.ok == false)
    {
        console.log("loadPlanets: failed to open " + g_planetsJsonPath + "!!\n");
        throw Error("loadPlanets: failed to open " + g_planetsJsonPath + "!!");
    }
    else
    {
        console.log("loadPlanets: " + g_planetsJsonPath + " found!!\n");
    }

    const root = await response.json();
    if (root == null)
    {
        console.log("loadPlanets: JSON parse failed!!\n");
        throw Error("loadPlanets: JSON parse failed!!");
    }

    const planetsArr = getObjectItem(root, "planets");
    if (Array.isArray(planetsArr) == false)
    {
        console.log("loadPlanets: top-level \"planets\" array missing!!\n");
        throw Error("loadPlanets: top-level \"planets\" array missing!!");
    }

    //names of the entries of genome.params
    const genomeNames = getObjectItem(root, "genome_params");

    for (let i = 0; i < planetsArr.length; i++)
    {
        const node = planetsArr[i];
        if (isJsonObject(node) == false)
        {
            continue;
        }
        planets.push(parsePlanet(node, genomeNames));
    }

    if (planets.length == 0)
    {
        console.log("loadPlanets: no planets in " + g_planetsJsonPath + " -- nothing to render!!\n");
        throw Error("loadPlanets: no planets in " + g_planetsJsonPath + " -- nothing to render!!");
    }
    else
    {
        console.log("loadPlanets: loaded " + planets.length + " planets from " + g_planetsJsonPath + "\n");
    }

    return planets;
}

// cJSON_IsObject equivalent
function isJsonObject(_node)
{
    //code
    return (_node != null && typeof _node == "object" && Array.isArray(_node) == false);
}

// cJSON_GetObjectItemCaseSensitive equivalent: undefined when _object is not an object or has no such key
function getObjectItem(_object, _key)
{
    //code
    if (isJsonObject(_object) == false || Object.prototype.hasOwnProperty.call(_object, _key) == false)
    {
        return undefined;
    }
    return _object[_key];
}

// Read a JSON number as float. Missing / null -> NaN. Math.fround() mirrors the (float) cast.
function readFloat(_object, _key)
{
    //code
    const n = getObjectItem(_object, _key);
    if (typeof n == "number")
        return Math.fround(n);
    else
        return NaN;
}

// Read a JSON number as int (cJSON valueint saturates to INT_MAX / INT_MIN). Missing / null -> 0.
function readInt(_object, _key)
{
    //code
    const n = getObjectItem(_object, _key);
    if (typeof n == "number")
    {
        if (n >= 2147483647.0)
            return 2147483647;
        else if (n <= -2147483648.0)
            return -2147483648;
        else
            return Math.trunc(n);
    }
    return 0;
}

// Read a JSON number as uint ((unsigned int)valuedouble). Missing / null -> 0.
function readUint(_object, _key)
{
    //code
    const n = getObjectItem(_object, _key);
    if (typeof n == "number")
        return (Math.trunc(n) >>> 0);
    else
        return 0;
}

// Read a JSON bool (or number) as 0 / 1. Missing / null -> 0.
function readBoolInt(_object, _key)
{
    //code
    const n = getObjectItem(_object, _key);
    if (typeof n == "boolean")
        return (n == true) ? 1 : 0;
    else if (typeof n == "number")
        return (readInt(_object, _key) != 0) ? 1 : 0;
    else
        return 0;
}

// Read a JSON string, truncated to the C buffer capacity - 1. Missing / null -> "".
function readString(_object, _key, _capacity)
{
    //code
    const n = getObjectItem(_object, _key);
    if (typeof n == "string")
        return n.substring(0, _capacity - 1);
    else
        return "";
}

// Read a 3 element JSON array of numbers. Missing / invalid -> zeros.
function readRgb(_object, _key)
{
    //code
    const out = [0.0, 0.0, 0.0];
    const arr = getObjectItem(_object, _key);
    if (Array.isArray(arr) == false)
    {
        return out;
    }
    for (let i = 0; i < 3 && i < arr.length; i++)
    {
        if (typeof arr[i] == "number")
        {
            out[i] = Math.fround(arr[i]);
        }
    }
    return out;
}

// "terrestrial" -> 0, "gaseous" -> 1, anything else (or missing) -> 2 (PlanetClass in Params.h)
function parseClassification(_object)
{
    //code
    const n = getObjectItem(_object, "classification");
    if (typeof n != "string")
        return 2;
    if (n == "terrestrial")
        return 0;
    if (n == "gaseous")
        return 1;
    return 2;
}

function parseStar(_node)
{
    //code
    if (_node == null)
    {
        // No star block at all -- fill with sentinel values.
        return {
            teff_K: NaN,
            color_linear_rgb: [1.0, 1.0, 1.0],
            radius_solar: NaN,
            mass_solar: NaN,
            luminosity_relative: 1.0,
            spectype: "",
        };
    }
    return {
        teff_K: readFloat(_node, "teff_K"),
        color_linear_rgb: readRgb(_node, "color_linear_rgb"),
        radius_solar: readFloat(_node, "radius_solar"),
        mass_solar: readFloat(_node, "mass_solar"),
        luminosity_relative: readFloat(_node, "luminosity_relative"),
        spectype: readString(_node, "spectype", 32),
    };
}

function parseAtmosphere(_node)
{
    //code
    if (_node == null)
    {
        return {
            present: 0,
            color_linear_rgb: [0.0, 0.0, 0.0],
            thickness_rel: 0.0,
            density: 0.0,
        };
    }
    return {
        present: readBoolInt(_node, "present"),
        color_linear_rgb: readRgb(_node, "color_linear_rgb"),
        thickness_rel: readFloat(_node, "thickness_rel"),
        density: readFloat(_node, "density"),
    };
}

function parseClouds(_node)
{
    //code
    if (_node == null)
    {
        return {
            coverage: 0.0,
            opacity: 0.0,
            color_rgb: [1.0, 1.0, 1.0],
            reflectivity: 0.0,
        };
    }
    return {
        coverage: readFloat(_node, "coverage"),
        opacity: readFloat(_node, "opacity"),
        color_rgb: readRgb(_node, "color_rgb"),
        reflectivity: readFloat(_node, "reflectivity"),
    };
}

function parseSurface(_node)
{
    //code
    // _node == null gives the memset(0) state of parsePlanet in Params.cpp (block not present)
    if (_node == null)
    {
        return {
            land_fraction: 0.0,
            ice_fraction: 0.0,
            land_color_rgb: [0.0, 0.0, 0.0],
            land_variation: 0.0,
            water_color_rgb: [0.0, 0.0, 0.0],
            ice_color_rgb: [0.0, 0.0, 0.0],
            noise_scale: 0.0,
            noise_octaves: 0,
        };
    }
    return {
        land_fraction: readFloat(_node, "land_fraction"),
        ice_fraction: readFloat(_node, "ice_fraction"),
        land_color_rgb: readRgb(_node, "land_color_rgb"),
        land_variation: readFloat(_node, "land_variation"),
        water_color_rgb: readRgb(_node, "water_color_rgb"),
        ice_color_rgb: readRgb(_node, "ice_color_rgb"),
        noise_scale: readFloat(_node, "noise_scale"),
        noise_octaves: readInt(_node, "noise_octaves"),
    };
}

function parseGas(_node)
{
    //code
    // _node == null gives the memset(0) state of parsePlanet in Params.cpp (block not present)
    if (_node == null)
    {
        return {
            band_color_a_rgb: [0.0, 0.0, 0.0],
            band_color_b_rgb: [0.0, 0.0, 0.0],
            band_count: 0,
            turbulence: 0.0,
        };
    }
    return {
        band_color_a_rgb: readRgb(_node, "band_color_a_rgb"),
        band_color_b_rgb: readRgb(_node, "band_color_b_rgb"),
        band_count: readInt(_node, "band_count"),
        turbulence: readFloat(_node, "turbulence"),
    };
}

// Populates one PlanetParams from one element of the top-level "planets" array
// The genome block ({archetype, atmosphere_factor, params[]}) in the order of GENOME_PARAM_NAMES, or the
// neutral defaults when the planet has none (gas giants, older files), with liquid and ice from the surface block.
function parseGenome(_node, _names, _surfaceNode, _atmosphere)
{
    //code
    const params = GENOME_DEFAULTS.slice();
    const values = getObjectItem(_node, "params");
    if (Array.isArray(values) == false || Array.isArray(_names) == false)
    {
        const land = readFloat(_surfaceNode, "land_fraction");
        const ice = readFloat(_surfaceNode, "ice_fraction");
        if (land == land)           //not NaN
        {
            params[GENOME_PARAM_NAMES.indexOf("liquid_level")] = 1.0 - land;
        }
        if (ice == ice)
        {
            params[GENOME_PARAM_NAMES.indexOf("ice_coverage")] = ice;
        }
        return { archetype: "", atmosphere_factor: (_atmosphere.present != 0) ? 1.0 : 0.0, params: params };
    }

    for (let i = 0; i < GENOME_PARAM_NAMES.length; i++)
    {
        const j = _names.indexOf(GENOME_PARAM_NAMES[i]);
        if (j >= 0 && typeof values[j] == "number")
        {
            params[i] = values[j];
        }
    }
    const factor = readFloat(_node, "atmosphere_factor");
    return { archetype: readString(_node, "archetype", 32), atmosphere_factor: (factor == factor) ? factor : 0.0, params: params };
}

function parsePlanet(_node, _genomeNames)
{
    //code
    // JSON null and a missing key are treated alike (cJSON: !node || cJSON_IsNull(node))
    let starNode = getObjectItem(_node, "star");
    let atmosphereNode = getObjectItem(_node, "atmosphere");
    let cloudsNode = getObjectItem(_node, "clouds");
    let surfaceNode = getObjectItem(_node, "surface");
    let gasNode = getObjectItem(_node, "gas");

    if (starNode === undefined) starNode = null;
    if (atmosphereNode === undefined) atmosphereNode = null;
    if (cloudsNode === undefined) cloudsNode = null;
    if (surfaceNode === undefined) surfaceNode = null;
    if (gasNode === undefined) gasNode = null;

    const p =
    {
        name: readString(_node, "name", 96),
        hostname: readString(_node, "hostname", 96),
        classification: parseClassification(_node),
        gaseous_blend: readFloat(_node, "gaseous_blend"),
        confidence: readFloat(_node, "confidence"),
        radius_earth: readFloat(_node, "radius_earth"),
        distance_pc: readFloat(_node, "distance_pc"),       // NaN if missing
        orbit_smax_au: readFloat(_node, "orbit_smax_au"),   // NaN if missing
        seed: readUint(_node, "seed"),

        star: parseStar(starNode),
        atmosphere: parseAtmosphere(atmosphereNode),
        clouds: parseClouds(cloudsNode),

        has_surface: (surfaceNode != null) ? 1 : 0,
        surface: parseSurface(surfaceNode),

        has_gas: (gasNode != null) ? 1 : 0,
        gas: parseGas(gasNode),
    };
    p.genome = parseGenome(getObjectItem(_node, "genome"), _genomeNames, surfaceNode, p.atmosphere);

    return p;
}

//Stub functions
function initialize()
{
    //code
    // After receiving GPU interface, adapter and device, get GPUQueue object from the device.
    // note: getting a queue is always synchronous and is never supposed to fail if we have the GPU adapter and device.
    //       Hence, neither error checking nor await is required.
    queue = device.queue;
    console.log("WebGPU queue obtained successfully!!");

    // Now, get WebGPU context
    context = canvas.getContext("webgpu");
    if (context == null)
    {
        console.log("context not found!!\n");
        throw Error("context not found!!");
    }
    else
    {
        console.log("context found!!\n");
    }

    // Get preferred WebGPU color format for canvas. (type = GPUTextureFormat)
    canvasFormat = navigator.gpu.getPreferredCanvasFormat();

    // Configure the canvas by using this obtained format to be functionable and to suit our needs
    const canvasConfiguration =
    {
        device: device,
        format: canvasFormat,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
        alphaMode: "opaque",
    };

    context.configure(canvasConfiguration);
    console.log("context configuration completed with format: ", canvasFormat, " \n");

    // -------------------- SKYBOX: Shaders --------------------
    // Vertex Shader source code in wgsl (port of skybox.vert)
    // Procedural starfield: fullscreen triangle generated from vertex_index (no vertex buffers).
    // The three NDC positions (-1,-1) (3,-1) (-1,3) cover the [-1,1] clip rectangle in one primitive.
    // position.z is 1.0 (far plane) so the planet, drawn later, always overlays the sky.
    const vertexShaderSourceCode_skybox =
    shaderSourceCode_myUniformData +
    "struct VertexOutput" +
    "{" +
        "@builtin(position) position: vec4<f32>," +
        "@location(0) out_viewDir: vec3<f32>," +
    "};" +
    "@group(0) @binding(0) var<uniform>uMyUniformData: MyUniformData;" +
    "@vertex fn main(@builtin(vertex_index) vertexIndex: u32) -> VertexOutput" +
    "{" +
        //code
        "var output: VertexOutput;" +
        //NDC corners of the fullscreen triangle (var, as it is indexed at runtime)
        "var positions: array<vec2<f32>, 3> = array<vec2<f32>, 3>(" +
            "vec2<f32>(-1.0, -1.0)," +
            "vec2<f32>( 3.0, -1.0)," +
            "vec2<f32>(-1.0,  3.0)" +
        ");" +
        "let ndc: vec2<f32> = positions[vertexIndex];" +
        //push to far plane. The skybox pipeline draws with depth compare always and depth write off.
        "output.position = vec4<f32>(ndc, 1.0, 1.0);" +
        //world-space view direction: unproject this corner's NDC to a near-plane point (z = 0 in WebGPU)
        //and a far-plane point (z = 1), take the difference. inverse(projection * view) comes from the CPU.
        "let invVP: mat4x4<f32> = uMyUniformData.inverseViewProjectionMatrix;" +
        "var wNear: vec4<f32> = invVP * vec4<f32>(ndc, 0.0, 1.0);" +
        "var wFar: vec4<f32> = invVP * vec4<f32>(ndc, 1.0, 1.0);" +
        "wNear = wNear / wNear.w;" +
        "wFar = wFar / wFar.w;" +
        "output.out_viewDir = normalize((wFar - wNear).xyz);" +
        "return output;" +
    "}";

    // Create vertex shader module (type = GPUShaderModule)
    const shaderModule_vertexShader_skybox = createShaderModule(vertexShaderSourceCode_skybox);

    // Fragment Shader source code in wgsl (port of skybox.frag)
    // Three layered hash-grids in direction-space:
    //   layer A -- few, large, bright stars  (~80   cells per unit dir)
    //   layer B -- medium count, medium size (~200  cells per unit dir)
    //   layer C -- many, tiny dim stars      (~500  cells per unit dir)
    const fragmentShaderSourceCode_skybox =
    shaderSourceCode_myUniformData +
    "struct VertexOutput" +
    "{" +
        "@builtin(position) position: vec4<f32>," +
        "@location(0) out_viewDir: vec3<f32>," +
    "};" +
    "@group(0) @binding(0) var<uniform>uMyUniformData: MyUniformData;" +
    //(GLSL reassigns the parameter p; WGSL parameters are immutable, hence the parameter is pIn)
    "fn hash33(pIn: vec3<f32>) -> vec3<f32>" +
    "{" +
        "let p: vec3<f32> = vec3<f32>(dot(pIn, vec3<f32>(127.1, 311.7,  74.7))," +
                                     "dot(pIn, vec3<f32>(269.5, 183.3, 246.1))," +
                                     "dot(pIn, vec3<f32>(113.5, 271.9, 124.6)));" +
        "return fract(sin(p) * 43758.5453);" +
    "}" +
    //one star-density layer. Returns linear-RGB additive contribution.
    "fn starLayer(dir: vec3<f32>, density: f32, starSize: f32, thresh: f32, time: f32) -> vec3<f32>" +
    "{" +
        "let cell: vec3<f32> = floor(dir * density);" +
        "let frac: vec3<f32> = fract(dir * density);" +
        "let h: vec3<f32> = hash33(cell);" +
        "if (h.x < thresh)" +
        "{" +
            "return vec3<f32>(0.0);" +
        "}" +
        //star centre placed inside this cell at h.xyz in [0,1]^3
        "let dist: f32 = length(h - frac);" +
        //GLSL smoothstep(starSize, 0.0, dist) has reversed edges, written here as 1.0 - smoothstep(0.0, starSize, dist)
        "let core: f32 = 1.0 - smoothstep(0.0, starSize, dist);" +
        //star colour: bias from warm (yellow-white) to cool (blue-white)
        "let col: vec3<f32> = mix(vec3<f32>(1.00, 0.86, 0.72)," +
                                 "vec3<f32>(0.78, 0.88, 1.00)," +
                                 "h.y);" +
        //twinkle: per-star phase, gentle amplitude
        "let twink: f32 = 0.70 + 0.30 * sin(time * 2.5 + h.z * 6.2831);" +
        //brightness scaled by how far above the threshold we hashed
        "let bright: f32 = 10.0 * (h.x - thresh) / (1.0 - thresh);" +
        "return core * col * twink * bright;" +
    "}" +
    "@fragment fn main(input: VertexOutput) -> @location(0) vec4<f32>" +
    "{" +
        //code
        "let in_viewDir: vec3<f32> = input.out_viewDir;" +
        "let dir: vec3<f32> = normalize(in_viewDir);" +
        "let t: f32 = uMyUniformData.timeSeconds;" +
        "var stars: vec3<f32> = vec3<f32>(0.0);" +
        "stars += starLayer(dir,  80.0, 0.50, 0.992, t) * 1.00;" +     //big bright
        "stars += starLayer(dir, 200.0, 0.42, 0.985, t) * 0.55;" +     //medium
        "stars += starLayer(dir, 500.0, 0.35, 0.970, t) * 0.25;" +     //small dim
        //subtle galactic-plane glow: latitude band (dir.y as "ecliptic" pole) gets a faint blue-white wash
        "let band: f32 = 1.0 - smoothstep(0.0, 0.18, abs(dir.y));" +
        "stars += vec3<f32>(0.04, 0.05, 0.08) * band * 0.6;" +
        "return vec4<f32>(stars, 1.0);" +
    "}";

    // Create fragment shader module (type = GPUShaderModule)
    const shaderModule_fragmentShader_skybox = createShaderModule(fragmentShaderSourceCode_skybox);

    // -------------------- PLANET: Shaders --------------------
    // Vertex Shader source code in wgsl (port of shader.vert)
    // Also outputs the object-space surface position so the fragment shader can do its procedural
    // planet sampling in the planet's own reference frame (no swimming continents when the camera moves).
    const vertexShaderSourceCode_planet =
    shaderSourceCode_myUniformData +
    "struct VertexOutput" +
    "{" +
        "@builtin(position) position: vec4<f32>," +
        "@location(0) out_transformedNormals: vec3<f32>," +
        "@location(1) out_lightDirection: vec3<f32>," +
        "@location(2) out_viewerVector: vec3<f32>," +
        "@location(3) out_objectPos: vec3<f32>," +
    "};" +
    "@group(0) @binding(0) var<uniform>uMyUniformData: MyUniformData;" +
    "@vertex fn main(@location(0) vPosition: vec4<f32>, @location(1) vNormal: vec3<f32>) -> VertexOutput" +
    "{" +
        //code
        "var output: VertexOutput;" +
        "output.position = uMyUniformData.projectionMatrix" +
                        " * uMyUniformData.viewMatrix" +
                        " * uMyUniformData.modelMatrix * vPosition;" +
        //object-space surface position (centred sphere, so this is also the object-space surface normal)
        "output.out_objectPos = vPosition.xyz;" +
        //lighting vectors, computed unconditionally
        "let eyeCoordinates: vec4<f32> = uMyUniformData.viewMatrix" +
                                      " * uMyUniformData.modelMatrix * vPosition;" +
        //normalMatrix = mat3(transpose(inverse(viewMatrix * modelMatrix))), computed on the CPU
        "let normalMatrix: mat3x3<f32> = mat3x3<f32>(uMyUniformData.normalMatrix[0].xyz, uMyUniformData.normalMatrix[1].xyz, uMyUniformData.normalMatrix[2].xyz);" +
        "output.out_transformedNormals = normalMatrix * vNormal;" +
        "output.out_lightDirection = uMyUniformData.lightPosition.xyz - eyeCoordinates.xyz;" +
        "output.out_viewerVector = -eyeCoordinates.xyz;" +
        "return output;" +
    "}";

    // Create vertex shader module (type = GPUShaderModule)
    const shaderModule_vertexShader_planet = createShaderModule(vertexShaderSourceCode_planet);

    // Fragment Shader source code in wgsl (port of shader.frag)
    // Pipeline:
    //   solid planets: the terrain baked into cube maps (normal + height, masks), Wang tiled detail and fine
    //   coast noise, land / liquid / ice colours, GGX specular. Gas giants: warped latitude bands.
    //   Lighting on top (toggleable with L).
    const fragmentShaderSourceCode_planet =
    shaderSourceCode_myUniformData +
    "struct VertexOutput" +
    "{" +
        "@builtin(position) position: vec4<f32>," +
        "@location(0) out_transformedNormals: vec3<f32>," +
        "@location(1) out_lightDirection: vec3<f32>," +
        "@location(2) out_viewerVector: vec3<f32>," +
        "@location(3) out_objectPos: vec3<f32>," +
    "};" +
    "@group(0) @binding(0) var<uniform>uMyUniformData: MyUniformData;" +
    //WGSL has no function overloading, hence mod289(vec3) / mod289(vec2) become mod289_vec3 / mod289_vec2
    "fn mod289_vec3(x: vec3<f32>) -> vec3<f32> { return x - floor(x * (1.0 / 289.0)) * 289.0; }" +
    "fn mod289_vec2(x: vec2<f32>) -> vec2<f32> { return x - floor(x * (1.0 / 289.0)) * 289.0; }" +
    "fn permute(x: vec3<f32>) -> vec3<f32> { return mod289_vec3(((x * 34.0) + 1.0) * x); }" +
    //2D simplex noise
    "fn snoise(v: vec2<f32>) -> f32" +
    "{" +
        "const C: vec4<f32> = vec4<f32>(0.211324865405187," +
                                       "0.366025403784439," +
                                      "-0.577350269189626," +
                                       "0.024390243902439);" +
        "var i: vec2<f32> = floor(v + dot(v, C.yy));" +
        "let x0: vec2<f32> = v - i + dot(i, C.xx);" +
        //GLSL: (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0)
        "let i1: vec2<f32> = select(vec2<f32>(0.0, 1.0), vec2<f32>(1.0, 0.0), x0.x > x0.y);" +
        "let x1: vec2<f32> = x0.xy + C.xx - i1;" +
        "let x2: vec2<f32> = x0.xy + C.zz;" +
        "i = mod289_vec2(i);" +
        "let p: vec3<f32> = permute(permute(i.y + vec3<f32>(0.0, i1.y, 1.0))" +
                                 " + i.x + vec3<f32>(0.0, i1.x, 1.0));" +
        "var m: vec3<f32> = max(0.5 - vec3<f32>(dot(x0, x0), dot(x1, x1), dot(x2, x2)), vec3<f32>(0.0));" +
        "m = m * m;" +
        "m = m * m;" +
        "let x: vec3<f32> = 2.0 * fract(p * C.www) - 1.0;" +
        "let h: vec3<f32> = abs(x) - 0.5;" +
        "let ox: vec3<f32> = floor(x + 0.5);" +
        "let a0: vec3<f32> = x - ox;" +
        "m *= 1.79284291400159 - 0.85373472095314 * (a0 * a0 + h * h);" +
        //GLSL assigns g.x and g.yz separately; WGSL has no swizzle assignment, hence one constructor
        "let g: vec3<f32> = vec3<f32>(a0.x * x0.x + h.x * x0.y," +
                                     "a0.yz * vec2<f32>(x1.x, x2.x) + h.yz * vec2<f32>(x1.y, x2.y));" +
        "return 130.0 * dot(m, g);" +
    "}" +
    "const MAX_OCTAVES: i32 = 8;" +
    //(GLSL reassigns the parameter octaves; WGSL parameters are immutable, hence the parameter is octavesIn)
    "fn fbm2(p: vec2<f32>, octavesIn: i32, baseFreq: f32) -> f32" +
    "{" +
        "let octaves: i32 = clamp(octavesIn, 1, MAX_OCTAVES);" +
        "var total: f32 = 0.0;" +
        "var amp: f32 = 1.0;" +
        "var freq: f32 = baseFreq;" +
        "var norm: f32 = 0.0;" +
        "for (var i: i32 = 0; i < MAX_OCTAVES; i++)" +
        "{" +
            "if (i >= octaves)" +
            "{" +
                "break;" +
            "}" +
            "total += amp * snoise(p * freq);" +
            "norm += amp;" +
            "freq *= 2.2;" +
            "amp *= 0.6;" +
        "}" +
        "return total / max(norm, 1e-6);" +
    "}" +
    //triplanar fBm: sample on the YZ, XZ, XY planes and blend by the absolute components of the normal
    "fn fbm3(pos: vec3<f32>, normal: vec3<f32>, octaves: i32, baseFreq: f32) -> f32" +
    "{" +
        "var w: vec3<f32> = abs(normal);" +
        "w /= max(w.x + w.y + w.z, 1e-6);" +
        "let nyz: f32 = fbm2(pos.yz, octaves, baseFreq);" +     //for X-facing surface
        "let nxz: f32 = fbm2(pos.xz, octaves, baseFreq);" +     //for Y-facing surface
        "let nxy: f32 = fbm2(pos.xy, octaves, baseFreq);" +     //for Z-facing surface
        "return nyz * w.x + nxz * w.y + nxy * w.z;" +
    "}" +
    shaderSourceCode_noise3 +
    "const DETAIL_TILES: f32 = " + DETAIL_TILES.toFixed(1) + ";" +
    "@group(1) @binding(0) var uTerrainSampler: sampler;" +
    "@group(1) @binding(1) var uTerrainNormal: texture_cube<f32>;" +
    "@group(1) @binding(2) var uTerrainMask: texture_cube<f32>;" +
    "@group(1) @binding(3) var uDetailTexture: texture_2d_array<f32>;" +
    "@group(1) @binding(4) var<storage, read> bLevels: vec4<f32>;" +
    "const PI: f32 = 3.14159265;" +
    "fn wangColor(corner: vec2<i32>, axis: i32) -> i32 " +
    "{" +
        "return select(0, 1, hash4(vec3<i32>(corner, axis)).x > 0.5);" +
    "}" +
    //x = height, yz = slope along u and v
    "fn wangSample(uv: vec2<f32>, dx: vec2<f32>, dy: vec2<f32>, axis: i32) -> vec3<f32> " +
    "{" +
        "let i: vec2<i32> = vec2<i32>(floor(uv));" +
        //same bit order as cornerType() in the tile generator
        "let layer: i32 = wangColor(i, axis) + 2 * wangColor(i + vec2<i32>(1, 0), axis) + 4 * wangColor(i + vec2<i32>(0, 1), axis) + 8 * wangColor(i + vec2<i32>(1, 1), axis);" +
        "return textureSampleGrad(uDetailTexture, uTerrainSampler, fract(uv), layer, dx, dy).xyz;" +
    "}" +
    "struct Detail " +
    "{" +
        "height: f32," +
        "gradient: vec3<f32>," +
    "};" +
    //Wang tiled detail projected along the three axes, sharp weights against ghosting
    "fn detailSample(p: vec3<f32>, dx: vec3<f32>, dy: vec3<f32>) -> Detail " +
    "{" +
        "var w: vec3<f32> = pow(abs(normalize(p)), vec3<f32>(12.0));" +
        "w /= w.x + w.y + w.z;" +
        "var result: Detail;" +
        "result.height = 0.0;" +
        "result.gradient = vec3<f32>(0.0);" +
        "if (w.x > 0.01) " +
        "{" +
            "let s: vec3<f32> = wangSample(p.zy, dx.zy, dy.zy, 1);" +
            "result.height += w.x * s.x;" +
            "result.gradient += w.x * vec3<f32>(0.0, s.z, s.y);" +
        "}" +
        "if (w.y > 0.01) " +
        "{" +
            "let s: vec3<f32> = wangSample(p.xz, dx.xz, dy.xz, 2);" +
            "result.height += w.y * s.x;" +
            "result.gradient += w.y * vec3<f32>(s.y, 0.0, s.z);" +
        "}" +
        "if (w.z > 0.01) " +
        "{" +
            "let s: vec3<f32> = wangSample(p.xy, dx.xy, dy.xy, 3);" +
            "result.height += w.z * s.x;" +
            "result.gradient += w.z * vec3<f32>(s.y, s.z, 0.0);" +
        "}" +
        "return result;" +
    "}" +
    "struct Surface " +
    "{" +
        "albedo: vec3<f32>," +
        "emission: vec3<f32>," +
        //object space
        "normal: vec3<f32>," +
        "roughness: f32," +
        "f0: f32," +
    "};" +
    //n = unit direction in object space, dx / dy = its change to the neighbouring pixels
    "fn terrainSurface(n: vec3<f32>, dx: vec3<f32>, dy: vec3<f32>) -> Surface " +
    "{" +
        "let footprint: f32 = max(max(length(dx), length(dy)), 1e-6);" +
        "let baked: vec4<f32> = textureSampleGrad(uTerrainNormal, uTerrainSampler, n, dx, dy);" +
        "let mask: vec4<f32> = textureSampleGrad(uTerrainMask, uTerrainSampler, n, dx, dy);" +
        //change of the height across one pixel, for the coast
        "let heightWidth: f32 = fwidth(baked.w);" +
        "let liquid: vec4<f32> = uMyUniformData.genome7;" +
        "let landColor: vec3<f32> = uMyUniformData.surfaceLandColor.rgb;" +
        "let variation: f32 = uMyUniformData.surfaceIceColor.w;" +
        "let range: f32 = bLevels.z - bLevels.x;" +
        //finer octaves than the baked texels, only where they can move the coast line
        "var height: f32 = baked.w;" +
        "if (liquid.x > 0.001 && abs(height) < 0.04 + heightWidth) " +
        "{" +
            "height += 0.022 * fbm3d(n * 260.0 + uMyUniformData.terrainSeed0.xyz, 4, 0.55, 2.1, footprint * 260.0);" +
        "}" +
        "var wet: f32 = 0.0;" +
        "if (liquid.x > 0.001) " +
        "{" +
            "let width: f32 = max(0.75 * heightWidth, 0.0008);" +
            "wet = 1.0 - smoothstep(-width, width, height);" +
        "}" +
        "let elevation: f32 = clamp(height * range / max(bLevels.z - bLevels.y, 0.05), 0.0, 1.4);" +
        "var baseNormal: vec3<f32> = baked.xyz;" +
        "let normalLength: f32 = clamp(length(baseNormal), 0.05, 1.0);" +
        "baseNormal = baseNormal / max(length(baseNormal), 1e-4);" +
        "let slope: f32 = 1.0 - clamp(dot(baseNormal, n), 0.0, 1.0);" +
        //detail tiles, faded out before they are smaller than a pixel
        "let detailFade: f32 = (1.0 - smoothstep(0.08, 0.35, footprint * DETAIL_TILES * 2.0)) * uMyUniformData.genome9.w;" +
        "var detail: Detail;" +
        "detail.height = 0.0;" +
        "detail.gradient = vec3<f32>(0.0);" +
        "if (detailFade > 0.0) " +
        "{" +
            "detail = detailSample(n * DETAIL_TILES, dx * DETAIL_TILES, dy * DETAIL_TILES);" +
        "}" +
        //1. land colour: lowlands dark and warm, highlands pale, provinces from the tint noise
        "let tint: f32 = mask.w;" +
        "var land: vec3<f32> = landColor * mix(0.62, 1.3, smoothstep(0.0, 0.85, elevation));" +
        "let gray: f32 = dot(land, vec3<f32>(0.2126, 0.7152, 0.0722));" +
        "land = mix(land, vec3<f32>(gray) * 1.15, 0.45 * smoothstep(0.45, 1.0, elevation));" +
        "land = mix(land, land * vec3<f32>(1.22, 0.92, 0.68), variation * 2.0 * smoothstep(0.05, 0.55, tint));" +
        "land = mix(land, vec3<f32>(dot(land, vec3<f32>(0.3333))) * vec3<f32>(0.62, 0.66, 0.74), variation * 2.0 * smoothstep(0.05, 0.55, -tint));" +
        "land *= 1.0 + (0.25 + variation) * tint;" +
        //steep ground and mountain ridges show darker and paler rock
        "land = mix(land, vec3<f32>(gray) * 0.62, 0.6 * smoothstep(0.015, 0.16, slope));" +
        "land = mix(land, vec3<f32>(gray) * 1.45 + 0.03, 0.4 * smoothstep(0.25, 0.8, mask.x));" +
        //crater floors dark, rims and ejecta bright
        "land *= 1.0 + 0.55 * mask.y;" +
        //sand
        "land = mix(land, landColor * vec3<f32>(1.35, 1.05, 0.66) * (1.0 + 0.3 * tint), clamp(mask.z, 0.0, 0.85));" +
        "land *= 1.0 + 0.35 * detail.height * detailFade;" +
        //2. liquid: flat and plain for now (cracks and real liquids come in phase 4)
        "var liquidColor: vec3<f32> = uMyUniformData.surfaceWaterColor.rgb;" +
        "if (liquid.y > 2.5) " +
        "{" +
            "liquidColor = uMyUniformData.genome8.rgb * 3.0;" +
        "}" +
        "let lava: bool = liquid.y > 1.5 && liquid.y < 2.5;" +
        "var surface: Surface;" +
        "surface.albedo = mix(land, liquidColor, wet);" +
        "surface.emission = vec3<f32>(0.0);" +
        "if (lava) " +
        "{" +
            "surface.emission = liquidColor * wet * (0.3 + 0.35 * smoothstep(0.0, 0.12, -height)) * (1.0 + 0.3 * tint);" +
            "surface.albedo = mix(land, liquidColor * 0.15, wet);" +
        "}" +
        "let landNormal: vec3<f32> = normalize(baseNormal - detailFade * 0.035 * (detail.gradient - n * dot(n, detail.gradient)));" +
        "surface.normal = normalize(mix(landNormal, n, wet));" +
        "surface.roughness = mix(0.92, 0.18 + 0.4 * liquid.z, wet);" +
        "surface.f0 = mix(0.03, 0.02, wet);" +
        //3. ice on top of land and liquid
        "let coverage: f32 = uMyUniformData.genome9.x;" +
        "if (coverage > 0.001) " +
        "{" +
            "let field: f32 = iceField(n, elevation, footprint, bLevels.w, 0.13) + 0.012 * detail.height * detailFade;" +
            "let width: f32 = 0.004 + 1.5 * footprint;" +
            "let ice: f32 = smoothstep(-width, width, field);" +
            "var iceColor: vec3<f32> = uMyUniformData.surfaceIceColor.rgb;" +
            //older, bluish ice and dirty ice in provinces. The seed decides how blue and how dirty this planet is.
            "let look: vec3<f32> = uMyUniformData.terrainSeed0.xyz / 256.0;" +
            "let blueIce: vec3<f32> = mix(vec3<f32>(0.78, 0.88, 0.96), vec3<f32>(0.42, 0.66, 0.9), look.x);" +
            "let dirtyIce: vec3<f32> = mix(vec3<f32>(0.9, 0.88, 0.85), vec3<f32>(0.68, 0.52, 0.4), look.y * look.y);" +
            "let edge: f32 = mix(-0.2, 0.3, look.z);" +
            "iceColor *= mix(vec3<f32>(1.0), blueIce, smoothstep(edge - 0.1, edge + 0.5, -tint));" +
            "iceColor *= mix(vec3<f32>(1.0), dirtyIce, smoothstep(edge, edge + 0.6, tint));" +
            "iceColor = mix(mix(iceColor, liquidColor, 0.3 * wet), iceColor, smoothstep(0.0, 0.1, field));" +
            "iceColor *= 1.0 - 0.3 * smoothstep(0.01, 0.12, slope) - 0.12 * smoothstep(0.3, 0.8, mask.x) + 0.25 * mask.y;" +
            "iceColor *= 1.0 + 0.15 * detail.height * detailFade;" +
            "surface.albedo = mix(surface.albedo, clamp(iceColor, vec3<f32>(0.0), vec3<f32>(1.0)), ice);" +
            "surface.emission *= 1.0 - ice;" +
            "let iceNormal: vec3<f32> = normalize(mix(landNormal, n, 0.35 + 0.55 * wet));" +
            "surface.normal = normalize(mix(surface.normal, iceNormal, ice));" +
            "surface.roughness = mix(surface.roughness, 0.55, ice);" +
            "surface.f0 = mix(surface.f0, 0.018, ice);" +
        "}" +
        "surface.albedo = max(surface.albedo, vec3<f32>(0.0));" +
        //normals averaged away by the mip chain become roughness (Toksvig)
        "let lost: f32 = (1.0 - wet) * (1.0 - normalLength) / normalLength;" +
        "surface.roughness = sqrt(sqrt(clamp(pow(surface.roughness, 4.0) + min(lost, 0.3), 0.0, 1.0)));" +
        "return surface;" +
    "}" +
    //GGX distribution. alpha2 = roughness^4
    "fn distributionGGX(NdotH: f32, alpha2: f32) -> f32 " +
    "{" +
        "let d: f32 = NdotH * NdotH * (alpha2 - 1.0) + 1.0;" +
        "return alpha2 / (PI * d * d);" +
    "}" +
    //height correlated Smith visibility, including the 1 / (4 NdotL NdotV) of the full formula
    "fn visibilitySmith(NdotL: f32, NdotV: f32, alpha2: f32) -> f32 " +
    "{" +
        "let l: f32 = NdotV * sqrt(NdotL * NdotL * (1.0 - alpha2) + alpha2);" +
        "let v: f32 = NdotL * sqrt(NdotV * NdotV * (1.0 - alpha2) + alpha2);" +
        "return 0.5 / max(l + v, 1e-5);" +
    "}" +
    "fn seedOffset(seed: f32) -> vec3<f32>" +
    "{" +
        "return vec3<f32>(" +
            "fract(seed * 0.00012347) * 100.0," +
            "fract(seed * 0.00056789) * 100.0," +
            "fract(seed * 0.00098765) * 100.0" +
        ");" +
    "}" +
    "@fragment fn main(input: VertexOutput) -> @location(0) vec4<f32>" +
    "{" +
        //code
        "let in_objectPos: vec3<f32> = input.out_objectPos;" +
        //terrain type classification (terrestrial / gaseous)
        "let cls: f32 = uMyUniformData.planetScalars.z;" +
        "var planetBaseColor: vec3<f32>;" +
        "let isTerrestrial: bool = (cls < 0.5) || (cls > 1.5);" +      //0 = terrestrial, 2 = unknown
        //object-space direction and its screen derivatives
        "let objectNormal: vec3<f32> = normalize(in_objectPos);" +
        "let objectDx: vec3<f32> = dpdx(objectNormal);" +
        "let objectDy: vec3<f32> = dpdy(objectNormal);" +
        "var normalForLighting: vec3<f32> = normalize(input.out_transformedNormals);" +
        "var emission: vec3<f32> = vec3<f32>(0.0);" +
        "var roughness: f32 = 1.0;" +
        "var f0: f32 = 0.0;" +
        "if (isTerrestrial)" +
        "{" +
            "let surface: Surface = terrainSurface(objectNormal, objectDx, objectDy);" +
            "planetBaseColor = surface.albedo;" +
            "emission = surface.emission;" +
            "f0 = surface.f0;" +
            //transform to eye space (normalMatrix = mat3(transpose(inverse(viewMatrix * modelMatrix))), from the CPU)
            "let normalMatrix: mat3x3<f32> = mat3x3<f32>(uMyUniformData.normalMatrix[0].xyz, uMyUniformData.normalMatrix[1].xyz, uMyUniformData.normalMatrix[2].xyz);" +
            "normalForLighting = normalize(normalMatrix * surface.normal);" +
            //specular anti-aliasing: where the normal changes a lot between pixels, the surface counts as rougher
            "let Nx: vec3<f32> = dpdx(surface.normal);" +
            "let Ny: vec3<f32> = dpdy(surface.normal);" +
            "let extraRoughness: f32 = min(0.5 * (dot(Nx, Nx) + dot(Ny, Ny)), 0.18);" +
            "roughness = clamp(pow(surface.roughness, 4.0) + extraRoughness, 0.0001, 1.0);" +
        "}" +
        "else" +
        "{" +
            //gaseous planet with multi-band shading
            "let normal: vec3<f32> = normalize(in_objectPos);" +
            "let samplePos: vec3<f32> = in_objectPos" +
                                     " + seedOffset(uMyUniformData.planetScalars.y);" +
            "let bandCount: f32 = uMyUniformData.gasBandColorA.w;" +
            "let turbulence: f32 = uMyUniformData.gasBandColorB.w;" +
            "let seedF: f32 = uMyUniformData.planetScalars.y;" +
            //1. latitude warp -- low frequency, broad waves
            "let warp: f32 = fbm3(samplePos * 1.5, normal, 4, 1.0) * turbulence * 0.1;" +
            "let warpedLat: f32 = normal.y + warp;" +
            //2. main band sine
            "let mainBand: f32 = sin(warpedLat * bandCount * 3.14159);" +
            //3. sub-band sine, attenuated amplitude
            "let subBand: f32 = sin(warpedLat * bandCount * 1.5 * 3.14159);" +
            "let subAmp: f32 = 0.20 - 0.12 * turbulence;" +
            //4. storm noise (high amplitude, turbulence-driven)
            "let storm: f32 = fbm3(samplePos * 5.0, normal, 3, 1.0) * turbulence * 1.7;" +
            //combined band signal
            "let band: f32 = mainBand + subBand * subAmp + storm;" +
            //soft band edge
            "let bandT: f32 = smoothstep(-0.4, 0.4, band * 0.85);" +
            "var baseColor: vec3<f32> = mix(uMyUniformData.gasBandColorA.rgb," +
                                           "uMyUniformData.gasBandColorB.rgb," +
                                           "bandT);" +
            //5. smooth latitude-dependent brightness variation (continuous 1D noise along latitude).
            //   seedSm = mod(seed, 1000) keeps sin() arguments in their well-conditioned range.
            //   GLSL mod(x, y) = x - y * floor(x / y)
            "let seedSm: f32 = seedF - 1000.0 * floor(seedF / 1000.0);" +
            "let bright: f32 = snoise(vec2<f32>(seedSm * 0.17 + 31.0," +
                                               "normal.y * bandCount + seedSm * 0.11));" +
            "baseColor *= (1.0 + 0.27 * bright);" +     //multiplier in [0.82, 1.18]
            "planetBaseColor = baseColor;" +
        "}" +
        "var finalColor: vec3<f32>;" +
        "if (uMyUniformData.lKeyPressed == 1u)" +
        "{" +
            "let N: vec3<f32> = normalForLighting;" +
            "let L: vec3<f32> = normalize(input.out_lightDirection);" +
            "let V: vec3<f32> = normalize(input.out_viewerVector);" +
            "let ambient: vec3<f32> = uMyUniformData.lightAmbient.rgb * planetBaseColor;" +
            "let diffuse: vec3<f32> = uMyUniformData.lightDiffuse.rgb * planetBaseColor" +
                                   " * max(dot(L, N), 0.0);" +
            "finalColor = ambient + diffuse;" +
            //GGX specular of solid planets (gas giants have none)
            "if (isTerrestrial)" +
            "{" +
                "let H: vec3<f32> = normalize(V + L);" +
                "let NdotL: f32 = max(dot(N, L), 0.0);" +
                "let NdotV: f32 = max(dot(N, V), 0.001);" +
                "let fresnel: f32 = f0 + (1.0 - f0) * pow(1.0 - clamp(dot(V, H), 0.0, 1.0), 5.0);" +
                "let specular: f32 = PI * distributionGGX(max(dot(N, H), 0.0), roughness) * visibilitySmith(NdotL, NdotV, roughness) * fresnel * NdotL;" +
                "finalColor += uMyUniformData.lightSpecular.rgb * specular + emission;" +
            "}" +
        "}" +
        "else" +
        "{" +
            "finalColor = planetBaseColor;" +
        "}" +
        "return vec4<f32>(finalColor, 1.0);" +
    "}";

    // Create fragment shader module (type = GPUShaderModule)
    const shaderModule_fragmentShader_planet = createShaderModule(fragmentShaderSourceCode_planet);

    // -------------------- ATMOSPHERE: Shaders --------------------
    // Vertex Shader source code in wgsl (port of atmosphere.vert)
    // Atmospheric scattering shell: the planet's sphere mesh scaled up by (1 + thickness) in object space
    // so the shell sits just outside the planet surface. Drawn with depth less-equal and depth write off,
    // so it composites over the planet without z-fighting.
    const vertexShaderSourceCode_atmosphere =
    shaderSourceCode_myUniformData +
    "struct VertexOutput" +
    "{" +
        "@builtin(position) position: vec4<f32>," +
        "@location(0) out_eyePos: vec3<f32>," +
        "@location(1) out_eyeNormal: vec3<f32>," +
        "@location(2) out_lightDir: vec3<f32>," +
        "@location(3) out_objectPos: vec3<f32>," +     //for object-space cloud noise
    "};" +
    "@group(0) @binding(0) var<uniform>uMyUniformData: MyUniformData;" +
    "@vertex fn main(@location(0) vPosition: vec4<f32>, @location(1) vNormal: vec3<f32>) -> VertexOutput" +
    "{" +
        //code
        "var output: VertexOutput;" +
        //thickness_rel ranges roughly 0.05..0.12, so a small multiplier keeps the shell realistic.
        //Clamped so thin atmospheres still get a visible ring and thick ones don't balloon out.
        "let thickness: f32 = uMyUniformData.atmosphereParams.x;" +
        "let scale: f32 = 1.0 + clamp(thickness * 0.6, 0.015, 0.05);" +
        "let scaled: vec4<f32> = vec4<f32>(vPosition.xyz * scale, 1.0);" +
        "let mv: mat4x4<f32> = uMyUniformData.viewMatrix * uMyUniformData.modelMatrix;" +
        //GLSL: mat3(transpose(inverse(mv))). Same matrix as the planet's normalMatrix (computed on the CPU);
        //valid for the scaled shell as the scale is uniform (the shader normalizes the normal anyway).
        "let normalMat: mat3x3<f32> = mat3x3<f32>(uMyUniformData.normalMatrix[0].xyz, uMyUniformData.normalMatrix[1].xyz, uMyUniformData.normalMatrix[2].xyz);" +
        "let eyePos: vec4<f32> = mv * scaled;" +
        "output.out_eyePos = eyePos.xyz;" +
        "output.out_eyeNormal = normalMat * vNormal;" +
        "output.out_lightDir = uMyUniformData.lightPosition.xyz - eyePos.xyz;" +
        //unit-sphere object-space position: the cloud field is sampled here so clouds stay locked to the
        //planet's reference frame (and rotate with its spin via modelMatrix), like the surface noise
        "output.out_objectPos = vPosition.xyz;" +
        "output.position = uMyUniformData.projectionMatrix * eyePos;" +
        "return output;" +
    "}";

    // Create vertex shader module (type = GPUShaderModule)
    const shaderModule_vertexShader_atmosphere = createShaderModule(vertexShaderSourceCode_atmosphere);

    // Fragment Shader source code in wgsl (port of atmosphere.frag)
    // One shell carries two effects, composited with premultiplied alpha
    // (pipeline blend: out = src.rgb + dst.rgb * (1 - src.a)):
    //   1. Clouds (occluding): object-space fBm thresholded by coverage, faded by opacity, lit by the star
    //      (day / night via N.L) with a reflectivity-scaled sheen. Emitted premultiplied.
    //   2. Scattering glow (additive): Fresnel limb glow added into rgb without contributing to alpha.
    // Note: this fbm2 differs from the planet's (6 octaves max, freq *= 2.0, amp *= 0.5, no octave clamp).
    const fragmentShaderSourceCode_atmosphere =
    shaderSourceCode_myUniformData +
    "struct VertexOutput" +
    "{" +
        "@builtin(position) position: vec4<f32>," +
        "@location(0) out_eyePos: vec3<f32>," +
        "@location(1) out_eyeNormal: vec3<f32>," +
        "@location(2) out_lightDir: vec3<f32>," +
        "@location(3) out_objectPos: vec3<f32>," +
    "};" +
    "@group(0) @binding(0) var<uniform>uMyUniformData: MyUniformData;" +
    //2D simplex noise + triplanar fBm (same construction as the planet shader) so the cloud field is seam-free.
    //WGSL has no function overloading, hence mod289(vec3) / mod289(vec2) become mod289_vec3 / mod289_vec2
    "fn mod289_vec3(x: vec3<f32>) -> vec3<f32> { return x - floor(x * (1.0 / 289.0)) * 289.0; }" +
    "fn mod289_vec2(x: vec2<f32>) -> vec2<f32> { return x - floor(x * (1.0 / 289.0)) * 289.0; }" +
    "fn permute(x: vec3<f32>) -> vec3<f32> { return mod289_vec3(((x * 34.0) + 1.0) * x); }" +
    "fn snoise(v: vec2<f32>) -> f32" +
    "{" +
        "const C: vec4<f32> = vec4<f32>(0.211324865405187," +
                                       "0.366025403784439," +
                                      "-0.577350269189626," +
                                       "0.024390243902439);" +
        "var i: vec2<f32> = floor(v + dot(v, C.yy));" +
        "let x0: vec2<f32> = v - i + dot(i, C.xx);" +
        //GLSL: (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0)
        "let i1: vec2<f32> = select(vec2<f32>(0.0, 1.0), vec2<f32>(1.0, 0.0), x0.x > x0.y);" +
        "let x1: vec2<f32> = x0.xy + C.xx - i1;" +
        "let x2: vec2<f32> = x0.xy + C.zz;" +
        "i = mod289_vec2(i);" +
        "let p: vec3<f32> = permute(permute(i.y + vec3<f32>(0.0, i1.y, 1.0))" +
                                 " + i.x + vec3<f32>(0.0, i1.x, 1.0));" +
        "var m: vec3<f32> = max(0.5 - vec3<f32>(dot(x0, x0), dot(x1, x1), dot(x2, x2)), vec3<f32>(0.0));" +
        "m = m * m;" +
        "m = m * m;" +
        "let x: vec3<f32> = 2.0 * fract(p * C.www) - 1.0;" +
        "let h: vec3<f32> = abs(x) - 0.5;" +
        "let ox: vec3<f32> = floor(x + 0.5);" +
        "let a0: vec3<f32> = x - ox;" +
        "m *= 1.79284291400159 - 0.85373472095314 * (a0 * a0 + h * h);" +
        //GLSL assigns g.x and g.yz separately; WGSL has no swizzle assignment, hence one constructor
        "let g: vec3<f32> = vec3<f32>(a0.x * x0.x + h.x * x0.y," +
                                     "a0.yz * vec2<f32>(x1.x, x2.x) + h.yz * vec2<f32>(x1.y, x2.y));" +
        "return 130.0 * dot(m, g);" +
    "}" +
    "fn fbm2(p: vec2<f32>, octaves: i32, baseFreq: f32) -> f32" +
    "{" +
        "var total: f32 = 0.0;" +
        "var amp: f32 = 1.0;" +
        "var freq: f32 = baseFreq;" +
        "var norm: f32 = 0.0;" +
        "for (var i: i32 = 0; i < 6; i++)" +
        "{" +
            "if (i >= octaves)" +
            "{" +
                "break;" +
            "}" +
            "total += amp * snoise(p * freq);" +
            "norm += amp;" +
            "freq *= 2.0;" +
            "amp *= 0.5;" +
        "}" +
        "return total / max(norm, 1e-6);" +
    "}" +
    "fn fbm3(pos: vec3<f32>, nrm: vec3<f32>, octaves: i32, baseFreq: f32) -> f32" +
    "{" +
        "var w: vec3<f32> = abs(nrm);" +
        "w /= max(w.x + w.y + w.z, 1e-6);" +
        "let nyz: f32 = fbm2(pos.yz, octaves, baseFreq);" +
        "let nxz: f32 = fbm2(pos.xz, octaves, baseFreq);" +
        "let nxy: f32 = fbm2(pos.xy, octaves, baseFreq);" +
        "return nyz * w.x + nxz * w.y + nxy * w.z;" +
    "}" +
    "fn seedOffset(seed: f32) -> vec3<f32>" +
    "{" +
        "return vec3<f32>(" +
            "fract(seed * 0.00012347) * 100.0," +
            "fract(seed * 0.00056789) * 100.0," +
            "fract(seed * 0.00098765) * 100.0" +
        ");" +
    "}" +
    "@fragment fn main(input: VertexOutput) -> @location(0) vec4<f32>" +
    "{" +
        //code
        //no atmosphere -> no shell at all (the estimator also forces coverage 0 here).
        //cloudParams.z is the runtime 'C' toggle (1 = shell on, 0 = off).
        "if (uMyUniformData.atmosphereColor.w < 0.5 || uMyUniformData.cloudParams.z < 0.5)" +
        "{" +
            "discard;" +
        "}" +
        "let N: vec3<f32> = normalize(input.out_eyeNormal);" +
        "let V: vec3<f32> = normalize(-input.out_eyePos);" +
        "let L: vec3<f32> = normalize(input.out_lightDir);" +
        "let NdotL: f32 = dot(N, L);" +
        "let sunFac: f32 = smoothstep(-0.35, 0.45, NdotL);" +      //day-side mask
        //(1) scattering glow (additive)
        "let NdotV: f32 = max(dot(N, V), 0.0);" +
        "let fres: f32 = pow(1.0 - NdotV, 2.5);" +                 //sharp limb ring
        "let density: f32 = uMyUniformData.atmosphereParams.y;" +
        "let thickness: f32 = uMyUniformData.atmosphereParams.x;" +
        "let atmCol: vec3<f32> = uMyUniformData.atmosphereColor.rgb;" +
        "let glow: f32 = fres * sunFac * density * (1.0 + thickness * 6.0) * 0.3;" +
        "let glowRGB: vec3<f32> = atmCol * glow;" +
        //(2) clouds (occluding, lit, premultiplied)
        "let coverage: f32 = uMyUniformData.cloudColor.w;" +
        "var cloudAlpha: f32 = 0.0;" +
        "var cloudPremul: vec3<f32> = vec3<f32>(0.0);" +
        "if (coverage > 0.001)" +
        "{" +
            "let opacity: f32 = uMyUniformData.cloudParams.x;" +
            "let reflectivity: f32 = uMyUniformData.cloudParams.y;" +
            "let cloudTint: vec3<f32> = uMyUniformData.cloudColor.rgb;" +
            //object-space cloud field; slow longitudinal drift over time so the clouds aren't frozen to the surface
            "let nrm: vec3<f32> = normalize(input.out_objectPos);" +
            "var sp: vec3<f32> = input.out_objectPos + seedOffset(uMyUniformData.planetScalars.y);" +
            "sp += vec3<f32>(uMyUniformData.timeSeconds * 0.01, 0.0, 0.0);" +
            "let n: f32 = fbm3(sp * 3.0, nrm, 5, 1.0);" +
            "let n01: f32 = 0.5 + 0.5 * n;" +                      //-> [0,1]
            //threshold by coverage; higher coverage -> lower threshold -> more cloud
            "let thr: f32 = 1.0 - coverage;" +
            "cloudAlpha = smoothstep(thr - 0.15, thr + 0.15, n01) * opacity * 0.6;" +
            //lighting: diffuse day / night + reflectivity-scaled specular sheen
            "let diff: f32 = max(NdotL, 0.0);" +
            "let R: vec3<f32> = reflect(-L, N);" +
            "let spec: f32 = pow(max(dot(R, V), 0.0), 32.0) * reflectivity * sunFac;" +
            //sheen tinted by the cloud's own colour, plus a faint white glint for the brightest specular core
            "let cloudLit: vec3<f32> = cloudTint * (0.88 * diff)" +     //diffuse
                                    " + cloudTint * spec" +             //hue-preserving sheen
                                    " + vec3<f32>(spec * spec * 0.25);" +   //tiny white glint core
            "cloudPremul = cloudLit * cloudAlpha;" +               //premultiply
        "}" +
        //premultiplied output: clouds occlude (alpha), glow adds on top
        "return vec4<f32>(cloudPremul + glowRGB, cloudAlpha);" +
    "}";

    // Create fragment shader module (type = GPUShaderModule)
    const shaderModule_fragmentShader_atmosphere = createShaderModule(fragmentShaderSourceCode_atmosphere);

    // -------------------- STAR: Shaders --------------------
    // Vertex Shader source code in wgsl (port of star.vert)
    // Reuses the planet's sphere mesh, placed and scaled by starModelMatrix (built in updateUniformBuffer
    // from the star's world position and visual radius). No lighting vectors: the star is purely emissive.
    const vertexShaderSourceCode_star =
    shaderSourceCode_myUniformData +
    "struct VertexOutput" +
    "{" +
        "@builtin(position) position: vec4<f32>," +
    "};" +
    "@group(0) @binding(0) var<uniform>uMyUniformData: MyUniformData;" +
    "@vertex fn main(@location(0) vPosition: vec4<f32>) -> VertexOutput" +
    "{" +
        //code
        "var output: VertexOutput;" +
        "output.position = uMyUniformData.projectionMatrix" +
                        " * uMyUniformData.viewMatrix" +
                        " * uMyUniformData.starModelMatrix" +
                        " * vPosition;" +
        "return output;" +
    "}";

    // Create vertex shader module (type = GPUShaderModule)
    const shaderModule_vertexShader_star = createShaderModule(vertexShaderSourceCode_star);

    // Fragment Shader source code in wgsl (port of star.frag)
    // Emissive flat colour (starColor.rgb), no lighting, no noise. Drawn opaque with depth write.
    const fragmentShaderSourceCode_star =
    shaderSourceCode_myUniformData +
    "@group(0) @binding(0) var<uniform>uMyUniformData: MyUniformData;" +
    "@fragment fn main() -> @location(0) vec4<f32>" +
    "{" +
        //code
        "return vec4<f32>(uMyUniformData.starColor.rgb, 1.0);" +
    "}";

    // Create fragment shader module (type = GPUShaderModule)
    const shaderModule_fragmentShader_star = createShaderModule(fragmentShaderSourceCode_star);

    // -------------------- STAR GLOW: Shaders --------------------
    // Vertex Shader source code in wgsl (port of starGlow.vert)
    // Fake additive bloom: the sphere mesh scaled up by GLOW_FACTOR around the star's own transform.
    // Emits eye-space position + normal so the fragment shader can fade the halo out toward its silhouette.
    const vertexShaderSourceCode_starGlow =
    shaderSourceCode_myUniformData +
    "struct VertexOutput" +
    "{" +
        "@builtin(position) position: vec4<f32>," +
        "@location(0) out_eyePos: vec3<f32>," +
        "@location(1) out_eyeNormal: vec3<f32>," +
    "};" +
    "@group(0) @binding(0) var<uniform>uMyUniformData: MyUniformData;" +
    //how much larger than the star the glow sphere is
    "const GLOW_FACTOR: f32 = 1.5;" +
    "@vertex fn main(@location(0) vPosition: vec4<f32>, @location(1) vNormal: vec3<f32>) -> VertexOutput" +
    "{" +
        //code
        "var output: VertexOutput;" +
        //enlarge the sphere around the star's own transform
        "let scaledPos: vec4<f32> = vec4<f32>(vPosition.xyz * GLOW_FACTOR, 1.0);" +
        "let mv: mat4x4<f32> = uMyUniformData.viewMatrix * uMyUniformData.starModelMatrix;" +
        //GLSL: mat3(transpose(inverse(mv))), computed on the CPU as starNormalMatrix
        "let normalMat: mat3x3<f32> = mat3x3<f32>(uMyUniformData.starNormalMatrix[0].xyz, uMyUniformData.starNormalMatrix[1].xyz, uMyUniformData.starNormalMatrix[2].xyz);" +
        "let eyePos: vec4<f32> = mv * scaledPos;" +
        "output.out_eyePos = eyePos.xyz;" +
        "output.out_eyeNormal = normalMat * vNormal;" +     //vNormal == position on unit sphere
        "output.position = uMyUniformData.projectionMatrix * eyePos;" +
        "return output;" +
    "}";

    // Create vertex shader module (type = GPUShaderModule)
    const shaderModule_vertexShader_starGlow = createShaderModule(vertexShaderSourceCode_starGlow);

    // Fragment Shader source code in wgsl (port of starGlow.frag)
    // Soft additive glow: brightest where the enlarged sphere faces the camera, zero at its silhouette.
    //   facing = max(dot(N, V), 0)
    //   intensity = pow(facing, GLOW_FALLOFF) * GLOW_BOOST
    const fragmentShaderSourceCode_starGlow =
    shaderSourceCode_myUniformData +
    "struct VertexOutput" +
    "{" +
        "@builtin(position) position: vec4<f32>," +
        "@location(0) out_eyePos: vec3<f32>," +
        "@location(1) out_eyeNormal: vec3<f32>," +
    "};" +
    "@group(0) @binding(0) var<uniform>uMyUniformData: MyUniformData;" +
    //higher GLOW_FALLOFF = tighter glow hugging the star; GLOW_BOOST = overall brightness of the halo
    "const GLOW_FALLOFF: f32 = 2.0;" +
    "const GLOW_BOOST: f32 = 2.0;" +
    "@fragment fn main(input: VertexOutput) -> @location(0) vec4<f32>" +
    "{" +
        //code
        "let N: vec3<f32> = normalize(input.out_eyeNormal);" +
        "let V: vec3<f32> = normalize(-input.out_eyePos);" +
        "let facing: f32 = max(dot(N, V), 0.0);" +
        "let intensity: f32 = pow(facing, GLOW_FALLOFF) * GLOW_BOOST;" +
        "return vec4<f32>(uMyUniformData.starColor.rgb * intensity, 1.0);" +
    "}";

    // Create fragment shader module (type = GPUShaderModule)
    const shaderModule_fragmentShader_starGlow = createShaderModule(fragmentShaderSourceCode_starGlow);

    // -------------------- TEXT: Shaders --------------------
    // Vertex Shader source code in wgsl (port of text.vert)
    // HUD text. Positions are pre-baked into NDC on the CPU by updateTextGeometry(), so this is a
    // pure pass-through; no uniform buffer is needed.
    const vertexShaderSourceCode_text =
    "struct VertexOutput" +
    "{" +
        "@builtin(position) position: vec4<f32>," +
        "@location(0) outUV: vec2<f32>," +
    "};" +
    "@vertex fn main(@location(0) inPos: vec2<f32>, @location(1) inUV: vec2<f32>) -> VertexOutput" +
    "{" +
        //code
        "var output: VertexOutput;" +
        "output.position = vec4<f32>(inPos, 0.0, 1.0);" +     //inPos is already in NDC
        "output.outUV = inUV;" +
        "return output;" +
    "}";

    // Create vertex shader module (type = GPUShaderModule)
    const shaderModule_vertexShader_text = createShaderModule(vertexShaderSourceCode_text);

    // Fragment Shader source code in wgsl (port of text.frag)
    // Samples the glyph atlas and uses its alpha as the text mask. The atlas is RGB = white, A = coverage,
    // so the output is white with that alpha and the pipeline's alpha blend composites it over the scene.
    // (GLSL combined sampler2D uAtlas at binding 1 -> separate texture (binding 0) and sampler (binding 1))
    const fragmentShaderSourceCode_text =
    "struct VertexOutput" +
    "{" +
        "@builtin(position) position: vec4<f32>," +
        "@location(0) outUV: vec2<f32>," +
    "};" +
    "@group(0) @binding(0) var uAtlas: texture_2d<f32>;" +
    "@group(0) @binding(1) var uAtlasSampler: sampler;" +
    "@fragment fn main(input: VertexOutput) -> @location(0) vec4<f32>" +
    "{" +
        //code
        "let a: f32 = textureSample(uAtlas, uAtlasSampler, input.outUV).a;" +
        "return vec4<f32>(vec3<f32>(1.0), a);" +     //white text
    "}";

    // Create fragment shader module (type = GPUShaderModule)
    const shaderModule_fragmentShader_text = createShaderModule(fragmentShaderSourceCode_text);

    // -------------------- POST: Shaders --------------------
    // Vertex Shader: one triangle covering the screen, no vertex buffers
    const vertexShaderSourceCode_post =
    "@vertex fn main(@builtin(vertex_index) vertexIndex: u32) -> @builtin(position) vec4<f32>" +
    "{" +
        //code
        "var positions: array<vec2<f32>, 3> = array<vec2<f32>, 3>(" +
            "vec2<f32>(-1.0, -1.0)," +
            "vec2<f32>( 3.0, -1.0)," +
            "vec2<f32>(-1.0,  3.0)" +
        ");" +
        "return vec4<f32>(positions[vertexIndex], 0.0, 1.0);" +
    "}";

    const shaderModule_vertexShader_post = createShaderModule(vertexShaderSourceCode_post);

    // Fragment Shader: exposure, ACES filmic tone curve, sRGB encoding, dither.
    // An "-srgb" canvas format encodes on write, so the shader then hands it linear values.
    const bCanvasEncodesSRGB = canvasFormat.endsWith("-srgb");
    const fragmentShaderSourceCode_post =
    "@group(0) @binding(0) var uSceneColor: texture_2d<f32>;" +
    "const EXPOSURE: f32 = " + Math.pow(2.0, EXPOSURE_EV).toFixed(8) + ";" +
    //ACES filmic fit by Krzysztof Narkowicz
    "fn toneMap(x: vec3<f32>) -> vec3<f32>" +
    "{" +
        "return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3<f32>(0.0), vec3<f32>(1.0));" +
    "}" +
    "fn encodeSRGB(c: vec3<f32>) -> vec3<f32>" +
    "{" +
        "return select(1.055 * pow(c, vec3<f32>(1.0 / 2.4)) - 0.055, 12.92 * c, c <= vec3<f32>(0.0031308));" +
    "}" +
    "fn decodeSRGB(c: vec3<f32>) -> vec3<f32>" +
    "{" +
        "return select(pow((c + 0.055) / 1.055, vec3<f32>(2.4)), c / 12.92, c <= vec3<f32>(0.04045));" +
    "}" +
    "@fragment fn main(@builtin(position) position: vec4<f32>) -> @location(0) vec4<f32>" +
    "{" +
        //code
        "let scene: vec3<f32> = textureLoad(uSceneColor, vec2<i32>(position.xy), 0).rgb;" +
        "let encoded: vec3<f32> = encodeSRGB(toneMap(scene * EXPOSURE));" +
        //interleaved gradient noise, half an 8 bit step either way, against banding in smooth gradients
        "let dither: f32 = fract(52.9829189 * fract(dot(position.xy, vec2<f32>(0.06711056, 0.00583715)))) - 0.5;" +
        "let color: vec3<f32> = clamp(encoded + vec3<f32>(dither / 255.0), vec3<f32>(0.0), vec3<f32>(1.0));" +
        (bCanvasEncodesSRGB ? "return vec4<f32>(decodeSRGB(color), 1.0);" : "return vec4<f32>(color, 1.0);") +
    "}";

    const shaderModule_fragmentShader_post = createShaderModule(fragmentShaderSourceCode_post);

    // -------------------- SPHERE: Mesh, Position Buffer, Normal Buffer, Index Buffer --------------------
    // Generate sphere mesh (radius 0.5 matches the mesh of Sphere.dll used by the Vulkan renderer)
    const sphere = makeIndexedSphere(0.5, SPHERE_SLICES, SPHERE_STACKS);
    numIndices_sphere = sphere.indices.length;

    // queue.writeBuffer() needs a byte size which is a multiple of 4; the index count of the sphere is even
    const sphere_vertex_position = sphere.positions;
    const sphere_vertex_normal = sphere.normals;
    const sphere_element_index = sphere.indices;

    //position buffer for sphere
    buffer_position_sphere = createVertexBuffer(sphere_vertex_position, GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST);

    //normal buffer for sphere
    buffer_normal_sphere = createVertexBuffer(sphere_vertex_normal, GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST);

    //index buffer for sphere
    buffer_index_sphere = createIndexBuffer(sphere_element_index, GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST);

    // -------------------- MyUniformData: Bind Group Layout, Uniform Buffer, Bind Group --------------------
    //size of the struct built from MY_UNIFORM_FIELDS
    const myUniformDataSize = myUniformLayout.size;

    //bind group layout entry (type = GPUBindGroupLayoutEntry)
    //MyUniformData is used by both vertex and fragment shaders
    const bindGroupLayout_myUniformData = createBindGroupLayoutForUniform(0, GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT | GPUShaderStage.COMPUTE, "uniform");

    //MyUniformData uniform buffer
    buffer_myUniformData = createUniformBuffer(myUniformDataSize, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);

    //create Bind group for MyUniformData
    bindingGroup_myUniformData = createBindGroupUniform(buffer_myUniformData, 0, myUniformDataSize, 0, bindGroupLayout_myUniformData);

    // -------------------- Pipeline Layout (shared by all pipelines, as vkPipelineLayout) --------------------
    // create pipeline layout descriptor (type = GPUPipelineLayoutDescriptor)
    const pipelineLayoutDescriptor =
    {
        bindGroupLayouts: [bindGroupLayout_myUniformData]
    };

    //create pipeline layout (type = GPUPipelineLayout)
    const pipelineLayout = device.createPipelineLayout(pipelineLayoutDescriptor);
    if (pipelineLayout == null)
    {
        console.log("pipelineLayout creation failed!!\n");
        throw Error("pipelineLayout creation failed!!");
    }
    else
    {
        console.log("pipelineLayout created!!\n");
    }

    // ---------- create gpu vertex attributes ----------
    // position
    const positionVertexAttribute =
    {
        shaderLocation: 0,  //matches with location(0) in vertex shader
        offset: 0,
        format: "float32x3"     //x, y, z (w is filled with 1.0 for vec4<f32> in vertex shader)
    };
    // normal
    const normalVertexAttribute =
    {
        shaderLocation: 1,  //matches with location(1) in vertex shader
        offset: 0,
        format: "float32x3"
    };

    // ---------- create gpu vertex buffer layouts ----------
    // position
    const positionVertexBufferLayout =
    {
        attributes: [positionVertexAttribute],
        arrayStride: 4 * 3,
        stepMode: "vertex",     //jump vertex by vertex
    };
    // normal
    const normalVertexBufferLayout =
    {
        attributes: [normalVertexAttribute],
        arrayStride: 4 * 3,
        stepMode: "vertex",     //jump vertex by vertex
    };

    // -------------------- TERRAIN: textures, bake pipelines, detail tiles --------------------
    const bindGroupLayout_terrain = createTerrainResources(bindGroupLayout_myUniformData);

    //the planet pipeline reads the baked terrain as group 1
    const pipelineLayout_planet = device.createPipelineLayout({ bindGroupLayouts: [bindGroupLayout_myUniformData, bindGroupLayout_terrain] });
    if (pipelineLayout_planet == null)
    {
        console.log("pipelineLayout_planet creation failed!!\n");
        throw Error("pipelineLayout_planet creation failed!!");
    }
    else
    {
        console.log("pipelineLayout_planet created!!\n");
    }

    // -------------------- SKYBOX: Pipeline --------------------
    // no vertex buffers (VERTEX_LAYOUT_NONE), cull none, no blend, depth test off (compare always) / write off
    render_pipeline_skybox = createRenderPipeline(pipelineLayout, shaderModule_vertexShader_skybox, shaderModule_fragmentShader_skybox, [], "none", null, false, "always", SCENE_COLOR_FORMAT, SCENE_SAMPLE_COUNT, true);

    // -------------------- PLANET: Pipeline --------------------
    // position + normal buffers (VERTEX_LAYOUT_SPHERE), cull back (the camera is always outside), no blend, depth less-equal / write on
    render_pipeline_planet = createRenderPipeline(pipelineLayout_planet, shaderModule_vertexShader_planet, shaderModule_fragmentShader_planet, [positionVertexBufferLayout, normalVertexBufferLayout], "back", null, true, "less-equal", SCENE_COLOR_FORMAT, SCENE_SAMPLE_COUNT, true);

    // -------------------- ATMOSPHERE: Pipeline --------------------
    // BLEND_MODE_PREMULTIPLIED: out = src.rgb + dst.rgb * (1 - src.a) (type = GPUBlendState)
    // lets one shell carry both occluding clouds (alpha hides the surface) and additive scattering glow
    const blendState_premultiplied =
    {
        color: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
        alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
    };
    // sphere buffers, cull back, premultiplied blend, depth less-equal / write off
    render_pipeline_atmosphere = createRenderPipeline(pipelineLayout, shaderModule_vertexShader_atmosphere, shaderModule_fragmentShader_atmosphere, [positionVertexBufferLayout, normalVertexBufferLayout], "back", blendState_premultiplied, false, "less-equal", SCENE_COLOR_FORMAT, SCENE_SAMPLE_COUNT, true);

    // -------------------- STAR: Pipeline --------------------
    // sphere buffers (star.vert only reads location 0), cull back, no blend, depth less-equal / write on
    render_pipeline_star = createRenderPipeline(pipelineLayout, shaderModule_vertexShader_star, shaderModule_fragmentShader_star, [positionVertexBufferLayout, normalVertexBufferLayout], "back", null, true, "less-equal", SCENE_COLOR_FORMAT, SCENE_SAMPLE_COUNT, true);

    // -------------------- STAR GLOW: Pipeline --------------------
    // BLEND_MODE_ADDITIVE: out = src.rgb + dst.rgb (type = GPUBlendState)
    const blendState_additive =
    {
        color: { srcFactor: "one", dstFactor: "one", operation: "add" },
        alpha: { srcFactor: "one", dstFactor: "zero", operation: "add" },
    };
    // sphere buffers, cull back, additive blend, depth less-equal / write off
    // (brightens the star and the sky, but is still occluded by the planet)
    render_pipeline_starGlow = createRenderPipeline(pipelineLayout, shaderModule_vertexShader_starGlow, shaderModule_fragmentShader_starGlow, [positionVertexBufferLayout, normalVertexBufferLayout], "back", blendState_additive, false, "less-equal", SCENE_COLOR_FORMAT, SCENE_SAMPLE_COUNT, true);

    // -------------------- TEXT: Font Atlas, Sampler, Bind Group --------------------
    // Bake the glyph atlas (fills g_glyphs / g_atlas*) and upload it into texture_fontAtlas
    createFontAtlas();

    // linear min / mag, clamp-to-edge for crisp, non-tiling glyphs (as the Vulkan text sampler)
    sampler_fontAtlas = createSampler("linear", "clamp-to-edge");

    // The text pipeline has its own bind group layout: binding 0 = atlas texture, binding 1 = sampler
    const bindGroupLayout_fontAtlas = createBindGroupLayoutForTexture(0, 1, GPUShaderStage.FRAGMENT);

    bindingGroup_fontAtlas = createBindGroupTexture(texture_fontAtlas, 0, sampler_fontAtlas, 1, bindGroupLayout_fontAtlas);

    // create pipeline layout descriptor for the text pipeline (type = GPUPipelineLayoutDescriptor)
    const pipelineLayoutDescriptor_text =
    {
        bindGroupLayouts: [bindGroupLayout_fontAtlas]
    };

    //create pipeline layout for the text pipeline (type = GPUPipelineLayout)
    const pipelineLayout_text = device.createPipelineLayout(pipelineLayoutDescriptor_text);
    if (pipelineLayout_text == null)
    {
        console.log("pipelineLayout_text creation failed!!\n");
        throw Error("pipelineLayout_text creation failed!!");
    }
    else
    {
        console.log("pipelineLayout_text created!!\n");
    }

    // -------------------- TEXT: Position Buffer, Texcoord Buffer --------------------
    // Fixed capacity of TEXT_MAX_VERTS vertices (zero filled = degenerate triangles),
    // rewritten every frame by updateTextGeometry()
    buffer_position_text = createVertexBuffer(new Float32Array(TEXT_MAX_VERTS * 2), GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST);
    buffer_texcoord_text = createVertexBuffer(new Float32Array(TEXT_MAX_VERTS * 2), GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST);

    // ---------- create gpu vertex attributes (text) ----------
    // position (NDC x, y)
    const positionVertexAttribute_text =
    {
        shaderLocation: 0,  //matches with location(0) in vertex shader
        offset: 0,
        format: "float32x2"
    };
    // texcoord (atlas u, v)
    const texcoordVertexAttribute_text =
    {
        shaderLocation: 1,  //matches with location(1) in vertex shader
        offset: 0,
        format: "float32x2"
    };

    // ---------- create gpu vertex buffer layouts (text) ----------
    // position
    const positionVertexBufferLayout_text =
    {
        attributes: [positionVertexAttribute_text],
        arrayStride: 4 * 2,
        stepMode: "vertex",     //jump vertex by vertex
    };
    // texcoord
    const texcoordVertexBufferLayout_text =
    {
        attributes: [texcoordVertexAttribute_text],
        arrayStride: 4 * 2,
        stepMode: "vertex",     //jump vertex by vertex
    };

    // -------------------- TEXT: Pipeline --------------------
    // BLEND_MODE_ALPHA: standard alpha blend, src.a over dst (type = GPUBlendState)
    const blendState_alpha =
    {
        color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha", operation: "add" },
        alpha: { srcFactor: "one", dstFactor: "zero", operation: "add" },
    };
    // position + texcoord buffers (VERTEX_LAYOUT_TEXT), cull none, alpha blend, depth test off (compare always) / write off
    render_pipeline_text = createRenderPipeline(pipelineLayout_text, shaderModule_vertexShader_text, shaderModule_fragmentShader_text, [positionVertexBufferLayout_text, texcoordVertexBufferLayout_text], "none", blendState_alpha, false, "always", canvasFormat, 1, false);

    // -------------------- POST: Bind Group Layout, Pipeline --------------------
    // The bind group refers to the resolved scene texture, hence resize() (re)creates it
    bindGroupLayout_post = createBindGroupLayoutForSceneTexture(0, GPUShaderStage.FRAGMENT);

    // create pipeline layout descriptor for the post pipeline (type = GPUPipelineLayoutDescriptor)
    const pipelineLayoutDescriptor_post =
    {
        bindGroupLayouts: [bindGroupLayout_post]
    };

    //create pipeline layout for the post pipeline (type = GPUPipelineLayout)
    const pipelineLayout_post = device.createPipelineLayout(pipelineLayoutDescriptor_post);
    if (pipelineLayout_post == null)
    {
        console.log("pipelineLayout_post creation failed!!\n");
        throw Error("pipelineLayout_post creation failed!!");
    }
    else
    {
        console.log("pipelineLayout_post created!!\n");
    }

    // no vertex buffers, cull none, no blend, single sample, no depth
    render_pipeline_post = createRenderPipeline(pipelineLayout_post, shaderModule_vertexShader_post, shaderModule_fragmentShader_post, [], "none", null, false, "always", canvasFormat, 1, false);

    // -------------------- GPU timing --------------------
    // 4 timestamps: start and end of the scene pass, start and end of the post pass
    if (device.features.has("timestamp-query") == true)
    {
        querySet_timing = createTimestampQuerySet(4);
        buffer_timingResolve = createTimingBuffer(4 * 8, GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC);
        buffer_timingRead = createTimingBuffer(4 * 8, GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ);
    }

    //initialize perspective projection matrix
    perspectiveProjectionMatrix = mat4.create();

    // Define clear color (black)
    clearColor = {r: 0.0, g: 0.0, b: 0.0, a: 1.0};
}

function createBindGroupLayoutForUniform(_bindingIndex, _shaderStageVisibility, _uniformType)
{
    //code
    const bindGroupLayoutEntry =
    {
        binding: _bindingIndex,     //this matches with the binding slot in the shaders
        visibility: _shaderStageVisibility,
        buffer: { type: _uniformType },
    };

    // create GPUBindGroupLayoutDescriptor
    const bindGroupLayoutDescriptor =
    {
        entries: [bindGroupLayoutEntry]
    };

    //create bind group layout (type = GPUBindGroupLayout)
    const bindGroupLayout = device.createBindGroupLayout(bindGroupLayoutDescriptor);
    if (bindGroupLayout == null)
    {
        console.log("createBindGroupLayoutForUniform: bindGroupLayout creation failed!!\n");
        throw Error("createBindGroupLayoutForUniform: bindGroupLayout creation failed!!");
    }
    else
    {
        console.log("createBindGroupLayoutForUniform: bindGroupLayout created!!\n");
    }

    return bindGroupLayout;
}

function createUniformBuffer(_uniformBufferSize, _uniformBufferUsage)
{
    //code
    // create buffer descriptor for uniform buffer (type = GPUBufferDescriptor)
    const bufferDescriptor =
    {
        size: _uniformBufferSize,
        usage: _uniformBufferUsage,
    };

    const buffer = device.createBuffer(bufferDescriptor);
    if (buffer == null)
    {
        console.log("createUniformBuffer: Uniform buffer creation failed!!\n");
        throw Error("createUniformBuffer: Uniform buffer creation failed!!");
    }
    else
    {
        console.log("createUniformBuffer: Uniform buffer created!!\n");
    }

    return buffer;
}

function createBindGroupUniform(_uniformBuffer, _uniformBufferOffset, _uniformBufferSize, _bindingIndex, _bindGroupLayout)
{
    //code
    // create buffer binding (GPUBufferBinding)
    const bufferBinding =
    {
        buffer: _uniformBuffer,
        offset: _uniformBufferOffset,
        size: _uniformBufferSize,
    };

    // create binding group entry
    const bindGroupEntry =
    {
        binding: _bindingIndex,
        resource: bufferBinding,
    };

    // create gpu bind group descriptor
    const bindGroupDescriptor =
    {
        entries: [bindGroupEntry],
        layout: _bindGroupLayout,
    };

    // create gpu bind group
    const bindGroup = device.createBindGroup(bindGroupDescriptor);
    if (bindGroup == null)
    {
        console.log("createBindGroupUniform: bindGroup creation failed!!\n");
        throw Error("createBindGroupUniform: bindGroup creation failed!!");
    }
    else
    {
        console.log("createBindGroupUniform: bindGroup created!!\n");
    }

    return bindGroup;
}

function createShaderModule(_shaderSourceCode)
{
    //code
    // Create shader module descriptor (type = GPUShaderModuleDescriptor)
    const shaderModuleDescriptor =
    {
        code: _shaderSourceCode
    };

    // (type = GPUShaderModule)
    const shaderModule = device.createShaderModule(shaderModuleDescriptor);
    if (shaderModule == null)
    {
        console.log("createShaderModule: shaderModule creation failed!!\n");
        throw Error("createShaderModule: shaderModule creation failed!!");
    }
    else
    {
        console.log("createShaderModule: shaderModule created!!\n");
    }

    return shaderModule;
}

// Parameterised like createPipeline() in Vk.cpp: pipelines differ in shader modules, vertex buffer layouts,
// cull mode, blend state, depth test / write and in the kind of renderpass they are drawn in.
// _vertexBufferLayouts: [] for no vertex buffers (skybox), [position, normal] for the sphere, [position, texcoord] for text
// _blendState: null for opaque (BLEND_MODE_NONE), otherwise a GPUBlendState
// _depthCompare: "always" when depth test is disabled, "less-equal" otherwise (as Vk.cpp)
// _colorFormat, _sampleCount: those of the color attachment of the renderpass
// _bDepthStencil: false for a renderpass without a depth attachment (_depthWriteEnabled / _depthCompare are then unused)
function createRenderPipeline(_pipelineLayout, _vertexShaderModule, _fragmentShaderModule, _vertexBufferLayouts, _cullMode, _blendState, _depthWriteEnabled, _depthCompare, _colorFormat, _sampleCount, _bDepthStencil)
{
    //code
    // create gpu vertex state
    const vertexShaderState =
    {
        module: _vertexShaderModule,
        entryPoint: "main",
        buffers: _vertexBufferLayouts
    };

    //gpu color target state (no blend member for opaque pipelines)
    const colorTargetState =
    {
        format: _colorFormat,
        blend: (_blendState != null) ? _blendState : undefined,
    };

    //create fragment shader state
    const fragmentShaderState =
    {
        module: _fragmentShaderModule,
        entryPoint: "main",
        targets: [colorTargetState]
    };

    // primitive state
    const primitiveState =
    {
        frontFace: "ccw",   //counter clockwise
        cullMode: _cullMode,
        topology: "triangle-list",
    };

    // Depth Stencil State
    const depthStencilState =
    {
        depthWriteEnabled: _depthWriteEnabled,
        depthCompare: _depthCompare,
        format: SCENE_DEPTH_FORMAT,
    };

    // Create PSO (GPURenderPipelineDescriptor)
    const pipelineDescriptor =
    {
        layout: _pipelineLayout,
        vertex: vertexShaderState,
        fragment: fragmentShaderState,
        primitive: primitiveState,
        multisample: { count: _sampleCount },
        depthStencil: (_bDepthStencil == true) ? depthStencilState : undefined,
    };

    //create pipeline (GPURenderPipeline)
    const renderPipeline = device.createRenderPipeline(pipelineDescriptor);
    if (renderPipeline == null)
    {
        console.log("createRenderPipeline: renderPipeline creation failed!!\n");
        throw Error("createRenderPipeline: renderPipeline creation failed!!");
    }
    else
    {
        console.log("createRenderPipeline: renderPipeline created!!\n");
    }

    return renderPipeline;
}

function createVertexBuffer(_vertexData, _vertexBufferUsage)
{
    //code
    // Create buffer descriptor (type = GPUBufferDescriptor)
    const bufferDescriptor =
    {
        size: _vertexData.byteLength,
        usage: _vertexBufferUsage,
    };

    const buffer = device.createBuffer(bufferDescriptor);
    if (buffer == null)
    {
        console.log("createVertexBuffer: Vertex buffer creation failed!!\n");
        throw Error("createVertexBuffer: Vertex buffer creation failed!!");
    }
    else
    {
        console.log("createVertexBuffer: Vertex buffer created!!\n");
    }

    //write vertex array data to the buffer
    queue.writeBuffer(buffer, 0, _vertexData, 0, _vertexData.length);
    console.log("createVertexBuffer: vertex data written to vertex buffer");

    return buffer;
}

function createIndexBuffer(_indexData, _indexBufferUsage)
{
    //code
    // Create buffer descriptor (type = GPUBufferDescriptor)
    // note: _indexData.byteLength must be a multiple of 4 for queue.writeBuffer()
    const bufferDescriptor =
    {
        size: _indexData.byteLength,
        usage: _indexBufferUsage,
    };

    const buffer = device.createBuffer(bufferDescriptor);
    if (buffer == null)
    {
        console.log("createIndexBuffer: Index buffer creation failed!!\n");
        throw Error("createIndexBuffer: Index buffer creation failed!!");
    }
    else
    {
        console.log("createIndexBuffer: Index buffer created!!\n");
    }

    //write index array data to the buffer
    queue.writeBuffer(buffer, 0, _indexData, 0, _indexData.length);
    console.log("createIndexBuffer: index data written to index buffer");

    return buffer;
}

// Port of createFontAtlas in Vk.cpp: bake a glyph atlas for the 95 printable ASCII chars (32..126)
// into a detached 2D canvas (in place of the GDI memory DC + DIB section), then upload it with createTexture().
// Glyphs are drawn white on a transparent background, so the uploaded RGBA8 atlas has RGB = white and
// A = glyph coverage, and the text shader samples .a as the mask.
// Glyphs are laid out on a fixed COLS x ROWS grid of equal cells. Each cell's UV rect and the glyph advance
// are recorded in g_glyphs[] for updateTextGeometry().
function createFontAtlas()
{
    //code
    //baked at the current pixel ratio so that the text stays sharp; a later ratio change only scales the quads
    g_atlasPixelRatio = getPixelRatio();
    const FONT_HEIGHT = Math.round(32 * g_atlasPixelRatio);
    const COLS = 16;
    const ROWS = 6;     //16 * 6 = 96 cells >= 95 glyphs

    // 1. Detached 2D canvas + font.
    // CreateFontA(-32, ...) asks for a 32 pixel em height; the CSS "32px" font size is the em height as well.
    const atlasCanvas = document.createElement("canvas");
    if (atlasCanvas == null)
    {
        console.log("createFontAtlas: atlasCanvas creation failed!!\n");
        throw Error("createFontAtlas: atlasCanvas creation failed!!");
    }
    else
    {
        console.log("createFontAtlas: atlasCanvas created!!\n");
    }

    const atlasContext = atlasCanvas.getContext("2d");
    if (atlasContext == null)
    {
        console.log("createFontAtlas: 2d context not found!!\n");
        throw Error("createFontAtlas: 2d context not found!!");
    }
    else
    {
        console.log("createFontAtlas: 2d context found!!\n");
    }

    const fontString = FONT_HEIGHT + "px Consolas, monospace";
    atlasContext.font = fontString;

    // 2. Cell size from the font's metrics (GDI: tmMaxCharWidth + 2 by tmHeight + 2).
    //    tmMaxCharWidth -> widest advance among the 95 glyphs (Consolas is monospace, so all are equal).
    //    tmHeight (= tmAscent + tmDescent) -> fontBoundingBoxAscent + fontBoundingBoxDescent,
    //    falling back to the tallest inked extents where fontBoundingBox* is not supported.
    let maxCharWidth = 0.0;
    let maxInkAscent = 0.0;
    let maxInkDescent = 0.0;
    for (let i = 0; i < 95; i++)
    {
        const charMetrics = atlasContext.measureText(String.fromCharCode(32 + i));
        maxCharWidth = Math.max(maxCharWidth, charMetrics.width);
        maxInkAscent = Math.max(maxInkAscent, charMetrics.actualBoundingBoxAscent);
        maxInkDescent = Math.max(maxInkDescent, charMetrics.actualBoundingBoxDescent);
    }

    const fontMetrics = atlasContext.measureText("M");
    let fontAscent = fontMetrics.fontBoundingBoxAscent;
    let fontDescent = fontMetrics.fontBoundingBoxDescent;
    if (fontAscent === undefined || fontDescent === undefined)
    {
        fontAscent = maxInkAscent;
        fontDescent = maxInkDescent;
    }

    const cellW = Math.ceil(maxCharWidth) + 2;
    const cellH = Math.ceil(fontAscent + fontDescent) + 2;
    const atlasW = COLS * cellW;
    const atlasH = ROWS * cellH;

    // 3. Size the canvas. Changing its size resets the context state (font included), so set it up afterwards.
    atlasCanvas.width = atlasW;
    atlasCanvas.height = atlasH;
    atlasContext.font = fontString;
    atlasContext.textAlign = "left";
    atlasContext.textBaseline = "alphabetic";
    atlasContext.fillStyle = "#FFFFFF";

    // 4. Clear to transparent, draw glyphs in white.
    //    GDI TextOut(x + 1, y + 1) puts the top of the character cell at y + 1, hence the baseline is
    //    at y + 1 + ascent.
    atlasContext.clearRect(0, 0, atlasW, atlasH);
    g_glyphs = [];
    for (let i = 0; i < 95; i++)
    {
        const c = String.fromCharCode(32 + i);
        const col = i % COLS;
        const row = Math.floor(i / COLS);
        const x = col * cellW;
        const y = row * cellH;

        atlasContext.fillText(c, x + 1, y + 1 + fontAscent);

        // GetCharWidth32A gives an integer advance in pixels
        const adv = Math.round(atlasContext.measureText(c).width);

        g_glyphs.push({
            u0: x / atlasW,
            v0: y / atlasH,
            u1: (x + cellW) / atlasW,
            v1: (y + cellH) / atlasH,
            advance: adv,
        });
    }

    // 5. Stash dims for the text layout step.
    g_atlasCellW = cellW;
    g_atlasCellH = cellH;
    g_atlasW = atlasW;
    g_atlasH = atlasH;
    console.log("createFontAtlas: atlas " + atlasW + "x" + atlasH + ", cell " + cellW + "x" + cellH +
                " (font ascent " + fontAscent.toFixed(2) + ", descent " + fontDescent.toFixed(2) +
                ", max advance " + maxCharWidth.toFixed(2) + ") baked!\n");

    // 6. Upload. copyExternalImageToTexture needs COPY_DST and RENDER_ATTACHMENT on the destination texture.
    // (the detached canvas is garbage collected when this function returns)
    texture_fontAtlas = createTexture(atlasCanvas, atlasW, atlasH, "rgba8unorm", GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT);
}

// Creates a 2D texture and fills it from an image source (canvas, ImageBitmap, ...) with
// queue.copyExternalImageToTexture. The source is copied as is: not flipped, alpha not premultiplied.
function createTexture(_imageSource, _textureWidth, _textureHeight, _textureFormat, _textureUsage)
{
    //code
    // Create texture descriptor (type = GPUTextureDescriptor)
    const textureDescriptor =
    {
        size: [_textureWidth, _textureHeight, 1],
        dimension: "2d",
        format: _textureFormat,
        usage: _textureUsage,
    };

    // (type = GPUTexture)
    const texture = device.createTexture(textureDescriptor);
    if (texture == null)
    {
        console.log("createTexture: texture creation failed!!\n");
        throw Error("createTexture: texture creation failed!!");
    }
    else
    {
        console.log("createTexture: texture created!!\n");
    }

    // copy source (type = GPUCopyExternalImageSourceInfo)
    const copyExternalImageSourceInfo =
    {
        source: _imageSource,
        flipY: false,       //row 0 of the canvas is row 0 of the texture (v = 0 at the top), as the top-down DIB
    };

    // copy destination (type = GPUCopyExternalImageDestInfo)
    const copyExternalImageDestInfo =
    {
        texture: texture,
        premultipliedAlpha: false,
    };

    //write image data to the texture
    queue.copyExternalImageToTexture(copyExternalImageSourceInfo, copyExternalImageDestInfo, [_textureWidth, _textureHeight]);
    console.log("createTexture: image data written to texture");

    return texture;
}

function createSampler(_filterMode, _addressMode)
{
    //code
    // Create sampler descriptor (type = GPUSamplerDescriptor)
    const samplerDescriptor =
    {
        magFilter: _filterMode,
        minFilter: _filterMode,
        mipmapFilter: _filterMode,
        addressModeU: _addressMode,
        addressModeV: _addressMode,
        addressModeW: _addressMode,
    };

    // (type = GPUSampler)
    const sampler = device.createSampler(samplerDescriptor);
    if (sampler == null)
    {
        console.log("createSampler: sampler creation failed!!\n");
        throw Error("createSampler: sampler creation failed!!");
    }
    else
    {
        console.log("createSampler: sampler created!!\n");
    }

    return sampler;
}

function createBindGroupLayoutForTexture(_textureBindingIndex, _samplerBindingIndex, _shaderStageVisibility)
{
    //code
    //bind group layout entry for the texture (type = GPUBindGroupLayoutEntry)
    const bindGroupLayoutEntry_texture =
    {
        binding: _textureBindingIndex,      //this matches with the binding slot in the shaders
        visibility: _shaderStageVisibility,
        texture: { sampleType: "float", viewDimension: "2d" },
    };

    //bind group layout entry for the sampler (type = GPUBindGroupLayoutEntry)
    const bindGroupLayoutEntry_sampler =
    {
        binding: _samplerBindingIndex,      //this matches with the binding slot in the shaders
        visibility: _shaderStageVisibility,
        sampler: { type: "filtering" },
    };

    // create GPUBindGroupLayoutDescriptor
    const bindGroupLayoutDescriptor =
    {
        entries: [bindGroupLayoutEntry_texture, bindGroupLayoutEntry_sampler]
    };

    //create bind group layout (type = GPUBindGroupLayout)
    const bindGroupLayout = device.createBindGroupLayout(bindGroupLayoutDescriptor);
    if (bindGroupLayout == null)
    {
        console.log("createBindGroupLayoutForTexture: bindGroupLayout creation failed!!\n");
        throw Error("createBindGroupLayoutForTexture: bindGroupLayout creation failed!!");
    }
    else
    {
        console.log("createBindGroupLayoutForTexture: bindGroupLayout created!!\n");
    }

    return bindGroupLayout;
}

function createBindGroupTexture(_texture, _textureBindingIndex, _sampler, _samplerBindingIndex, _bindGroupLayout)
{
    //code
    // create binding group entry for the texture (type = GPUBindGroupEntry)
    const bindGroupEntry_texture =
    {
        binding: _textureBindingIndex,
        resource: _texture.createView(),
    };

    // create binding group entry for the sampler (type = GPUBindGroupEntry)
    const bindGroupEntry_sampler =
    {
        binding: _samplerBindingIndex,
        resource: _sampler,
    };

    // create gpu bind group descriptor
    const bindGroupDescriptor =
    {
        entries: [bindGroupEntry_texture, bindGroupEntry_sampler],
        layout: _bindGroupLayout,
    };

    // create gpu bind group
    const bindGroup = device.createBindGroup(bindGroupDescriptor);
    if (bindGroup == null)
    {
        console.log("createBindGroupTexture: bindGroup creation failed!!\n");
        throw Error("createBindGroupTexture: bindGroup creation failed!!");
    }
    else
    {
        console.log("createBindGroupTexture: bindGroup created!!\n");
    }

    return bindGroup;
}

// Builds the WGSL struct _structName from _fields ([name, WGSL type] pairs) and the matching CPU side layout:
// offsets[name] in 4 byte elements (the index into a Float32Array / Uint32Array view) and size in bytes.
function createUniformLayout(_structName, _fields)
{
    //code
    //size and alignment of each type, in 4 byte elements
    const types =
    {
        "f32": { size: 1, align: 1 },
        "u32": { size: 1, align: 1 },
        "vec4<f32>": { size: 4, align: 4 },
        "mat4x4<f32>": { size: 16, align: 4 },
    };

    let shaderSourceCode = "struct " + _structName + "{";
    const offsets = {};
    let next = 0;
    for (let i = 0; i < _fields.length; i++)
    {
        const name = _fields[i][0];
        const type = types[_fields[i][1]];
        if (type == null)
        {
            console.log("createUniformLayout: unknown type of " + name + "!!\n");
            throw Error("createUniformLayout: unknown type of " + name + "!!");
        }
        next = Math.ceil(next / type.align) * type.align;
        offsets[name] = next;
        next += type.size;
        shaderSourceCode += name + ": " + _fields[i][1] + ",";
    }
    shaderSourceCode += "};";

    //the struct size is a multiple of its largest alignment (16 bytes)
    return { shaderSourceCode: shaderSourceCode, offsets: offsets, size: Math.ceil(next / 4) * 4 * 4 };
}

// A canvas sized texture to render into
function createRenderTargetTexture(_format, _sampleCount, _usage)
{
    //code
    // Create texture descriptor (type = GPUTextureDescriptor)
    const textureDescriptor =
    {
        size: [canvas.width, canvas.height, 1],
        dimension: "2d",
        format: _format,
        sampleCount: _sampleCount,
        usage: _usage,
    };

    // (type = GPUTexture)
    const texture = device.createTexture(textureDescriptor);
    if (texture == null)
    {
        console.log("createRenderTargetTexture: " + _format + " texture creation failed!!\n");
        throw Error("createRenderTargetTexture: " + _format + " texture creation failed!!");
    }
    else
    {
        console.log("createRenderTargetTexture: " + _format + " texture created!!\n");
    }

    return texture;
}

// (Re)creates the textures which follow the canvas size, and the bind group which refers to one of them
function createRenderTargets()
{
    //code
    destroyRenderTargets();

    texture_sceneColorMSAA = createRenderTargetTexture(SCENE_COLOR_FORMAT, SCENE_SAMPLE_COUNT, GPUTextureUsage.RENDER_ATTACHMENT);
    texture_sceneColor = createRenderTargetTexture(SCENE_COLOR_FORMAT, 1, GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING);
    depthTexture = createRenderTargetTexture(SCENE_DEPTH_FORMAT, SCENE_SAMPLE_COUNT, GPUTextureUsage.RENDER_ATTACHMENT);

    //not there yet when the window is resized before initialize()
    if (bindGroupLayout_post != null)
    {
        bindingGroup_post = createBindGroupSceneTexture(texture_sceneColor, 0, bindGroupLayout_post);
    }
}

function destroyRenderTargets()
{
    //code
    bindingGroup_post = null;

    if (depthTexture != null)
    {
        depthTexture.destroy();
        depthTexture = null;
    }

    if (texture_sceneColor != null)
    {
        texture_sceneColor.destroy();
        texture_sceneColor = null;
    }

    if (texture_sceneColorMSAA != null)
    {
        texture_sceneColorMSAA.destroy();
        texture_sceneColorMSAA = null;
    }
}

// Layout of one texture which is read with textureLoad(), hence without a sampler
function createBindGroupLayoutForSceneTexture(_bindingIndex, _shaderStageVisibility)
{
    //code
    //bind group layout entry for the texture (type = GPUBindGroupLayoutEntry)
    const bindGroupLayoutEntry =
    {
        binding: _bindingIndex,
        visibility: _shaderStageVisibility,
        texture: { sampleType: "unfilterable-float", viewDimension: "2d" },
    };

    // create GPUBindGroupLayoutDescriptor
    const bindGroupLayoutDescriptor =
    {
        entries: [bindGroupLayoutEntry]
    };

    //create bind group layout (type = GPUBindGroupLayout)
    const bindGroupLayout = device.createBindGroupLayout(bindGroupLayoutDescriptor);
    if (bindGroupLayout == null)
    {
        console.log("createBindGroupLayoutForSceneTexture: bindGroupLayout creation failed!!\n");
        throw Error("createBindGroupLayoutForSceneTexture: bindGroupLayout creation failed!!");
    }
    else
    {
        console.log("createBindGroupLayoutForSceneTexture: bindGroupLayout created!!\n");
    }

    return bindGroupLayout;
}

function createBindGroupSceneTexture(_texture, _bindingIndex, _bindGroupLayout)
{
    //code
    // create gpu bind group descriptor
    const bindGroupDescriptor =
    {
        entries: [{ binding: _bindingIndex, resource: _texture.createView() }],
        layout: _bindGroupLayout,
    };

    // create gpu bind group
    const bindGroup = device.createBindGroup(bindGroupDescriptor);
    if (bindGroup == null)
    {
        console.log("createBindGroupSceneTexture: bindGroup creation failed!!\n");
        throw Error("createBindGroupSceneTexture: bindGroup creation failed!!");
    }
    else
    {
        console.log("createBindGroupSceneTexture: bindGroup created!!\n");
    }

    return bindGroup;
}

function createTimestampQuerySet(_count)
{
    //code
    // (type = GPUQuerySet)
    const querySet = device.createQuerySet({ type: "timestamp", count: _count });
    if (querySet == null)
    {
        console.log("createTimestampQuerySet: querySet creation failed!!\n");
        throw Error("createTimestampQuerySet: querySet creation failed!!");
    }
    else
    {
        console.log("createTimestampQuerySet: querySet created!!\n");
    }

    return querySet;
}

function createTimingBuffer(_size, _usage)
{
    //code
    const buffer = device.createBuffer({ size: _size, usage: _usage });
    if (buffer == null)
    {
        console.log("createTimingBuffer: buffer creation failed!!\n");
        throw Error("createTimingBuffer: buffer creation failed!!");
    }
    else
    {
        console.log("createTimingBuffer: buffer created!!\n");
    }

    return buffer;
}

function resize()
{
    //code
    //canvas always fills the browser window (CSS size, see Canvas.html), its pixels are device pixels.
    //Keep at least 1x1 so a minimized window cannot yield a zero-size texture.
    const maxSize = (device != null) ? device.limits.maxTextureDimension2D : Infinity;
    //one ratio for both axes, so that a capped canvas keeps the aspect ratio of the window
    g_pixelRatio = Math.min(getPixelRatio(), maxSize / Math.max(1, window.innerWidth), maxSize / Math.max(1, window.innerHeight));
    canvas.width = Math.max(1, Math.min(maxSize, Math.round(window.innerWidth * g_pixelRatio)));
    canvas.height = Math.max(1, Math.min(maxSize, Math.round(window.innerHeight * g_pixelRatio)));

    //HDR color and depth targets
    if (device != null)
    {
        createRenderTargets();
    }

    //projection matrix may not exist yet (resize before initialize) or anymore (after uninitialize / device lost)
    if (perspectiveProjectionMatrix != null)
    {
        const zNear = 0.1;
        const zFar = 100.0;

        mat4.perspective(perspectiveProjectionMatrix, degToRad(45.0), parseFloat(canvas.width) / parseFloat(canvas.height), zNear, zFar);

        // gl-matrix 2.3.2 builds an OpenGL style projection which maps depth to [-1, 1],
        // whereas WebGPU clip space depth is [0, 1] (Vulkan renderer uses GLM_FORCE_DEPTH_0_TO_1 for the same).
        // Hence, replace the depth terms (column major [2][2] and [3][2]) with their zero-to-one equivalents.
        perspectiveProjectionMatrix[10] = zFar / (zNear - zFar);
        perspectiveProjectionMatrix[14] = (zFar * zNear) / (zNear - zFar);
    }
}

function display()
{
    //device may be lost, initialization may not be completed yet
    if (device == null)
    {
        return;
    }

    // Get command encoder from device. (type = GPUCommandEncoder)
    // Due to the possibility of device getting lost, it is recommended to create it per frame in display
    const commandEncoder = device.createCommandEncoder();
    if (commandEncoder == null)
    {
        console.log("commandEncoder not found!!\n");
        throw Error("commandEncoder not found!!");
    }

    //only measured while shown. A frame is skipped while the previous result is still on its way back.
    const bMeasure = (bShowTiming == true && querySet_timing != null && bTimingReadPending == false);

    // Create renderpass color attachment (GPURenderpassColorAttachment)
    // multisampled HDR target, of which only the resolved texture is kept
    const renderpassColorAttachment =
    {
        view: texture_sceneColorMSAA.createView(),
        resolveTarget: texture_sceneColor.createView(),
        clearValue: clearColor,
        loadOp: "clear",
        storeOp: "discard",
    };

    // Create Renderpass depth attachment
    const renderpassDepthAttachment =
    {
        view: depthTexture.createView(),
        depthClearValue: 1.0,
        depthLoadOp: "clear",
        depthStoreOp: "discard",
        stencilClearValue: 0,
        stencilLoadOp: "clear",
        stencilStoreOp: "discard",
    };

    // Create renderpass descriptor. (type GPURenderpassDescriptor)
    const renderpassDescriptor =
    {
        colorAttachments: [renderpassColorAttachment],
        depthStencilAttachment: renderpassDepthAttachment,
        timestampWrites: getTimestampWrites(bMeasure, 0),
    };

    // write uniform buffer
    updateUniformBuffer();

    //a new planet (or reloaded data) gets its terrain baked, submitted before this frame's commands
    updateTerrain();

    // Rebuild the HUD text for the current planet (as display() in Vk.cpp): "%s  [%s]\nHost: %s\n%s"
    let label = "";
    if (g_planets.length > 0)
    {
        const p = g_planets[g_currentPlanet];
        let clsStr = "unknown";
        if (p.classification == 0)
        {
            clsStr = "terrestrial";
        }
        else if (p.classification == 1)
        {
            clsStr = "gaseous";
        }

        // Distance: stored in parsecs; show light-years (1 pc = 3.26156 ly)
        let distLine = "Distance: unknown";
        if (p.distance_pc == p.distance_pc && p.distance_pc > 0.0)     //not NaN
        {
            distLine = "Distance: " + Math.fround(p.distance_pc * Math.fround(3.26156)).toFixed(1) + " ly";
        }

        // snprintf into char label[TEXT_MAX_CHARS + 1] truncates to TEXT_MAX_CHARS characters
        label = (p.name + "  [" + clsStr + "]\nHost: " + p.hostname + "\n" + distLine).substring(0, TEXT_MAX_CHARS);
    }
    updateTextGeometry(label, getTimingText());

    //-------------------- SCENE RENDERPASS (linear HDR, multisampled) --------------------
    const renderpassEncoder = commandEncoder.beginRenderPass(renderpassDescriptor);

    // set encoder properties
    renderpassEncoder.setViewport(0, 0, canvas.width, canvas.height, 0, 1);
    renderpassEncoder.setScissorRect(0, 0, canvas.width, canvas.height);

    // All 3D pipelines share the same pipeline layout, so one bind group binding covers them all
    renderpassEncoder.setBindGroup(0, bindingGroup_myUniformData);

    //-------------------- DRAW SKYBOX --------------------
    // fullscreen triangle, depth test off. No vertex buffers; the vertex shader emits the corners from vertex_index.
    renderpassEncoder.setPipeline(render_pipeline_skybox);

    //draw
    renderpassEncoder.draw(3, 1, 0, 0);

    //-------------------- DRAW PLANET --------------------
    renderpassEncoder.setPipeline(render_pipeline_planet);
    renderpassEncoder.setBindGroup(1, bindingGroup_terrain);
    renderpassEncoder.setVertexBuffer(0, buffer_position_sphere);
    renderpassEncoder.setVertexBuffer(1, buffer_normal_sphere);
    renderpassEncoder.setIndexBuffer(buffer_index_sphere, "uint16");

    //draw
    renderpassEncoder.drawIndexed(numIndices_sphere, 1, 0, 0, 0);

    //-------------------- DRAW ATMOSPHERE --------------------
    // Reuses the sphere buffers bound above. The vertex shader scales the vertices outward; the fragment
    // shader discards when the planet has no atmosphere or when 'C' has switched the shell off.
    renderpassEncoder.setPipeline(render_pipeline_atmosphere);

    //draw
    renderpassEncoder.drawIndexed(numIndices_sphere, 1, 0, 0, 0);

    //-------------------- DRAW STAR --------------------
    // Same sphere buffers; the vertex shader places and scales it with starModelMatrix. Opaque with depth write.
    renderpassEncoder.setPipeline(render_pipeline_star);

    //draw
    renderpassEncoder.drawIndexed(numIndices_sphere, 1, 0, 0, 0);

    //-------------------- DRAW STAR GLOW --------------------
    // Enlarged sphere, additively blended, drawn after the star so it adds on top.
    renderpassEncoder.setPipeline(render_pipeline_starGlow);

    //draw
    renderpassEncoder.drawIndexed(numIndices_sphere, 1, 0, 0, 0);

    renderpassEncoder.end();

    //-------------------- POST RENDERPASS (to the canvas) --------------------
    // tone mapped scene, then the HUD text on top of it
    const renderpassEncoder_post = commandEncoder.beginRenderPass(
    {
        colorAttachments:
        [{
            view: context.getCurrentTexture().createView(),
            clearValue: clearColor,
            loadOp: "clear",
            storeOp: "store",
        }],
        timestampWrites: getTimestampWrites(bMeasure, 2),
    });

    renderpassEncoder_post.setPipeline(render_pipeline_post);
    renderpassEncoder_post.setBindGroup(0, bindingGroup_post);
    renderpassEncoder_post.draw(3, 1, 0, 0);

    //-------------------- DRAW TEXT --------------------
    // Own bind group (atlas texture + sampler) and own position / texcoord buffers.
    // Always draws TEXT_MAX_VERTS; glyphs past the current label are degenerate (zero) triangles.
    renderpassEncoder_post.setPipeline(render_pipeline_text);
    renderpassEncoder_post.setBindGroup(0, bindingGroup_fontAtlas);
    renderpassEncoder_post.setVertexBuffer(0, buffer_position_text);
    renderpassEncoder_post.setVertexBuffer(1, buffer_texcoord_text);

    //draw
    renderpassEncoder_post.draw(TEXT_MAX_VERTS, 1, 0, 0);

    //-------------------- End Renderpass --------------------
    renderpassEncoder_post.end();

    if (bMeasure == true)
    {
        commandEncoder.resolveQuerySet(querySet_timing, 0, 4, buffer_timingResolve, 0);
        commandEncoder.copyBufferToBuffer(buffer_timingResolve, 0, buffer_timingRead, 0, buffer_timingRead.size);
    }

    // Finish the command encoder. There can be multiple command encoders (we currently have one) and Submit the command encoder(s) to the queue
    queue.submit([commandEncoder.finish()]);

    if (bMeasure == true)
    {
        readTimings();
    }

    // Start animation loop
    animationFrameId = requestAnimationFrame(display);

    // update
    update();
}

// -------------------- TERRAIN --------------------
// A well spread offset in [0, 256) for noise, from the uint32 seed (which does not survive as an f32)
function seedToOffset(_seed, _index)
{
    //code
    let h = (_seed ^ Math.imul(_index, 0x9E3779B9)) >>> 0;
    h = Math.imul(h ^ (h >>> 16), 0x85EBCA6B) >>> 0;
    h = Math.imul(h ^ (h >>> 13), 0xC2B2AE35) >>> 0;
    h = (h ^ (h >>> 16)) >>> 0;
    return h / 16777216.0;
}

function createStorageTexture(_size, _layers, _usage)
{
    //code
    const texture = device.createTexture(
    {
        size: [_size, _size, _layers],
        format: "rgba16float",
        mipLevelCount: Math.log2(_size) + 1,
        usage: _usage,
    });
    if (texture == null)
    {
        console.log("createStorageTexture: texture creation failed!!\n");
        throw Error("createStorageTexture: texture creation failed!!");
    }
    else
    {
        console.log("createStorageTexture: texture created!!\n");
    }

    return texture;
}

function createStorageBuffer(_size, _usage)
{
    //code
    const buffer = device.createBuffer({ size: _size, usage: _usage });
    if (buffer == null)
    {
        console.log("createStorageBuffer: buffer creation failed!!\n");
        throw Error("createStorageBuffer: buffer creation failed!!");
    }
    else
    {
        console.log("createStorageBuffer: buffer created!!\n");
    }

    return buffer;
}

function createComputePipeline(_bindGroupLayouts, _shaderSourceCode)
{
    //code
    const computePipeline = device.createComputePipeline(
    {
        layout: device.createPipelineLayout({ bindGroupLayouts: _bindGroupLayouts }),
        compute: { module: createShaderModule(_shaderSourceCode), entryPoint: "main" },
    });
    if (computePipeline == null)
    {
        console.log("createComputePipeline: computePipeline creation failed!!\n");
        throw Error("createComputePipeline: computePipeline creation failed!!");
    }
    else
    {
        console.log("createComputePipeline: computePipeline created!!\n");
    }

    return computePipeline;
}

function createBindGroupLayout(_entries)
{
    //code
    const bindGroupLayout = device.createBindGroupLayout({ entries: _entries });
    if (bindGroupLayout == null)
    {
        console.log("createBindGroupLayout: bindGroupLayout creation failed!!\n");
        throw Error("createBindGroupLayout: bindGroupLayout creation failed!!");
    }
    else
    {
        console.log("createBindGroupLayout: bindGroupLayout created!!\n");
    }

    return bindGroupLayout;
}

function createBindGroup(_bindGroupLayout, _resources)
{
    //code
    //_resources: [binding, resource] pairs
    const bindGroup = device.createBindGroup(
    {
        layout: _bindGroupLayout,
        entries: _resources.map(function (r) { return { binding: r[0], resource: r[1] }; }),
    });
    if (bindGroup == null)
    {
        console.log("createBindGroup: bindGroup creation failed!!\n");
        throw Error("createBindGroup: bindGroup creation failed!!");
    }
    else
    {
        console.log("createBindGroup: bindGroup created!!\n");
    }

    return bindGroup;
}

// One bind group per mip level below the first: reads the level above, writes this one.
// Returns [{bindGroup, size}] in the order in which they must be dispatched.
function createMipBindGroups(_texture, _bindGroupLayout)
{
    //code
    const mips = [];
    for (let level = 1; level < _texture.mipLevelCount; level++)
    {
        const bindGroup = createBindGroup(_bindGroupLayout,
        [
            [0, _texture.createView({ dimension: "2d-array", baseMipLevel: level - 1, mipLevelCount: 1 })],
            [1, _texture.createView({ dimension: "2d-array", baseMipLevel: level, mipLevelCount: 1 })],
        ]);
        mips.push({ bindGroup: bindGroup, size: _texture.width >> level, layers: _texture.depthOrArrayLayers });
    }
    return mips;
}

function dispatchMips(_computePass, _mips)
{
    //code
    _computePass.setPipeline(compute_pipeline_mip);
    for (let i = 0; i < _mips.length; i++)
    {
        const groups = Math.ceil(_mips[i].size / 8);
        _computePass.setBindGroup(0, _mips[i].bindGroup);
        _computePass.dispatchWorkgroups(groups, groups, _mips[i].layers);
    }
}

// Creates everything the terrain needs, generates the detail tiles, and returns the bind group layout with
// which the planet shader reads the terrain.
// Cube map packing (both rgba16float, object space, full mip chain):
//   texture_terrainNormal: xyz = perturbed surface normal, w = height: 0 at sea level, in units of the
//                          0.5 % to 99.5 % height range of the planet
//   texture_terrainMask:   x = mountain ridge, y = crater (-floor, +rim and ejecta), z = dune sand, w = tint noise
// buffer_terrainLevels: x = low (0.5 %), y = sea level, z = high (99.5 %), w = threshold of iceField()
// Phase 4 (cracks, liquids): write a further cube map in the height or final bake pass and bind it at 5.
function createTerrainResources(_bindGroupLayout_uniform)
{
    //code
    const usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC;
    texture_terrainNormal = createStorageTexture(TERRAIN_FACE_SIZE, 6, usage);
    texture_terrainMask = createStorageTexture(TERRAIN_FACE_SIZE, 6, usage);
    texture_detail = createStorageTexture(DETAIL_SIZE, DETAIL_LAYERS, usage);

    const heightStride = TERRAIN_FACE_SIZE + 2;     //one texel of border for the normals
    buffer_terrainHeight = createStorageBuffer(6 * heightStride * heightStride * 8, GPUBufferUsage.STORAGE);
    buffer_terrainHistogram = createStorageBuffer(TERRAIN_HISTOGRAM_BINS * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
    buffer_terrainLevels = createStorageBuffer(16, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC);

    sampler_terrain = device.createSampler({ magFilter: "linear", minFilter: "linear", mipmapFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge", maxAnisotropy: 8 });
    if (sampler_terrain == null)
    {
        console.log("createTerrainResources: sampler creation failed!!\n");
        throw Error("createTerrainResources: sampler creation failed!!");
    }
    else
    {
        console.log("createTerrainResources: sampler created!!\n");
    }

    // ---------- bind group layouts ----------
    const compute = GPUShaderStage.COMPUTE;
    const storageTexture = { access: "write-only", format: "rgba16float", viewDimension: "2d-array" };
    const bindGroupLayout_bake = createBindGroupLayout(
    [
        { binding: 0, visibility: compute, buffer: { type: "storage" } },
        { binding: 1, visibility: compute, buffer: { type: "storage" } },
        { binding: 2, visibility: compute, buffer: { type: "storage" } },
        { binding: 3, visibility: compute, storageTexture: storageTexture },
        { binding: 4, visibility: compute, storageTexture: storageTexture },
    ]);
    const bindGroupLayout_mip = createBindGroupLayout(
    [
        { binding: 0, visibility: compute, texture: { sampleType: "unfilterable-float", viewDimension: "2d-array" } },
        { binding: 1, visibility: compute, storageTexture: storageTexture },
    ]);
    const bindGroupLayout_tile = createBindGroupLayout(
    [
        { binding: 1, visibility: compute, storageTexture: storageTexture },
    ]);
    const fragment = GPUShaderStage.FRAGMENT;
    const bindGroupLayout_terrain = createBindGroupLayout(
    [
        { binding: 0, visibility: fragment, sampler: { type: "filtering" } },
        { binding: 1, visibility: fragment, texture: { sampleType: "float", viewDimension: "cube" } },
        { binding: 2, visibility: fragment, texture: { sampleType: "float", viewDimension: "cube" } },
        { binding: 3, visibility: fragment, texture: { sampleType: "float", viewDimension: "2d-array" } },
        { binding: 4, visibility: fragment, buffer: { type: "read-only-storage" } },
    ]);

    // ---------- bake shaders ----------
    const shaderSourceCode_bakeCommon =
    shaderSourceCode_myUniformData +
    "const FACE_SIZE: i32 = " + TERRAIN_FACE_SIZE + ";" +
    "@group(0) @binding(0) var<uniform>uMyUniformData: MyUniformData;" +
    "const HEIGHT_STRIDE: i32 = FACE_SIZE + 2;" +
    //angle covered by one texel in the middle of a face
    "const TEXEL: f32 = 2.0 / f32(FACE_SIZE);" +
    //crater and dune relief (radians) counts this much in the height which decides sea level and colour
    "const RELIEF_HEIGHT: f32 = 5.0;" +
    "const BINS: i32 = 4096;" +
    "const HEIGHT_BIN_MIN: f32 = -4.0;" +
    "const HEIGHT_BIN_MAX: f32 = 4.0;" +
    "const ICE_BIN_MIN: f32 = -2.0;" +
    "const ICE_BIN_MAX: f32 = 3.0;" +
    //uv in [-1, 1] on a cube face, WebGPU face order +X -X +Y -Y +Z -Z. Values beyond the face are valid too.
    "fn faceDirection(face: u32, uv: vec2<f32>) -> vec3<f32> " +
    "{" +
        "var d: vec3<f32>;" +
        "switch face " +
        "{" +
            "case 0u: { d = vec3<f32>(1.0, -uv.y, -uv.x); }" +
            "case 1u: { d = vec3<f32>(-1.0, -uv.y, uv.x); }" +
            "case 2u: { d = vec3<f32>(uv.x, 1.0, uv.y); }" +
            "case 3u: { d = vec3<f32>(uv.x, -1.0, -uv.y); }" +
            "case 4u: { d = vec3<f32>(uv.x, -uv.y, 1.0); }" +
            "default: { d = vec3<f32>(-uv.x, -uv.y, -1.0); }" +
        "}" +
        "return normalize(d);" +
    "}" +
    "fn texelDirection(texel: vec2<i32>, face: u32) -> vec3<f32> " +
    "{" +
        "return faceDirection(face, (vec2<f32>(texel) + 0.5) * TEXEL - 1.0);" +
    "}" +
    //texel may be one beyond the face on every side
    "fn heightIndex(texel: vec2<i32>, face: u32) -> i32 " +
    "{" +
        "return (i32(face) * HEIGHT_STRIDE + texel.y + 1) * HEIGHT_STRIDE + texel.x + 1;" +
    "}" +
    //solid angle of a texel, as an integer weight for the histogram
    "fn texelWeight(texel: vec2<i32>) -> u32 " +
    "{" +
        "let uv: vec2<f32> = (vec2<f32>(texel) + 0.5) * TEXEL - 1.0;" +
        "return u32(round(64.0 * pow(1.0 + dot(uv, uv), -1.5)));" +
    "}" +
    shaderSourceCode_noise3;

    const computeShaderSourceCode_bakeHeight =
    shaderSourceCode_bakeCommon +
    "@group(1) @binding(0) var<storage, read_write> bHeight: array<vec2<f32>>;" +
    "@group(1) @binding(4) var uMaskTexture: texture_storage_2d_array<rgba16float, write>;" +
    //compresses the domain along axis, which stretches the features along it. No singular points on the sphere.
    "fn stretchAlong(p: vec3<f32>, axis: vec3<f32>, amount: f32) -> vec3<f32> " +
    "{" +
        "return p - axis * dot(p, axis) * (1.0 - 1.0 / max(amount, 1.0));" +
    "}" +
    //ridged multifractal in [0, 1]
    "fn ridged(pIn: vec3<f32>, sharpness: f32, footprintIn: f32) -> f32 " +
    "{" +
        "var p: vec3<f32> = pIn;" +
        "var footprint: f32 = footprintIn;" +
        "var amplitude: f32 = 0.5;" +
        "var weight: f32 = 1.0;" +
        "var total: f32 = 0.0;" +
        "var norm: f32 = 0.0;" +
        "for (var i: i32 = 0; i < 7; i++) " +
        "{" +
            "if (footprint > 0.5) " +
            "{" +
                "break;" +
            "}" +
            "let r: f32 = pow(clamp(1.0 - abs(1.4 * noise3(p)), 0.0, 1.0), 1.0 + sharpness);" +
            "total += amplitude * weight * r;" +
            "norm += amplitude;" +
            "weight = clamp(r * 2.0, 0.0, 1.0);" +
            "p = p * 2.07 + vec3<f32>(5.7, 11.3, 3.1);" +
            "footprint *= 2.07;" +
            "amplitude *= 0.55;" +
        "}" +
        "return total / max(norm, 1e-4);" +
    "}" +
    //x = relief in radians, y = albedo mask (negative: floor, positive: rim and ejecta)
    "fn craters(n: vec3<f32>) -> vec2<f32> " +
    "{" +
        "let params: vec4<f32> = uMyUniformData.genome3;" +
        "var result: vec2<f32> = vec2<f32>(0.0);" +
        "let density: f32 = clamp(params.x * 1.3, 0.0, 0.95);" +
        "if (density < 0.005) " +
        "{" +
            "return result;" +
        "}" +
        "let seed: vec3<i32> = vec3<i32>(uMyUniformData.terrainSeed0.xyz * 97.0);" +
        //irregular outlines
        "let wobble: vec3<f32> = vec3<f32>(noise3(n * 23.0), noise3(n * 23.0 + 19.1), noise3(n * 23.0 + 47.7));" +
        "var frequency: f32 = max(params.y * 0.4, 1.0);" +
        "for (var level: i32 = 0; level < 5; level++) " +
        "{" +
            "if (0.2 / frequency < 2.0 * TEXEL) " +
            "{" +
                "break;" +
            "}" +
            "let x: vec3<f32> = n * frequency + wobble * min(0.012 * frequency, 0.09) + 0.05 * vec3<f32>(noise3(n * frequency * 6.0), noise3(n * frequency * 6.0 + 7.3), noise3(n * frequency * 6.0 + 3.9));" +
            "let base: vec3<i32> = vec3<i32>(floor(x - 0.5));" +
            "for (var k: i32 = 0; k < 8; k++) " +
            "{" +
                "let cell: vec3<i32> = base + vec3<i32>(k & 1, (k >> 1u) & 1, k >> 2u);" +
                "let h: vec4<f32> = hash4(cell + seed + vec3<i32>(level * 131));" +
                "let centre: vec3<f32> = vec3<f32>(cell) + h.xyz;" +
                //only cells near the surface, and only some of them, hold a crater
                "let radial: f32 = length(centre) - frequency;" +
                "let h2: vec4<f32> = hash4(cell + seed + vec3<i32>(level * 131 + 57));" +
                "if (abs(radial) > 0.25 || h.w > density) " +
                "{" +
                    "continue;" +
                "}" +
                "let radius: f32 = mix(0.09, 0.27, h2.x * h2.x);" +
                "let offset: vec3<f32> = x - centre;" +
                "let r: f32 = sqrt(max(dot(offset, offset) - radial * radial, 0.0)) / radius;" +
                "if (r >= 1.6) " +
                "{" +
                    "continue;" +
                "}" +
                "let erosion: f32 = clamp(params.w + (h2.y - 0.5) * 0.7, 0.0, 1.0);" +
                "let fresh: f32 = 1.0 - erosion;" +
                "let bowl: f32 = max(min(r * r - 1.0, 0.0), -0.8);" +
                "let rimOffset: f32 = (r - 1.0) / (0.16 + 0.35 * erosion);" +
                "let rim: f32 = exp(-rimOffset * rimOffset);" +
                "let fade: f32 = 1.0 - smoothstep(1.25, 1.6, r);" +
                "let shape: f32 = (bowl + 0.35 * rim) * fade;" +
                "result.x += shape * radius / frequency * params.z * 0.95 * (1.0 - 0.75 * erosion);" +
                "let inside: f32 = 1.0 - smoothstep(0.75, 1.0, r);" +
                "var mask: f32 = -0.55 * inside * (0.4 + 0.6 * erosion) + 0.6 * rim * fresh * fade;" +
                //young craters: bright ejecta blanket with streaks
                "if (h2.z < 0.18) " +
                "{" +
                    "let streak: f32 = 0.6 + 1.2 * abs(noise3(normalize(offset) * 5.0 + vec3<f32>(cell)));" +
                    "mask += fresh * streak * (1.0 - smoothstep(0.5, 1.6, r));" +
                "}" +
                "result.y += mask;" +
            "}" +
            "frequency *= 2.15;" +
        "}" +
        "return result;" +
    "}" +
    "@compute @workgroup_size(8, 8, 1) fn main(@builtin(global_invocation_id) id: vec3<u32>) " +
    "{" +
        "if (i32(id.x) >= HEIGHT_STRIDE || i32(id.y) >= HEIGHT_STRIDE) " +
        "{" +
            "return;" +
        "}" +
        "let texel: vec2<i32> = vec2<i32>(id.xy) - 1;" +
        "let n: vec3<f32> = texelDirection(texel, id.z);" +
        "let g0: vec4<f32> = uMyUniformData.genome0;" +
        "let g1: vec4<f32> = uMyUniformData.genome1;" +
        "let g2: vec4<f32> = uMyUniformData.genome2;" +
        "let dune: vec4<f32> = uMyUniformData.genome4;" +
        "let s0: vec3<f32> = uMyUniformData.terrainSeed0.xyz;" +
        "let s1: vec3<f32> = uMyUniformData.terrainSeed1.xyz;" +
        //1. domain warped continents
        "let wp: vec3<f32> = n * g1.y + s1;" +
        "let warp: vec3<f32> = vec3<f32>(fbm3d(wp, 4, 0.5, 2.0, TEXEL * g1.y), fbm3d(wp + vec3<f32>(31.4, 5.9, 12.2), 4, 0.5, 2.0, TEXEL * g1.y), fbm3d(wp + vec3<f32>(67.1, 44.7, 23.3), 4, 0.5, 2.0, TEXEL * g1.y));" +
        "let q: vec3<f32> = n + warp * g1.x * 0.6;" +
        "let octaves: i32 = clamp(i32(g0.y) + 4, 7, 11);" +
        "let continents: f32 = fbm3d(q * g0.x + s0, octaves, g0.z, g0.w, TEXEL * g0.x);" +
        //2. ridged mountains in some regions
        "let region: f32 = smoothstep(-0.08, 0.2, fbm3d(n * 1.8 + s1.zyx, 5, 0.55, 2.0, TEXEL * 1.8) + (g2.y - 0.5) * 0.55);" +
        "let ridge: f32 = ridged(q * g1.w * 1.3 + s0.zxy, g2.x, TEXEL * g1.w * 1.3);" +
        "let terrain: f32 = (2.0 * continents + region * g1.z * 1.3 * (ridge - 0.2)) * g2.z;" +
        //3. craters
        "let crater: vec2<f32> = craters(n);" +
        //4. dunes: ridged noise drawn out along the flow axis, in sand seas
        "let angle: f32 = dune.z;" +
        "let axis: vec3<f32> = normalize(vec3<f32>(cos(angle), 0.35 * sin(2.0 * angle), sin(angle)));" +
        "var duneRelief: f32 = 0.0;" +
        "var duneMask: f32 = 0.0;" +
        "if (dune.x > 0.02) " +
        "{" +
            "let sea: f32 = smoothstep(-0.02, 0.2, fbm3d(q * 2.4 + s1.yxz, 5, 0.55, 2.0, TEXEL * 2.4) + (dune.x - 0.6) * 0.4) * (1.0 - 0.8 * region);" +
            "let frequency: f32 = dune.y * 1.5;" +
            "let u: vec3<f32> = stretchAlong(n + 0.025 * warp + 0.012 * vec3<f32>(noise3(n * 14.0), noise3(n * 14.0 + 8.0), noise3(n * 14.0 + 16.0)), axis, 2.0 + 1.5 * dune.w) * frequency + s0;" +
            "let crest: f32 = pow(clamp(1.0 - abs(1.6 * noise3(u)), 0.0, 1.0), 2.0);" +
            "duneRelief = (crest - 0.35) * sea * dune.x * 0.34 / frequency;" +
            "duneMask = sea * dune.x * (0.55 + 0.45 * crest);" +
        "}" +
        //5. tint noise: broad provinces, drawn out along the flow
        "let tint: f32 = fbm3d(stretchAlong(q, axis, dune.w) * 3.2 + s0.yzx, 8, 0.62, 2.1, TEXEL * 3.2);" +
        "bHeight[heightIndex(texel, id.z)] = vec2<f32>(terrain, crater.x + duneRelief);" +
        "if (texel.x >= 0 && texel.y >= 0 && texel.x < FACE_SIZE && texel.y < FACE_SIZE) " +
        "{" +
            "textureStore(uMaskTexture, texel, id.z, vec4<f32>(region * ridge * g1.z, clamp(crater.y, -1.0, 1.0), duneMask, clamp(2.5 * tint, -1.0, 1.0)));" +
        "}" +
    "}";

    const shaderSourceCode_histogram =
    shaderSourceCode_bakeCommon +
    "@group(1) @binding(0) var<storage, read_write> bHeight: array<vec2<f32>>;" +
    "@group(1) @binding(1) var<storage, read_write> bHistogram: array<atomic<u32>>;" +
    "@group(1) @binding(2) var<storage, read_write> bLevels: vec4<f32>;" +
    "fn addSample(value: f32, low: f32, high: f32, weight: u32) " +
    "{" +
        "let bin: i32 = clamp(i32((value - low) / (high - low) * f32(BINS)), 0, BINS - 1);" +
        "atomicAdd(&bHistogram[bin], weight);" +
    "}" +
    //value below which the fraction q of the histogram lies
    "fn quantile(q: f32, low: f32, high: f32) -> f32 " +
    "{" +
        "var total: f32 = 0.0;" +
        "for (var i: i32 = 0; i < BINS; i++) " +
        "{" +
            "total += f32(atomicLoad(&bHistogram[i]));" +
        "}" +
        "let wanted: f32 = q * total;" +
        "let width: f32 = (high - low) / f32(BINS);" +
        "var below: f32 = 0.0;" +
        "for (var i: i32 = 0; i < BINS; i++) " +
        "{" +
            "let count: f32 = f32(atomicLoad(&bHistogram[i]));" +
            "if (count > 0.0 && below + count >= wanted) " +
            "{" +
                "return low + width * (f32(i) + clamp((wanted - below) / count, 0.0, 1.0));" +
            "}" +
            "below += count;" +
        "}" +
        "return high;" +
    "}";

    const computeShaderSourceCode_histogramHeight =
    shaderSourceCode_histogram +
    "@compute @workgroup_size(8, 8, 1) fn main(@builtin(global_invocation_id) id: vec3<u32>) " +
    "{" +
        "let texel: vec2<i32> = vec2<i32>(id.xy);" +
        "let h: vec2<f32> = bHeight[heightIndex(texel, id.z)];" +
        "addSample(h.x + RELIEF_HEIGHT * h.y, HEIGHT_BIN_MIN, HEIGHT_BIN_MAX, texelWeight(texel));" +
    "}";

    const computeShaderSourceCode_quantileHeight =
    shaderSourceCode_histogram +
    "@compute @workgroup_size(1) fn main() " +
    "{" +
        "let level: f32 = uMyUniformData.genome7.x;" +
        "let low: f32 = quantile(0.005, HEIGHT_BIN_MIN, HEIGHT_BIN_MAX);" +
        "let high: f32 = quantile(0.995, HEIGHT_BIN_MIN, HEIGHT_BIN_MAX);" +
        "var sea: f32 = quantile(level, HEIGHT_BIN_MIN, HEIGHT_BIN_MAX);" +
        "if (level <= 0.001) " +
        "{" +
            "sea = low;" +
        "}" +
        "if (level >= 0.999) " +
        "{" +
            "sea = high + 1.0;" +
        "}" +
        "bLevels = vec4<f32>(low, sea, max(high, low + 0.01), 0.0);" +
        "for (var i: i32 = 0; i < BINS; i++) " +
        "{" +
            "atomicStore(&bHistogram[i], 0u);" +
        "}" +
    "}";

    const computeShaderSourceCode_histogramIce =
    shaderSourceCode_histogram +
    "@compute @workgroup_size(8, 8, 1) fn main(@builtin(global_invocation_id) id: vec3<u32>) " +
    "{" +
        "let texel: vec2<i32> = vec2<i32>(id.xy);" +
        //every second texel is plenty for the fraction
        "if ((texel.x & 1) != 0 || (texel.y & 1) != 0 || uMyUniformData.genome9.x <= 0.001) " +
        "{" +
            "return;" +
        "}" +
        "let h: vec2<f32> = bHeight[heightIndex(texel, id.z)];" +
        "let elevation: f32 = (h.x + RELIEF_HEIGHT * h.y - bLevels.y) / max(bLevels.z - bLevels.y, 0.05);" +
        "addSample(iceField(texelDirection(texel, id.z), elevation, TEXEL, 0.0, 1e9), ICE_BIN_MIN, ICE_BIN_MAX, texelWeight(texel));" +
    "}";

    const computeShaderSourceCode_quantileIce =
    shaderSourceCode_histogram +
    "@compute @workgroup_size(1) fn main() " +
    "{" +
        "let coverage: f32 = uMyUniformData.genome9.x;" +
        "var threshold: f32 = quantile(1.0 - coverage, ICE_BIN_MIN, ICE_BIN_MAX);" +
        "if (coverage <= 0.001) " +
        "{" +
            "threshold = 100.0;" +
        "}" +
        "if (coverage >= 0.999) " +
        "{" +
            "threshold = -100.0;" +
        "}" +
        "bLevels.w = threshold;" +
    "}";

    const computeShaderSourceCode_bakeFinal =
    shaderSourceCode_bakeCommon +
    "@group(1) @binding(0) var<storage, read_write> bHeight: array<vec2<f32>>;" +
    "@group(1) @binding(2) var<storage, read_write> bLevels: vec4<f32>;" +
    "@group(1) @binding(3) var uNormalTexture: texture_storage_2d_array<rgba16float, write>;" +
    "@compute @workgroup_size(8, 8, 1) fn main(@builtin(global_invocation_id) id: vec3<u32>) " +
    "{" +
        "let texel: vec2<i32> = vec2<i32>(id.xy);" +
        "let face: u32 = id.z;" +
        "let n: vec3<f32> = texelDirection(texel, face);" +
        //height difference to radians of slope
        "let slopeScale: f32 = 0.008 + 0.08 * uMyUniformData.genome2.w;" +
        "let weights: vec2<f32> = vec2<f32>(slopeScale, 1.0);" +
        "let du: f32 = dot(bHeight[heightIndex(texel + vec2<i32>(1, 0), face)] - bHeight[heightIndex(texel - vec2<i32>(1, 0), face)], weights);" +
        "let dv: f32 = dot(bHeight[heightIndex(texel + vec2<i32>(0, 1), face)] - bHeight[heightIndex(texel - vec2<i32>(0, 1), face)], weights);" +
        "let tu: vec3<f32> = texelDirection(texel + vec2<i32>(1, 0), face) - texelDirection(texel - vec2<i32>(1, 0), face);" +
        "let tv: vec3<f32> = texelDirection(texel + vec2<i32>(0, 1), face) - texelDirection(texel - vec2<i32>(0, 1), face);" +
        //gradient a * tu + b * tv with the measured differences along tu and tv (which are not quite orthogonal)
        "let uu: f32 = dot(tu, tu);" +
        "let uv: f32 = dot(tu, tv);" +
        "let vv: f32 = dot(tv, tv);" +
        "let det: f32 = uu * vv - uv * uv;" +
        "let gradient: vec3<f32> = (tu * (du * vv - dv * uv) + tv * (dv * uu - du * uv)) / det;" +
        "let h: vec2<f32> = bHeight[heightIndex(texel, face)];" +
        "let height: f32 = (h.x + RELIEF_HEIGHT * h.y - bLevels.y) / (bLevels.z - bLevels.x);" +
        "textureStore(uNormalTexture, texel, face, vec4<f32>(normalize(n - gradient), height));" +
    "}";

    const computeShaderSourceCode_mip =
    "@group(0) @binding(0) var uSource: texture_2d_array<f32>;" +
    "@group(0) @binding(1) var uTarget: texture_storage_2d_array<rgba16float, write>;" +
    "@compute @workgroup_size(8, 8, 1) fn main(@builtin(global_invocation_id) id: vec3<u32>) " +
    "{" +
        "let size: vec2<u32> = textureDimensions(uTarget);" +
        "if (id.x >= size.x || id.y >= size.y) " +
        "{" +
            "return;" +
        "}" +
        "let i: vec2<i32> = vec2<i32>(id.xy) * 2;" +
        "let layer: i32 = i32(id.z);" +
        "let sum: vec4<f32> = textureLoad(uSource, i, layer, 0) + textureLoad(uSource, i + vec2<i32>(1, 0), layer, 0) + textureLoad(uSource, i + vec2<i32>(0, 1), layer, 0) + textureLoad(uSource, i + vec2<i32>(1, 1), layer, 0);" +
        "textureStore(uTarget, vec2<i32>(id.xy), layer, 0.25 * sum);" +
    "}";

    const computeShaderSourceCode_tile =
    shaderSourceCode_myUniformData +
    "@group(0) @binding(0) var<uniform>uMyUniformData: MyUniformData;" +
    shaderSourceCode_noise3 +
    "@group(0) @binding(1) var uTarget: texture_storage_2d_array<rgba16float, write>;" +
    //lattice points per tile side of the first octave, and how many next to an edge are shared with the neighbouring tile
    "const GRID: i32 = 6;" +
    "const MARGIN: i32 = 1;" +
    "fn cornerType(layer: i32, x: i32, y: i32) -> i32 " +
    "{" +
        "return (layer >> u32(x + 2 * y)) & 1;" +
    "}" +
    //0 = near the low edge, 1 = near the high edge, -1 = neither
    "fn edgeSide(c: i32, grid: i32, margin: i32) -> i32 " +
    "{" +
        "if (c <= margin) " +
        "{" +
            "return 0;" +
        "}" +
        "if (c >= grid - margin) " +
        "{" +
            "return 1;" +
        "}" +
        "return -1;" +
    "}" +
    //gradient of a lattice point: points near a corner or an edge depend only on the corner types there
    "fn latticeGradient(point: vec2<i32>, layer: i32, octave: i32) -> vec2<f32> " +
    "{" +
        "let grid: i32 = GRID << u32(octave);" +
        "let margin: i32 = MARGIN << u32(octave);" +
        "let side: vec2<i32> = vec2<i32>(edgeSide(point.x, grid, margin), edgeSide(point.y, grid, margin));" +
        "let local: vec2<i32> = point - grid * max(side, vec2<i32>(0));" +
        "var family: i32 = 10 + layer;" +
        "if (side.x >= 0 && side.y >= 0) " +
        "{" +
            "family = cornerType(layer, side.x, side.y);" +
        "}" +
        "else if (side.x >= 0) " +
        "{" +
            "family = 2 + cornerType(layer, side.x, 0) + 2 * cornerType(layer, side.x, 1);" +
        "}" +
        "else if (side.y >= 0) " +
        "{" +
            "family = 6 + cornerType(layer, 0, side.y) + 2 * cornerType(layer, 1, side.y);" +
        "}" +
        "return hash4(vec3<i32>(local, family * 16 + octave)).xy * 2.0 - 1.0;" +
    "}" +
    "fn tileHeight(uv: vec2<f32>, layer: i32) -> f32 " +
    "{" +
        "var total: f32 = 0.0;" +
        "var amplitude: f32 = 0.6;" +
        "for (var octave: i32 = 0; octave < 5; octave++) " +
        "{" +
            "let p: vec2<f32> = uv * f32(GRID << u32(octave));" +
            "let cell: vec2<f32> = floor(p);" +
            "let i: vec2<i32> = vec2<i32>(cell);" +
            "let f: vec2<f32> = p - cell;" +
            "let u: vec2<f32> = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);" +
            "let a: f32 = dot(latticeGradient(i, layer, octave), f);" +
            "let b: f32 = dot(latticeGradient(i + vec2<i32>(1, 0), layer, octave), f - vec2<f32>(1.0, 0.0));" +
            "let c: f32 = dot(latticeGradient(i + vec2<i32>(0, 1), layer, octave), f - vec2<f32>(0.0, 1.0));" +
            "let d: f32 = dot(latticeGradient(i + vec2<i32>(1, 1), layer, octave), f - vec2<f32>(1.0, 1.0));" +
            "total += amplitude * mix(mix(a, b, u.x), mix(c, d, u.x), u.y);" +
            "amplitude *= 0.62;" +
        "}" +
        "return total;" +
    "}" +
    "@compute @workgroup_size(8, 8, 1) fn main(@builtin(global_invocation_id) id: vec3<u32>) " +
    "{" +
        "let layer: i32 = i32(id.z);" +
        "let texel: f32 = 1.0 / f32(textureDimensions(uTarget).x);" +
        "let uv: vec2<f32> = (vec2<f32>(id.xy) + 0.5) * texel;" +
        "let h: f32 = tileHeight(uv, layer);" +
        "let hu: f32 = tileHeight(uv + vec2<f32>(texel, 0.0), layer);" +
        "let hv: f32 = tileHeight(uv + vec2<f32>(0.0, texel), layer);" +
        "textureStore(uTarget, vec2<i32>(id.xy), layer, vec4<f32>(h, (hu - h) / texel, (hv - h) / texel, 1.0));" +
    "}";

    const bakeLayouts = [_bindGroupLayout_uniform, bindGroupLayout_bake];
    compute_pipeline_bakeHeight = createComputePipeline(bakeLayouts, computeShaderSourceCode_bakeHeight);
    compute_pipeline_histogramHeight = createComputePipeline(bakeLayouts, computeShaderSourceCode_histogramHeight);
    compute_pipeline_quantileHeight = createComputePipeline(bakeLayouts, computeShaderSourceCode_quantileHeight);
    compute_pipeline_histogramIce = createComputePipeline(bakeLayouts, computeShaderSourceCode_histogramIce);
    compute_pipeline_quantileIce = createComputePipeline(bakeLayouts, computeShaderSourceCode_quantileIce);
    compute_pipeline_bakeFinal = createComputePipeline(bakeLayouts, computeShaderSourceCode_bakeFinal);
    compute_pipeline_mip = createComputePipeline([bindGroupLayout_mip], computeShaderSourceCode_mip);
    const compute_pipeline_tile = createComputePipeline([bindGroupLayout_tile], computeShaderSourceCode_tile);

    // ---------- bind groups ----------
    bindingGroup_bake = createBindGroup(bindGroupLayout_bake,
    [
        [0, { buffer: buffer_terrainHeight }],
        [1, { buffer: buffer_terrainHistogram }],
        [2, { buffer: buffer_terrainLevels }],
        [3, texture_terrainNormal.createView({ dimension: "2d-array", baseMipLevel: 0, mipLevelCount: 1 })],
        [4, texture_terrainMask.createView({ dimension: "2d-array", baseMipLevel: 0, mipLevelCount: 1 })],
    ]);
    bindingGroups_terrainMip = createMipBindGroups(texture_terrainNormal, bindGroupLayout_mip)
                               .concat(createMipBindGroups(texture_terrainMask, bindGroupLayout_mip));
    bindingGroup_terrain = createBindGroup(bindGroupLayout_terrain,
    [
        [0, sampler_terrain],
        [1, texture_terrainNormal.createView({ dimension: "cube" })],
        [2, texture_terrainMask.createView({ dimension: "cube" })],
        [3, texture_detail.createView({ dimension: "2d-array" })],
        [4, { buffer: buffer_terrainLevels }],
    ]);

    // ---------- detail tiles, once ----------
    const bindGroup_tile = createBindGroup(bindGroupLayout_tile, [[1, texture_detail.createView({ dimension: "2d-array", baseMipLevel: 0, mipLevelCount: 1 })]]);
    const commandEncoder = device.createCommandEncoder();
    const computePass = commandEncoder.beginComputePass();
    computePass.setPipeline(compute_pipeline_tile);
    computePass.setBindGroup(0, bindGroup_tile);
    computePass.dispatchWorkgroups(DETAIL_SIZE / 8, DETAIL_SIZE / 8, DETAIL_LAYERS);
    dispatchMips(computePass, createMipBindGroups(texture_detail, bindGroupLayout_mip));
    computePass.end();
    queue.submit([commandEncoder.finish()]);

    return bindGroupLayout_terrain;
}

// Bakes the terrain of the current planet if the cube maps hold another one. Called every frame, after
// updateUniformBuffer(), whose genome and seed values the bake shaders read.
function updateTerrain()
{
    //code
    if (g_planets.length == 0)
    {
        return;
    }
    const p = g_planets[g_currentPlanet];
    if (p == g_bakedPlanet || p.classification == 1)        //gas giants have no terrain
    {
        return;
    }
    g_bakedPlanet = p;

    const start = performance.now();
    const commandEncoder = device.createCommandEncoder();
    commandEncoder.clearBuffer(buffer_terrainHistogram);
    const computePass = commandEncoder.beginComputePass();
    computePass.setBindGroup(0, bindingGroup_myUniformData);
    computePass.setBindGroup(1, bindingGroup_bake);

    const groups = TERRAIN_FACE_SIZE / 8;
    const groupsBorder = Math.ceil((TERRAIN_FACE_SIZE + 2) / 8);

    //1. height (with a border) and masks
    computePass.setPipeline(compute_pipeline_bakeHeight);
    computePass.dispatchWorkgroups(groupsBorder, groupsBorder, 6);
    //2. sea level which covers the wanted fraction
    computePass.setPipeline(compute_pipeline_histogramHeight);
    computePass.dispatchWorkgroups(groups, groups, 6);
    computePass.setPipeline(compute_pipeline_quantileHeight);
    computePass.dispatchWorkgroups(1);
    //3. the same for ice
    computePass.setPipeline(compute_pipeline_histogramIce);
    computePass.dispatchWorkgroups(groups, groups, 6);
    computePass.setPipeline(compute_pipeline_quantileIce);
    computePass.dispatchWorkgroups(1);
    //4. normals and height
    computePass.setPipeline(compute_pipeline_bakeFinal);
    computePass.dispatchWorkgroups(groups, groups, 6);
    //5. mip chains
    dispatchMips(computePass, bindingGroups_terrainMip);

    computePass.end();
    queue.submit([commandEncoder.finish()]);

    queue.onSubmittedWorkDone().then(function ()
    {
        gTerrainBakeMs = performance.now() - start;
        console.log("updateTerrain: baked " + p.name + " in " + gTerrainBakeMs.toFixed(0) + " ms\n");
    });
}

// -------------------- GPU TIMING --------------------
// Timestamps _firstIndex and _firstIndex + 1 are the start and end of a renderpass
function getTimestampWrites(_bMeasure, _firstIndex)
{
    //code
    if (_bMeasure == false)
    {
        return undefined;
    }
    return { querySet: querySet_timing, beginningOfPassWriteIndex: _firstIndex, endOfPassWriteIndex: _firstIndex + 1 };
}

// Reads the resolved timestamps (nanoseconds) back once the GPU is done with them
async function readTimings()
{
    //code
    const buffer = buffer_timingRead;
    bTimingReadPending = true;
    try
    {
        await buffer.mapAsync(GPUMapMode.READ);
    }
    catch (error)
    {
        return;     //the device was released meanwhile
    }
    if (buffer != buffer_timingRead)
    {
        return;     //as above
    }

    const times = new BigUint64Array(buffer.getMappedRange());
    const scene = Number(times[1] - times[0]) * 1e-6;
    const post = Number(times[3] - times[2]) * 1e-6;
    buffer.unmap();
    bTimingReadPending = false;

    //clocks can jump when the GPU changes its power state
    if (scene >= 0.0 && scene < 1000.0 && post >= 0.0 && post < 1000.0)
    {
        if (gTimings == null)
        {
            gTimings = { scene: scene, post: post };
        }
        else
        {
            gTimings.scene = 0.95 * gTimings.scene + 0.05 * scene;
            gTimings.post = 0.95 * gTimings.post + 0.05 * post;
        }
    }
}

// Text of the readout, "" while it is switched off
function getTimingText()
{
    //code
    if (bShowTiming == false)
    {
        return "";
    }
    if (querySet_timing == null)
    {
        return "GPU timing is not available";
    }
    if (gTimings == null)
    {
        return "GPU timing ...";
    }
    return "GPU scene " + gTimings.scene.toFixed(2).padStart(6) + " ms\n" +
           "GPU post  " + gTimings.post.toFixed(2).padStart(6) + " ms";
}

function updateUniformBuffer()
{
    //code
    // CPU side copy of MyUniformData: one ArrayBuffer with a float view (matrices, vectors, scalars)
    // and a uint view (lKeyPressed). Field positions come from MY_UNIFORM_FIELDS, in 4 byte elements.
    // A new ArrayBuffer is zero filled, as the memset() in Vk.cpp.
    const myUniformData = new ArrayBuffer(buffer_myUniformData.size);
    const myUniformData_float = new Float32Array(myUniformData);
    const myUniformData_uint = new Uint32Array(myUniformData);
    const offsets = myUniformLayout.offsets;

    //-------------------- MVP MATRIX UNIFORMS --------------------
    // Model matrix: the planet stays at the world origin and only carries its own axial spin.
    const modelMatrix = mat4.create();
    mat4.rotateY(modelMatrix, modelMatrix, anglePlanet);

    // View matrix: orbital camera. Place the eye on a sphere of radius gCamDistance around the origin,
    // parameterised by yaw (around +Y) and pitch (elevation), and aim it at the planet centre.
    const eye =
    [
        gCamDistance * Math.cos(gCamPitch) * Math.sin(gCamYaw),
        gCamDistance * Math.sin(gCamPitch),
        gCamDistance * Math.cos(gCamPitch) * Math.cos(gCamYaw)
    ];
    const viewMatrix = mat4.create();
    mat4.lookAt(viewMatrix, eye, [0.0, 0.0, 0.0], [0.0, 1.0, 0.0]);

    myUniformData_float.set(modelMatrix, offsets.modelMatrix);
    myUniformData_float.set(viewMatrix, offsets.viewMatrix);
    myUniformData_float.set(perspectiveProjectionMatrix, offsets.projectionMatrix);

    //-------------------- LIGHTING UNIFORMS --------------------
    //lights (diffuse and specular are tinted by the star colour below)
    const lightAmbient = [0.01, 0.01, 0.01, 1.0];
    const lightDiffuse = [1.0, 1.0, 1.0, 1.0];
    const lightSpecular = [1.0, 1.0, 1.0, 1.0];

    // ----- Host star world placement -----
    // STAR_WORLD_POS is a direction reference; the distance comes from the orbital semi-major axis (AU),
    // mapped logarithmically and clamped. When the orbit is unknown, the reference distance is kept.
    const refMag = Math.sqrt(STAR_WORLD_POS[0] * STAR_WORLD_POS[0]
                           + STAR_WORLD_POS[1] * STAR_WORLD_POS[1]
                           + STAR_WORLD_POS[2] * STAR_WORLD_POS[2]);
    const starDir = [STAR_WORLD_POS[0] / refMag, STAR_WORLD_POS[1] / refMag, STAR_WORLD_POS[2] / refMag];

    let starDist = refMag;                  //fallback when orbit unknown
    let starVisualRadius = STAR_RADIUS;     //fallback when radius unknown
    if (g_planets.length > 0)
    {
        const pc = g_planets[g_currentPlanet];

        const au = pc.orbit_smax_au;
        if (au == au && au > 0.0)           //au == au is false for NaN
        {
            let d = (Math.abs(8.0 + 4.0 * Math.log10(au)) + 1.0) * 5.0;
            if (d < MIN_STAR_DIST) d = MIN_STAR_DIST;
            if (d > MAX_STAR_DIST) d = MAX_STAR_DIST;
            starDist = d;
        }

        const rs = pc.star.radius_solar;
        if (rs == rs && rs > 0.0)           //not NaN
        {
            let f = rs;
            if (f < 0.4) f = 0.4;
            if (f > 2.5) f = 2.5;
            starVisualRadius = STAR_RADIUS * f;
        }
    }
    const starWorldPos = [starDir[0] * starDist, starDir[1] * starDist, starDir[2] * starDist];

    // Light originates at the host star. The planet vertex shader computes lightDirection = lightPosition - eyeCoordinates
    // (eye space), so transform the star's world position by the view matrix here.
    const eyeLightPos = vec4.create();
    vec4.transformMat4(eyeLightPos, [starWorldPos[0], starWorldPos[1], starWorldPos[2], 1.0], viewMatrix);
    const lightPosition = [eyeLightPos[0], eyeLightPos[1], eyeLightPos[2], 1.0];

    // Host-star sphere transform: translate to the computed world position, scale to the visual radius
    const starModelMatrix = mat4.create();
    mat4.translate(starModelMatrix, starModelMatrix, starWorldPos);
    mat4.scale(starModelMatrix, starModelMatrix, [starVisualRadius, starVisualRadius, starVisualRadius]);

    //materials
    myUniformData_float.set([0.0, 0.0, 0.0, 1.0], offsets.materialAmbient);
    myUniformData_float.set([0.4, 0.2, 0.8, 1.0], offsets.materialDiffuse);
    myUniformData_float.set([0.7, 0.7, 0.7, 1.0], offsets.materialSpecular);
    myUniformData_float[offsets.materialShininess] = 128.0;

    //key press
    if (bLight == true)
    {
        myUniformData_uint[offsets.lKeyPressed] = 1;
    }
    else
    {
        myUniformData_uint[offsets.lKeyPressed] = 0;
    }

    // wall-clock seconds since start (computed in update()). Drives star twinkle in the skybox shader.
    myUniformData_float[offsets.timeSeconds] = timeSeconds;
    myUniformData_float[offsets._pad_after_time] = 0.0;

    //-------------------- PLANET UNIFORMS --------------------
    // Pull the currently selected planet and pack it into the vec4 slots.
    // If g_planets is empty, the fields stay zeroed.
    if (g_planets.length > 0)
    {
        const p = g_planets[g_currentPlanet];

        // Surface block: when missing, neutral grey fallback in surfaceLandColor (the rest stays zero)
        if (p.has_surface)
        {
            myUniformData_float.set([p.surface.land_color_rgb[0], p.surface.land_color_rgb[1], p.surface.land_color_rgb[2], p.surface.land_fraction], offsets.surfaceLandColor);
            myUniformData_float.set([p.surface.water_color_rgb[0], p.surface.water_color_rgb[1], p.surface.water_color_rgb[2], p.surface.ice_fraction], offsets.surfaceWaterColor);
            myUniformData_float.set([p.surface.ice_color_rgb[0], p.surface.ice_color_rgb[1], p.surface.ice_color_rgb[2], p.surface.land_variation], offsets.surfaceIceColor);
            myUniformData_float.set([p.surface.noise_scale, p.surface.noise_octaves, 0.0, 0.0], offsets.surfaceNoise);
        }
        else
        {
            myUniformData_float.set([0.5, 0.5, 0.5, 1.0], offsets.surfaceLandColor);
        }

        // Atmosphere block (always present in JSON)
        myUniformData_float.set([p.atmosphere.color_linear_rgb[0], p.atmosphere.color_linear_rgb[1], p.atmosphere.color_linear_rgb[2], (p.atmosphere.present != 0) ? 1.0 : 0.0], offsets.atmosphereColor);
        myUniformData_float.set([p.atmosphere.thickness_rel, p.atmosphere.density, 0.0, 0.0], offsets.atmosphereParams);

        // Gas block: neutral fallback when missing
        if (p.has_gas)
        {
            myUniformData_float.set([p.gas.band_color_a_rgb[0], p.gas.band_color_a_rgb[1], p.gas.band_color_a_rgb[2], p.gas.band_count], offsets.gasBandColorA);
            myUniformData_float.set([p.gas.band_color_b_rgb[0], p.gas.band_color_b_rgb[1], p.gas.band_color_b_rgb[2], p.gas.turbulence], offsets.gasBandColorB);
        }
        else
        {
            myUniformData_float.set([0.5, 0.5, 0.5, 8.0], offsets.gasBandColorA);
            myUniformData_float.set([0.7, 0.7, 0.7, 0.3], offsets.gasBandColorB);
        }

        // Terrain genome and the noise offsets
        for (let i = 0; i < 10; i++)
        {
            myUniformData_float.set(p.genome.params.slice(i * 4, i * 4 + 4), offsets["genome" + i]);
        }
        myUniformData_float.set([p.genome.atmosphere_factor, 0.0, 0.0, 0.0], offsets.genomeExtra);
        myUniformData_float.set([seedToOffset(p.seed, 1), seedToOffset(p.seed, 2), seedToOffset(p.seed, 3), 0.0], offsets.terrainSeed0);
        myUniformData_float.set([seedToOffset(p.seed, 4), seedToOffset(p.seed, 5), seedToOffset(p.seed, 6), 0.0], offsets.terrainSeed1);

        // Star block
        myUniformData_float.set([p.star.color_linear_rgb[0], p.star.color_linear_rgb[1], p.star.color_linear_rgb[2], p.star.luminosity_relative], offsets.starColor);

        // Tint the light by the host star's colour, partially white balanced. Ambient is left near-black.
        for (let i = 0; i < 3; i++)
        {
            const tinted = 1.0 + (p.star.color_linear_rgb[i] - 1.0) * STAR_LIGHT_TINT;
            lightDiffuse[i] = tinted;
            lightSpecular[i] = tinted;
        }

        // Scalars (gaseousBlend, seed, classification packed as floats)
        myUniformData_float.set([p.gaseous_blend, p.seed, p.classification, 0.0], offsets.planetScalars);

        // Cloud block (rendered on the atmosphere shell). coverage 0 = none.
        myUniformData_float.set([p.clouds.color_rgb[0], p.clouds.color_rgb[1], p.clouds.color_rgb[2], p.clouds.coverage], offsets.cloudColor);
        myUniformData_float.set([p.clouds.opacity, p.clouds.reflectivity, (bAtmosphere == true) ? 1.0 : 0.0, 0.0], offsets.cloudParams);
    }

    myUniformData_float.set(lightAmbient, offsets.lightAmbient);
    myUniformData_float.set(lightDiffuse, offsets.lightDiffuse);
    myUniformData_float.set(lightSpecular, offsets.lightSpecular);
    myUniformData_float.set(lightPosition, offsets.lightPosition);

    myUniformData_float.set(starModelMatrix, offsets.starModelMatrix);

    //-------------------- APPENDED MATRIX UNIFORMS (WGSL has no inverse()) --------------------
    // normalMatrix = transpose(inverse(viewMatrix * modelMatrix))
    const modelViewMatrix = mat4.create();
    const normalMatrix = mat4.create();
    mat4.multiply(modelViewMatrix, viewMatrix, modelMatrix);
    mat4.invert(normalMatrix, modelViewMatrix);
    mat4.transpose(normalMatrix, normalMatrix);

    // starNormalMatrix = transpose(inverse(viewMatrix * starModelMatrix))
    const starModelViewMatrix = mat4.create();
    const starNormalMatrix = mat4.create();
    mat4.multiply(starModelViewMatrix, viewMatrix, starModelMatrix);
    mat4.invert(starNormalMatrix, starModelViewMatrix);
    mat4.transpose(starNormalMatrix, starNormalMatrix);

    // inverseViewProjectionMatrix = inverse(projectionMatrix * viewMatrix) (skybox view direction)
    const inverseViewProjectionMatrix = mat4.create();
    mat4.multiply(inverseViewProjectionMatrix, perspectiveProjectionMatrix, viewMatrix);
    mat4.invert(inverseViewProjectionMatrix, inverseViewProjectionMatrix);

    myUniformData_float.set(normalMatrix, offsets.normalMatrix);
    myUniformData_float.set(starNormalMatrix, offsets.starNormalMatrix);
    myUniformData_float.set(inverseViewProjectionMatrix, offsets.inverseViewProjectionMatrix);

    //log the packed values once per planet change (to compare with the Vulkan build)
    if (bUniformLogPending == true)
    {
        bUniformLogPending = false;
        console.log("updateUniformBuffer: [" + (g_currentPlanet + 1) + "/" + g_planets.length + "]" +
                    " lightAmbient " + formatVec4(myUniformData_float, offsets.lightAmbient) +
                    " lightDiffuse " + formatVec4(myUniformData_float, offsets.lightDiffuse) +
                    " lightSpecular " + formatVec4(myUniformData_float, offsets.lightSpecular) +
                    " lightPosition " + formatVec4(myUniformData_float, offsets.lightPosition) +
                    "\n  materialShininess " + myUniformData_float[offsets.materialShininess].toFixed(4) +
                    " lKeyPressed " + myUniformData_uint[offsets.lKeyPressed] +
                    " timeSeconds " + myUniformData_float[offsets.timeSeconds].toFixed(4) +
                    "\n  surfaceLandColor " + formatVec4(myUniformData_float, offsets.surfaceLandColor) +
                    " surfaceWaterColor " + formatVec4(myUniformData_float, offsets.surfaceWaterColor) +
                    " surfaceIceColor " + formatVec4(myUniformData_float, offsets.surfaceIceColor) +
                    " surfaceNoise " + formatVec4(myUniformData_float, offsets.surfaceNoise) +
                    "\n  atmosphereColor " + formatVec4(myUniformData_float, offsets.atmosphereColor) +
                    " atmosphereParams " + formatVec4(myUniformData_float, offsets.atmosphereParams) +
                    " gasBandColorA " + formatVec4(myUniformData_float, offsets.gasBandColorA) +
                    " gasBandColorB " + formatVec4(myUniformData_float, offsets.gasBandColorB) +
                    "\n  starColor " + formatVec4(myUniformData_float, offsets.starColor) +
                    " planetScalars " + formatVec4(myUniformData_float, offsets.planetScalars) +
                    " starWorldPos " + formatVec4(myUniformData_float, offsets.starModelMatrix + 12) +
                    " starVisualRadius " + myUniformData_float[offsets.starModelMatrix].toFixed(4) +
                    "\n  cloudColor " + formatVec4(myUniformData_float, offsets.cloudColor) +
                    " cloudParams " + formatVec4(myUniformData_float, offsets.cloudParams));
    }

    // write uniform buffer
    queue.writeBuffer(buffer_myUniformData, 0, myUniformData_float, 0, myUniformData_float.length);
}

// Port of updateTextGeometry in Vk.cpp: refills the text position / texcoord buffers with glyph quads
// for _str, laid out from the top-left corner, and for _timingStr, laid out from the bottom-left corner.
// Unused vertices are zero (degenerate triangles).
// Pixel coordinates are converted to WebGPU NDC, whose Y axis points up (Vulkan's points down):
//   nx = x / width * 2 - 1,  ny = 1 - y / height * 2
function updateTextGeometry(_str, _timingStr)
{
    //code
    if (buffer_position_text == null || buffer_texcoord_text == null || g_atlasCellW == 0)
    {
        return;
    }

    // new typed arrays are zero filled, as the memset() of the unused tail in Vk.cpp
    const text_position = new Float32Array(TEXT_MAX_VERTS * 2);
    const text_texcoord = new Float32Array(TEXT_MAX_VERTS * 2);
    let vcount = appendTextGeometry(text_position, text_texcoord, 0, _str, 12.0 * g_pixelRatio);

    const lineCount = _timingStr.split("\n").length;
    const textScale = TEXT_SCALE * g_pixelRatio / g_atlasPixelRatio;
    const timingY = canvas.height - 12.0 * g_pixelRatio - lineCount * g_atlasCellH * textScale * 1.15;
    appendTextGeometry(text_position, text_texcoord, vcount, _timingStr.substring(0, TIMING_MAX_CHARS), timingY);

    // write text vertex buffers
    queue.writeBuffer(buffer_position_text, 0, text_position, 0, text_position.length);
    queue.writeBuffer(buffer_texcoord_text, 0, text_texcoord, 0, text_texcoord.length);
}

// Writes the glyph quads of _str into the arrays from vertex _vcount on, starting at pixel row _startY.
// Returns the new vertex count.
function appendTextGeometry(_position, _texcoord, _vcount, _str, _startY)
{
    //code
    let vcount = _vcount;

    //atlas pixels -> canvas pixels
    const textScale = TEXT_SCALE * g_pixelRatio / g_atlasPixelRatio;
    const scaleW = g_atlasCellW * textScale;
    const scaleH = g_atlasCellH * textScale;
    const startX = 14.0 * g_pixelRatio;     //left margin, canvas pixels
    let penX = startX;
    let penY = _startY;
    const invW = 1.0 / parseFloat(canvas.width);
    const invH = 1.0 / parseFloat(canvas.height);

    for (let i = 0; i < _str.length && (vcount + 6) <= TEXT_MAX_VERTS; i++)
    {
        const c = _str.charCodeAt(i);
        if (c == 10)                    //'\n': carriage return + line feed
        {
            penX = startX;
            penY += scaleH * 1.15;
            continue;
        }
        if (c < 32 || c > 126)          //skip other characters; advance a little
        {
            penX += scaleW * 0.5;
            continue;
        }
        const g = g_glyphs[c - 32];

        const x0 = penX;
        const y0 = penY;
        const x1 = penX + scaleW;
        const y1 = penY + scaleH;

        const nx0 = x0 * invW * 2.0 - 1.0;
        const ny0 = 1.0 - y0 * invH * 2.0;
        const nx1 = x1 * invW * 2.0 - 1.0;
        const ny1 = 1.0 - y1 * invH * 2.0;

        // two triangles: (top-left, top-right, bottom-right), (top-left, bottom-right, bottom-left)
        _position.set([nx0, ny0, nx1, ny0, nx1, ny1, nx0, ny0, nx1, ny1, nx0, ny1], vcount * 2);
        _texcoord.set([g.u0, g.v0, g.u1, g.v0, g.u1, g.v1, g.u0, g.v0, g.u1, g.v1, g.u0, g.v1], vcount * 2);
        vcount += 6;

        penX += g.advance * textScale;
    }

    return vcount;
}

function update()
{
    //code
    // Smooth planet rotation driven by Q (CCW) / E (CW) (port of update() in Vk.cpp):
    //   1. Compute dt since last update.
    //   2. Determine target velocity from the current key state.
    //   3. Exponentially ease the current velocity toward that target.
    //   4. Integrate angle from velocity.

    // 1. dt (performance.now() in place of GetTickCount64())
    const nowMs = performance.now();
    if (gLastUpdateTickMs == 0)
    {
        gLastUpdateTickMs = nowMs;      //prime on first call
    }
    let dt = (nowMs - gLastUpdateTickMs) * 0.001;
    gLastUpdateTickMs = nowMs;

    // Clamp dt so a long stall (debugger break, hidden tab, etc.) doesn't cause a giant rotation jump
    if (dt > 0.1)
    {
        dt = 0.1;
    }

    // 2. Target velocity from currently held keys. bKeyQPressed / bKeyEPressed are kept by keyDown / keyUp
    //    and cleared by onBlur, so background presses don't rotate (gbActiveWindow in Vk.cpp).
    let targetVel = 0.0;
    if (bKeyQPressed == true)
    {
        targetVel -= PLANET_ROT_RATE;
    }
    if (bKeyEPressed == true)
    {
        targetVel += PLANET_ROT_RATE;
    }

    // 3. Exponential ease toward target
    const easeT = 1.0 - Math.exp(-PLANET_ROT_SMOOTHING * dt);
    gPlanetAngVel += (targetVel - gPlanetAngVel) * easeT;

    // 4. Integrate. Snap tiny residual velocity to zero so the planet fully stops after release.
    if (Math.abs(gPlanetAngVel) < 1e-4 && targetVel == 0.0)
    {
        gPlanetAngVel = 0.0;
    }
    anglePlanet += gPlanetAngVel * dt;

    // Wall-clock seconds since the first update (skybox star twinkle)
    if (gStartTickMs == 0)
    {
        gStartTickMs = nowMs;
    }
    timeSeconds = (nowMs - gStartTickMs) * 0.001;
}

function uninitialize()
{
    //code
    // 1. Use animation frame id for safe animation cancellation and uninitialize
    if (animationFrameId != null)
    {
        cancelAnimationFrame(animationFrameId);
        animationFrameId = null;
    }

    unwatchPixelRatio();

    //destroy HDR color and depth textures
    destroyRenderTargets();

    //destroy GPU timing resources
    if (querySet_timing != null)
    {
        querySet_timing.destroy();
        querySet_timing = null;
    }

    if (buffer_timingResolve != null)
    {
        buffer_timingResolve.destroy();
        buffer_timingResolve = null;
    }

    if (buffer_timingRead != null)
    {
        buffer_timingRead.destroy();
        buffer_timingRead = null;
    }

    //destroy terrain textures and buffers
    if (texture_terrainNormal != null)
    {
        texture_terrainNormal.destroy();
        texture_terrainNormal = null;
    }

    if (texture_terrainMask != null)
    {
        texture_terrainMask.destroy();
        texture_terrainMask = null;
    }

    if (texture_detail != null)
    {
        texture_detail.destroy();
        texture_detail = null;
    }

    if (buffer_terrainHeight != null)
    {
        buffer_terrainHeight.destroy();
        buffer_terrainHeight = null;
    }

    if (buffer_terrainHistogram != null)
    {
        buffer_terrainHistogram.destroy();
        buffer_terrainHistogram = null;
    }

    if (buffer_terrainLevels != null)
    {
        buffer_terrainLevels.destroy();
        buffer_terrainLevels = null;
    }

    sampler_terrain = null;
    bindingGroup_terrain = null;
    bindingGroup_bake = null;
    bindingGroups_terrainMip = null;
    compute_pipeline_bakeHeight = null;
    compute_pipeline_histogramHeight = null;
    compute_pipeline_quantileHeight = null;
    compute_pipeline_histogramIce = null;
    compute_pipeline_quantileIce = null;
    compute_pipeline_bakeFinal = null;
    compute_pipeline_mip = null;
    g_bakedPlanet = null;

    //destroy font atlas texture (the sampler and bind groups have no destroy(); they are released with the device)
    if (texture_fontAtlas != null)
    {
        texture_fontAtlas.destroy();
        texture_fontAtlas = null;
    }

    //destroy buffers
    if (buffer_texcoord_text != null)
    {
        buffer_texcoord_text.destroy();
        buffer_texcoord_text = null;
    }

    if (buffer_position_text != null)
    {
        buffer_position_text.destroy();
        buffer_position_text = null;
    }

    if (buffer_myUniformData != null)
    {
        buffer_myUniformData.destroy();
        buffer_myUniformData = null;
    }

    if (buffer_index_sphere != null)
    {
        buffer_index_sphere.destroy();
        buffer_index_sphere = null;
    }

    if (buffer_normal_sphere != null)
    {
        buffer_normal_sphere.destroy();
        buffer_normal_sphere = null;
    }

    if (buffer_position_sphere != null)
    {
        buffer_position_sphere.destroy();
        buffer_position_sphere = null;
    }

    // 2. unconfigure / destroy the context
    if (context != null)
    {
        context.unconfigure();
        context = null;
        canvasFormat = null;
    }

    // 3. Destroy the device
    if (device != null)
    {
        device.destroy();
        device = null;
        queue = null;
        buffer_position_sphere = null;
        buffer_normal_sphere = null;
        buffer_index_sphere = null;
        render_pipeline_planet = null;
        render_pipeline_skybox = null;
        render_pipeline_atmosphere = null;
        render_pipeline_star = null;
        render_pipeline_starGlow = null;
        render_pipeline_text = null;
        buffer_myUniformData = null;
        bindingGroup_myUniformData = null;
        buffer_position_text = null;
        buffer_texcoord_text = null;
        texture_fontAtlas = null;
        sampler_fontAtlas = null;
        bindingGroup_fontAtlas = null;
        perspectiveProjectionMatrix = null;
        numIndices_sphere = 0;
        render_pipeline_post = null;
        bindGroupLayout_post = null;
        bindingGroup_post = null;
        bTimingReadPending = false;
        gTimings = null;
    }

    console.log("Uninitialization completed!");
}

//keyboard event listener
function keyDown(event)
{
    //code
    switch (event.key)      //event.keyCode is deprecated
    {
        case "f":
        case "F":
            toggleFullscreen();
            break;
        case "l":
        case "L":
            if (bLight == false)
            {
                bLight = true;
            }
            else
            {
                bLight = false;
            }
            break;
        case "c":
        case "C":
            // Toggle the atmosphere shell (which also carries the clouds)
            if (bAtmosphere == false)
            {
                bAtmosphere = true;
            }
            else
            {
                bAtmosphere = false;
            }
            break;
        case "t":
        case "T":
            // GPU time of the scene and post passes
            bShowTiming = (bShowTiming == false);
            gTimings = null;
            break;
        case "r":
        case "R":
            // Hot-reload planets.json without reloading the page (async; frames keep rendering meanwhile)
            reloadPlanetsJson();
            break;
        case "q":
        case "Q":
            // Q / E are not acted on here: update() reads the key state every frame so the spin is smooth
            // and frame-rate independent (GetAsyncKeyState() polling in Vk.cpp)
            bKeyQPressed = true;
            break;
        case "e":
        case "E":
            bKeyEPressed = true;
            break;
        case "ArrowLeft":
            // Previous planet (wraps around). preventDefault() stops the arrow from scrolling the page.
            event.preventDefault();
            if (g_planets.length > 0)
            {
                g_currentPlanet = (g_currentPlanet - 1 + g_planets.length) % g_planets.length;
                logCurrentPlanet();
            }
            break;
        case "ArrowRight":
            // Next planet (wraps around). preventDefault() stops the arrow from scrolling the page.
            event.preventDefault();
            if (g_planets.length > 0)
            {
                g_currentPlanet = (g_currentPlanet + 1) % g_planets.length;
                logCurrentPlanet();
            }
            break;
        case "Escape":
            uninitialize();
            window.close();     //not all browsers follow this
            break;
    }
}

function keyUp(event)
{
    //code
    switch (event.key)
    {
        case "q":
        case "Q":
            bKeyQPressed = false;
            break;
        case "e":
        case "E":
            bKeyEPressed = false;
            break;
    }
}

// Window lost focus: keyup events will not arrive, so forget the held keys and end any drag
// (Vk.cpp ignores Q / E while the window is inactive)
function onBlur()
{
    //code
    bKeyQPressed = false;
    bKeyEPressed = false;
    bMouseDragging = false;
}

//mouse event listeners (orbital camera)
//LMB down on the canvas starts a drag
function mouseDown(event)
{
    //code
    if (event.button == 0)
    {
        event.preventDefault();     //no text selection / drag image while orbiting
        bMouseDragging = true;
        gLastMouseX = event.clientX;
        gLastMouseY = event.clientY;
    }
}

//drag right -> orbit one way; drag down -> tilt
function mouseMove(event)
{
    //code
    if (bMouseDragging == true)
    {
        const x = event.clientX;
        const y = event.clientY;
        const dx = x - gLastMouseX;
        const dy = y - gLastMouseY;
        gLastMouseX = x;
        gLastMouseY = y;

        gCamYaw -= dx * CAM_ORBIT_SENS;
        gCamPitch += dy * CAM_ORBIT_SENS;

        // Clamp pitch away from the poles so lookAt's up vector never becomes parallel to the view direction
        if (gCamPitch > CAM_PITCH_LIMIT)
        {
            gCamPitch = CAM_PITCH_LIMIT;
        }
        if (gCamPitch < -CAM_PITCH_LIMIT)
        {
            gCamPitch = -CAM_PITCH_LIMIT;
        }
    }
}

function mouseUp(event)
{
    //code
    if (event.button == 0)
    {
        bMouseDragging = false;
    }
}

//wheel zoom: one CAM_ZOOM_STEP per wheel event (WM_MOUSEWHEEL handles one per message as well)
function mouseWheel(event)
{
    //code
    event.preventDefault();     //do not scroll the page

    if (event.deltaY < 0)
    {
        gCamDistance *= CAM_ZOOM_STEP;      //scroll up = zoom in
    }
    else if (event.deltaY > 0)
    {
        gCamDistance /= CAM_ZOOM_STEP;      //scroll down = zoom out
    }

    if (gCamDistance < CAM_MIN_DIST)
    {
        gCamDistance = CAM_MIN_DIST;
    }
    if (gCamDistance > CAM_MAX_DIST)
    {
        gCamDistance = CAM_MAX_DIST;
    }
}

function degToRad(degrees)
{
    //code
    return (degrees * Math.PI / 180.0);
}

// "(x, y, z, w)" of 4 consecutive floats starting at _index, for the uniform log
function formatVec4(_floatArray, _index)
{
    //code
    return "(" + _floatArray[_index].toFixed(4) + ", " + _floatArray[_index + 1].toFixed(4) + ", " +
           _floatArray[_index + 2].toFixed(4) + ", " + _floatArray[_index + 3].toFixed(4) + ")";
}
