var canvas = null;
var bFullscreen = false;

var canvas_original_width;
var canvas_original_height;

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
let depthTexture = null;

//sphere related variables
var numIndices_sphere = 0;

//lighting related variables
var bLight = false;
var bAtmosphere = false;    //'C' toggles the atmosphere shell (and its clouds)

//text HUD related variables (port of the font atlas / text vertex buffer globals of Vk.cpp)
//g_glyphs[i] = {u0, v0, u1, v1, advance} for the 95 printable ASCII chars (32..126):
//the glyph's cell rect in atlas UV space and the pen step in pixels.
var g_glyphs = [];
var g_atlasCellW = 0;               //cell (and quad) size in pixels
var g_atlasCellH = 0;
var g_atlasW = 0;
var g_atlasH = 0;
const TEXT_MAX_CHARS = 128;
const TEXT_MAX_VERTS = TEXT_MAX_CHARS * 6;
const TEXT_SCALE = 0.85;            //glyph size multiplier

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
    canvas = document.getElementById("SDJ : WebGPU");
    if (!canvas)
        console.log("Obtaining canvas failed!!\n");
    else
        console.log("Obtaining canvas successful!!\n");

    //backup canvas dimensions
    canvas_original_width = canvas.width;
    canvas_original_height = canvas.height;

    //register event handlers
    window.addEventListener("resize", resize, false);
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
    device = await adapter.requestDevice();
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
        document.title = "SDJ - WebGPU  |  <no planets loaded>";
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
    document.title = "SDJ - WebGPU  |  " + p.name + "  [" + clsStr + "]  (" + (g_currentPlanet + 1) + " / " + g_planets.length + ")";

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

    for (let i = 0; i < planetsArr.length; i++)
    {
        const node = planetsArr[i];
        if (isJsonObject(node) == false)
        {
            continue;
        }
        planets.push(parsePlanet(node));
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
function parsePlanet(_node)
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
    "struct MyUniformData" +
    "{" +
        //mvp uniforms
        "modelMatrix: mat4x4<f32>," +
        "viewMatrix: mat4x4<f32>," +
        "projectionMatrix: mat4x4<f32>," +
        //lighting uniforms
        "lightAmbient: vec4<f32>," +
        "lightDiffuse: vec4<f32>," +
        "lightSpecular: vec4<f32>," +
        "lightPosition: vec4<f32>," +
        //material uniforms
        "materialAmbient: vec4<f32>," +
        "materialDiffuse: vec4<f32>," +
        "materialSpecular: vec4<f32>," +
        "materialShininess: f32," +
        //key press uniform
        "lKeyPressed: u32," +
        //wall-clock seconds since start (star twinkle), then padding to the 16 byte boundary
        "timeSeconds: f32," +
        "_pad_after_time: f32," +
        //planet / star / atmosphere / gas params
        "surfaceLandColor: vec4<f32>," +
        "surfaceWaterColor: vec4<f32>," +
        "surfaceIceColor: vec4<f32>," +
        "surfaceNoise: vec4<f32>," +
        "atmosphereColor: vec4<f32>," +
        "atmosphereParams: vec4<f32>," +
        "gasBandColorA: vec4<f32>," +
        "gasBandColorB: vec4<f32>," +
        "starColor: vec4<f32>," +
        "planetScalars: vec4<f32>," +
        //host star world transform
        "starModelMatrix: mat4x4<f32>," +
        //cloud params
        "cloudColor: vec4<f32>," +
        "cloudParams: vec4<f32>," +
        //appended for WebGPU (WGSL has no inverse(), hence computed on CPU)
        "normalMatrix: mat4x4<f32>," +
        "starNormalMatrix: mat4x4<f32>," +
        "inverseViewProjectionMatrix: mat4x4<f32>," +
    "};" +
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
    "struct MyUniformData" +
    "{" +
        //mvp uniforms
        "modelMatrix: mat4x4<f32>," +
        "viewMatrix: mat4x4<f32>," +
        "projectionMatrix: mat4x4<f32>," +
        //lighting uniforms
        "lightAmbient: vec4<f32>," +
        "lightDiffuse: vec4<f32>," +
        "lightSpecular: vec4<f32>," +
        "lightPosition: vec4<f32>," +
        //material uniforms
        "materialAmbient: vec4<f32>," +
        "materialDiffuse: vec4<f32>," +
        "materialSpecular: vec4<f32>," +
        "materialShininess: f32," +
        //key press uniform
        "lKeyPressed: u32," +
        //wall-clock seconds since start (star twinkle), then padding to the 16 byte boundary
        "timeSeconds: f32," +
        "_pad_after_time: f32," +
        //planet / star / atmosphere / gas params
        "surfaceLandColor: vec4<f32>," +
        "surfaceWaterColor: vec4<f32>," +
        "surfaceIceColor: vec4<f32>," +
        "surfaceNoise: vec4<f32>," +
        "atmosphereColor: vec4<f32>," +
        "atmosphereParams: vec4<f32>," +
        "gasBandColorA: vec4<f32>," +
        "gasBandColorB: vec4<f32>," +
        "starColor: vec4<f32>," +
        "planetScalars: vec4<f32>," +
        //host star world transform
        "starModelMatrix: mat4x4<f32>," +
        //cloud params
        "cloudColor: vec4<f32>," +
        "cloudParams: vec4<f32>," +
        //appended for WebGPU (WGSL has no inverse(), hence computed on CPU)
        "normalMatrix: mat4x4<f32>," +
        "starNormalMatrix: mat4x4<f32>," +
        "inverseViewProjectionMatrix: mat4x4<f32>," +
    "};" +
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
    "struct MyUniformData" +
    "{" +
        //mvp uniforms
        "modelMatrix: mat4x4<f32>," +
        "viewMatrix: mat4x4<f32>," +
        "projectionMatrix: mat4x4<f32>," +
        //lighting uniforms
        "lightAmbient: vec4<f32>," +
        "lightDiffuse: vec4<f32>," +
        "lightSpecular: vec4<f32>," +
        "lightPosition: vec4<f32>," +
        //material uniforms
        "materialAmbient: vec4<f32>," +
        "materialDiffuse: vec4<f32>," +
        "materialSpecular: vec4<f32>," +
        "materialShininess: f32," +
        //key press uniform
        "lKeyPressed: u32," +
        //wall-clock seconds since start (star twinkle), then padding to the 16 byte boundary
        "timeSeconds: f32," +
        "_pad_after_time: f32," +
        //planet / star / atmosphere / gas params
        "surfaceLandColor: vec4<f32>," +
        "surfaceWaterColor: vec4<f32>," +
        "surfaceIceColor: vec4<f32>," +
        "surfaceNoise: vec4<f32>," +
        "atmosphereColor: vec4<f32>," +
        "atmosphereParams: vec4<f32>," +
        "gasBandColorA: vec4<f32>," +
        "gasBandColorB: vec4<f32>," +
        "starColor: vec4<f32>," +
        "planetScalars: vec4<f32>," +
        //host star world transform
        "starModelMatrix: mat4x4<f32>," +
        //cloud params
        "cloudColor: vec4<f32>," +
        "cloudParams: vec4<f32>," +
        //appended for WebGPU (WGSL has no inverse(), hence computed on CPU)
        "normalMatrix: mat4x4<f32>," +
        "starNormalMatrix: mat4x4<f32>," +
        "inverseViewProjectionMatrix: mat4x4<f32>," +
    "};" +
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
    //   1. Sample fBm noise (octave-controlled) in object space using triplanar
    //      projection -> seam-free, pole-free spherical height field.
    //   2. Threshold against land_fraction to get a land/water mask.
    //   3. Latitude-based ice band scaled by ice_fraction.
    //   4. Composite land + water + ice colours -> surfaceAlbedo.
    //   5. Phong lighting on top (toggleable with L).
    const fragmentShaderSourceCode_planet =
    "struct MyUniformData" +
    "{" +
        //mvp uniforms
        "modelMatrix: mat4x4<f32>," +
        "viewMatrix: mat4x4<f32>," +
        "projectionMatrix: mat4x4<f32>," +
        //lighting uniforms
        "lightAmbient: vec4<f32>," +
        "lightDiffuse: vec4<f32>," +
        "lightSpecular: vec4<f32>," +
        "lightPosition: vec4<f32>," +
        //material uniforms
        "materialAmbient: vec4<f32>," +
        "materialDiffuse: vec4<f32>," +
        "materialSpecular: vec4<f32>," +
        "materialShininess: f32," +
        //key press uniform
        "lKeyPressed: u32," +
        //wall-clock seconds since start (star twinkle), then padding to the 16 byte boundary
        "timeSeconds: f32," +
        "_pad_after_time: f32," +
        //planet / star / atmosphere / gas params
        "surfaceLandColor: vec4<f32>," +      //.xyz = land RGB,  .w = land_fraction
        "surfaceWaterColor: vec4<f32>," +     //.xyz = water RGB, .w = ice_fraction
        "surfaceIceColor: vec4<f32>," +       //.xyz = ice RGB,   .w = land_variation
        "surfaceNoise: vec4<f32>," +          //.x = scale, .y = octaves, .zw = pad
        "atmosphereColor: vec4<f32>," +
        "atmosphereParams: vec4<f32>," +
        "gasBandColorA: vec4<f32>," +
        "gasBandColorB: vec4<f32>," +         //.xyz = band B, .w = turbulence
        "starColor: vec4<f32>," +
        "planetScalars: vec4<f32>," +         //.x = gaseousBlend, .y = seed, .z = class, .w = pad
        //host star world transform
        "starModelMatrix: mat4x4<f32>," +
        //cloud params
        "cloudColor: vec4<f32>," +
        "cloudParams: vec4<f32>," +
        //appended for WebGPU (WGSL has no inverse(), hence computed on CPU)
        "normalMatrix: mat4x4<f32>," +
        "starNormalMatrix: mat4x4<f32>," +
        "inverseViewProjectionMatrix: mat4x4<f32>," +
    "};" +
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
        //bump mapping
        "var normalForLighting: vec3<f32> = normalize(input.out_transformedNormals);" +
        "var surfaceSpecMult: f32 = 0.0;" +         //multiplier on specular strength
        "var surfaceShinMult: f32 = 1.0;" +         //multiplier on materialShininess
        "if (isTerrestrial)" +
        "{" +
            //produce normals of surface noise
            "let normal: vec3<f32> = normalize(in_objectPos);" +
            "let samplePos: vec3<f32> = in_objectPos" +
                                     " + seedOffset(uMyUniformData.planetScalars.y);" +
            "let octaves: i32 = i32(uMyUniformData.surfaceNoise.y);" +
            "var baseFreq: f32 = uMyUniformData.surfaceNoise.x;" +
            "if (baseFreq <= 0.0)" +
            "{" +
                "baseFreq = 1.0;" +         //safety
            "}" +
            "let height: f32 = fbm3(samplePos, normal, octaves, baseFreq);" +
            //land / water distribution
            "let landFraction: f32 = uMyUniformData.surfaceLandColor.w;" +
            "let landThreshold: f32 = 1.0 - 2.0 * landFraction;" +
            "let landMask: f32 = smoothstep(landThreshold - 0.05," +
                                           "landThreshold + 0.05," +
                                           "height);" +
            //surface color variation
            "let landVariation: f32 = uMyUniformData.surfaceIceColor.w;" +
            "let landBase: vec3<f32> = uMyUniformData.surfaceLandColor.rgb;" +
            "let hueNoise: f32 = fbm3(samplePos * 3.0, normal, 2, baseFreq * 4.0);" +
            "let landMixed: vec3<f32> = landBase * (1.0 + landVariation * 0.5 * hueNoise);" +
            //ice pole coverage
            "let latAbs: f32 = abs(normal.y);" +
            "let iceFraction: f32 = uMyUniformData.surfaceWaterColor.w;" +
            "let iceThreshold: f32 = 1.0 - iceFraction;" +
            //tiny noise wobble
            "let iceWobble: f32 = 0.05 * snoise(samplePos.xz * 8.0);" +
            "let iceMask: f32 = smoothstep(iceThreshold - 0.05," +
                                          "iceThreshold + 0.05," +
                                          "latAbs + iceWobble);" +
            //mix water and ice
            "var surfaceAlbedo: vec3<f32> = mix(uMyUniformData.surfaceWaterColor.rgb," +
                                               "landMixed," +
                                               "landMask);" +
            "surfaceAlbedo = mix(surfaceAlbedo," +
                                "uMyUniformData.surfaceIceColor.rgb," +
                                "iceMask);" +
            "planetBaseColor = surfaceAlbedo;" +
            //bump mapping on normals for noise (excluded for water and ice coverage)
            "{" +
                "let N_obj: vec3<f32> = normal;" +
                //GLSL: (abs(N_obj.y) < 0.99) ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)
                "let tangentHint: vec3<f32> = select(vec3<f32>(1.0, 0.0, 0.0)," +
                                                    "vec3<f32>(0.0, 1.0, 0.0)," +
                                                    "abs(N_obj.y) < 0.99);" +
                "let T_obj: vec3<f32> = normalize(cross(tangentHint, N_obj));" +
                "let B_obj: vec3<f32> = cross(N_obj, T_obj);" +
                //forward-difference gradient at small offsets
                "let bumpEps: f32 = 0.012;" +
                "let hT: f32 = fbm3(samplePos + T_obj * bumpEps, normal, octaves, baseFreq);" +
                "let hB: f32 = fbm3(samplePos + B_obj * bumpEps, normal, octaves, baseFreq);" +
                "let dHdT: f32 = (hT - height) / bumpEps;" +
                "let dHdB: f32 = (hB - height) / bumpEps;" +
                "let bumpStrength: f32 = 0.06 * landMask * (1.0 - iceMask);" +
                //object-space perturbed normal
                "let N_obj_perturbed: vec3<f32> = normalize(" +
                    "N_obj - bumpStrength * (dHdT * T_obj + dHdB * B_obj)" +
                ");" +
                //transform to eye space (normalMatrix = mat3(transpose(inverse(viewMatrix * modelMatrix))), from the CPU)
                "let normalMatrix: mat3x3<f32> = mat3x3<f32>(uMyUniformData.normalMatrix[0].xyz, uMyUniformData.normalMatrix[1].xyz, uMyUniformData.normalMatrix[2].xyz);" +
                "normalForLighting = normalize(normalMatrix * N_obj_perturbed);" +
            "}" +
            //specular lighting
            "const SPEC_WATER: f32 = 0.80;" +
            "const SPEC_LAND: f32 = 0.03;" +
            "const SPEC_ICE: f32 = 0.50;" +
            "const SHIN_WATER: f32 = 1.0;" +
            "const SHIN_LAND: f32 = 0.01;" +
            "const SHIN_ICE: f32 = 0.8;" +
            "surfaceSpecMult = mix(SPEC_WATER, SPEC_LAND, landMask);" +
            "surfaceSpecMult = mix(surfaceSpecMult, SPEC_ICE, iceMask);" +
            "surfaceShinMult = mix(SHIN_WATER, SHIN_LAND, landMask);" +
            "surfaceShinMult = mix(surfaceShinMult, SHIN_ICE, iceMask);" +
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
            "let R: vec3<f32> = reflect(-L, N);" +
            "let ambient: vec3<f32> = uMyUniformData.lightAmbient.rgb * planetBaseColor;" +
            "let diffuse: vec3<f32> = uMyUniformData.lightDiffuse.rgb * planetBaseColor" +
                                   " * max(dot(L, N), 0.0);" +
            //surface adaptive reflectivity
            "let effShininess: f32 = uMyUniformData.materialShininess * surfaceShinMult;" +
            "let specular: vec3<f32> = surfaceSpecMult * uMyUniformData.lightSpecular.rgb" +
                                    " * uMyUniformData.materialSpecular.rgb" +
                                    " * pow(max(dot(R, V), 0.0), effShininess);" +
            "finalColor = ambient + diffuse + specular;" +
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
    "struct MyUniformData" +
    "{" +
        //mvp uniforms
        "modelMatrix: mat4x4<f32>," +
        "viewMatrix: mat4x4<f32>," +
        "projectionMatrix: mat4x4<f32>," +
        //lighting uniforms
        "lightAmbient: vec4<f32>," +
        "lightDiffuse: vec4<f32>," +
        "lightSpecular: vec4<f32>," +
        "lightPosition: vec4<f32>," +
        //material uniforms
        "materialAmbient: vec4<f32>," +
        "materialDiffuse: vec4<f32>," +
        "materialSpecular: vec4<f32>," +
        "materialShininess: f32," +
        //key press uniform
        "lKeyPressed: u32," +
        //wall-clock seconds since start (star twinkle, cloud drift), then padding to the 16 byte boundary
        "timeSeconds: f32," +
        "_pad_after_time: f32," +
        //planet / star / atmosphere / gas params
        "surfaceLandColor: vec4<f32>," +
        "surfaceWaterColor: vec4<f32>," +
        "surfaceIceColor: vec4<f32>," +
        "surfaceNoise: vec4<f32>," +
        "atmosphereColor: vec4<f32>," +       //.xyz = atmosphere RGB, .w = present
        "atmosphereParams: vec4<f32>," +      //.x = thickness_rel, .y = density
        "gasBandColorA: vec4<f32>," +
        "gasBandColorB: vec4<f32>," +
        "starColor: vec4<f32>," +
        "planetScalars: vec4<f32>," +
        //host star world transform
        "starModelMatrix: mat4x4<f32>," +
        //cloud params
        "cloudColor: vec4<f32>," +
        "cloudParams: vec4<f32>," +
        //appended for WebGPU (WGSL has no inverse(), hence computed on CPU)
        "normalMatrix: mat4x4<f32>," +
        "starNormalMatrix: mat4x4<f32>," +
        "inverseViewProjectionMatrix: mat4x4<f32>," +
    "};" +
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
    "struct MyUniformData" +
    "{" +
        //mvp uniforms
        "modelMatrix: mat4x4<f32>," +
        "viewMatrix: mat4x4<f32>," +
        "projectionMatrix: mat4x4<f32>," +
        //lighting uniforms
        "lightAmbient: vec4<f32>," +
        "lightDiffuse: vec4<f32>," +
        "lightSpecular: vec4<f32>," +
        "lightPosition: vec4<f32>," +
        //material uniforms
        "materialAmbient: vec4<f32>," +
        "materialDiffuse: vec4<f32>," +
        "materialSpecular: vec4<f32>," +
        "materialShininess: f32," +
        //key press uniform
        "lKeyPressed: u32," +
        //wall-clock seconds since start (star twinkle, cloud drift), then padding to the 16 byte boundary
        "timeSeconds: f32," +
        "_pad_after_time: f32," +
        //planet / star / atmosphere / gas params
        "surfaceLandColor: vec4<f32>," +
        "surfaceWaterColor: vec4<f32>," +
        "surfaceIceColor: vec4<f32>," +
        "surfaceNoise: vec4<f32>," +
        "atmosphereColor: vec4<f32>," +       //.xyz = atmosphere RGB, .w = present
        "atmosphereParams: vec4<f32>," +      //.x = thickness_rel, .y = density
        "gasBandColorA: vec4<f32>," +
        "gasBandColorB: vec4<f32>," +
        "starColor: vec4<f32>," +
        "planetScalars: vec4<f32>," +         //.y = seed
        //host star world transform
        "starModelMatrix: mat4x4<f32>," +
        //cloud params
        "cloudColor: vec4<f32>," +            //.xyz = colour, .w = coverage
        "cloudParams: vec4<f32>," +           //.x = opacity, .y = reflectivity, .z = 'C' toggle
        //appended for WebGPU (WGSL has no inverse(), hence computed on CPU)
        "normalMatrix: mat4x4<f32>," +
        "starNormalMatrix: mat4x4<f32>," +
        "inverseViewProjectionMatrix: mat4x4<f32>," +
    "};" +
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
    "struct MyUniformData" +
    "{" +
        //mvp uniforms
        "modelMatrix: mat4x4<f32>," +
        "viewMatrix: mat4x4<f32>," +
        "projectionMatrix: mat4x4<f32>," +
        //lighting uniforms
        "lightAmbient: vec4<f32>," +
        "lightDiffuse: vec4<f32>," +
        "lightSpecular: vec4<f32>," +
        "lightPosition: vec4<f32>," +
        //material uniforms
        "materialAmbient: vec4<f32>," +
        "materialDiffuse: vec4<f32>," +
        "materialSpecular: vec4<f32>," +
        "materialShininess: f32," +
        //key press uniform
        "lKeyPressed: u32," +
        //wall-clock seconds since start (star twinkle, cloud drift), then padding to the 16 byte boundary
        "timeSeconds: f32," +
        "_pad_after_time: f32," +
        //planet / star / atmosphere / gas params
        "surfaceLandColor: vec4<f32>," +
        "surfaceWaterColor: vec4<f32>," +
        "surfaceIceColor: vec4<f32>," +
        "surfaceNoise: vec4<f32>," +
        "atmosphereColor: vec4<f32>," +
        "atmosphereParams: vec4<f32>," +
        "gasBandColorA: vec4<f32>," +
        "gasBandColorB: vec4<f32>," +
        "starColor: vec4<f32>," +
        "planetScalars: vec4<f32>," +
        //host star world transform
        "starModelMatrix: mat4x4<f32>," +
        //cloud params
        "cloudColor: vec4<f32>," +
        "cloudParams: vec4<f32>," +
        //appended for WebGPU (WGSL has no inverse(), hence computed on CPU)
        "normalMatrix: mat4x4<f32>," +
        "starNormalMatrix: mat4x4<f32>," +
        "inverseViewProjectionMatrix: mat4x4<f32>," +
    "};" +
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
    "struct MyUniformData" +
    "{" +
        //mvp uniforms
        "modelMatrix: mat4x4<f32>," +
        "viewMatrix: mat4x4<f32>," +
        "projectionMatrix: mat4x4<f32>," +
        //lighting uniforms
        "lightAmbient: vec4<f32>," +
        "lightDiffuse: vec4<f32>," +
        "lightSpecular: vec4<f32>," +
        "lightPosition: vec4<f32>," +
        //material uniforms
        "materialAmbient: vec4<f32>," +
        "materialDiffuse: vec4<f32>," +
        "materialSpecular: vec4<f32>," +
        "materialShininess: f32," +
        //key press uniform
        "lKeyPressed: u32," +
        //wall-clock seconds since start (star twinkle, cloud drift), then padding to the 16 byte boundary
        "timeSeconds: f32," +
        "_pad_after_time: f32," +
        //planet / star / atmosphere / gas params
        "surfaceLandColor: vec4<f32>," +
        "surfaceWaterColor: vec4<f32>," +
        "surfaceIceColor: vec4<f32>," +
        "surfaceNoise: vec4<f32>," +
        "atmosphereColor: vec4<f32>," +
        "atmosphereParams: vec4<f32>," +
        "gasBandColorA: vec4<f32>," +
        "gasBandColorB: vec4<f32>," +
        "starColor: vec4<f32>," +
        "planetScalars: vec4<f32>," +
        //host star world transform
        "starModelMatrix: mat4x4<f32>," +
        //cloud params
        "cloudColor: vec4<f32>," +
        "cloudParams: vec4<f32>," +
        //appended for WebGPU (WGSL has no inverse(), hence computed on CPU)
        "normalMatrix: mat4x4<f32>," +
        "starNormalMatrix: mat4x4<f32>," +
        "inverseViewProjectionMatrix: mat4x4<f32>," +
    "};" +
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
    "struct MyUniformData" +
    "{" +
        //mvp uniforms
        "modelMatrix: mat4x4<f32>," +
        "viewMatrix: mat4x4<f32>," +
        "projectionMatrix: mat4x4<f32>," +
        //lighting uniforms
        "lightAmbient: vec4<f32>," +
        "lightDiffuse: vec4<f32>," +
        "lightSpecular: vec4<f32>," +
        "lightPosition: vec4<f32>," +
        //material uniforms
        "materialAmbient: vec4<f32>," +
        "materialDiffuse: vec4<f32>," +
        "materialSpecular: vec4<f32>," +
        "materialShininess: f32," +
        //key press uniform
        "lKeyPressed: u32," +
        //wall-clock seconds since start (star twinkle, cloud drift), then padding to the 16 byte boundary
        "timeSeconds: f32," +
        "_pad_after_time: f32," +
        //planet / star / atmosphere / gas params
        "surfaceLandColor: vec4<f32>," +
        "surfaceWaterColor: vec4<f32>," +
        "surfaceIceColor: vec4<f32>," +
        "surfaceNoise: vec4<f32>," +
        "atmosphereColor: vec4<f32>," +
        "atmosphereParams: vec4<f32>," +
        "gasBandColorA: vec4<f32>," +
        "gasBandColorB: vec4<f32>," +
        "starColor: vec4<f32>," +
        "planetScalars: vec4<f32>," +
        //host star world transform
        "starModelMatrix: mat4x4<f32>," +
        //cloud params
        "cloudColor: vec4<f32>," +
        "cloudParams: vec4<f32>," +
        //appended for WebGPU (WGSL has no inverse(), hence computed on CPU)
        "normalMatrix: mat4x4<f32>," +
        "starNormalMatrix: mat4x4<f32>," +
        "inverseViewProjectionMatrix: mat4x4<f32>," +
    "};" +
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
    "struct MyUniformData" +
    "{" +
        //mvp uniforms
        "modelMatrix: mat4x4<f32>," +
        "viewMatrix: mat4x4<f32>," +
        "projectionMatrix: mat4x4<f32>," +
        //lighting uniforms
        "lightAmbient: vec4<f32>," +
        "lightDiffuse: vec4<f32>," +
        "lightSpecular: vec4<f32>," +
        "lightPosition: vec4<f32>," +
        //material uniforms
        "materialAmbient: vec4<f32>," +
        "materialDiffuse: vec4<f32>," +
        "materialSpecular: vec4<f32>," +
        "materialShininess: f32," +
        //key press uniform
        "lKeyPressed: u32," +
        //wall-clock seconds since start (star twinkle, cloud drift), then padding to the 16 byte boundary
        "timeSeconds: f32," +
        "_pad_after_time: f32," +
        //planet / star / atmosphere / gas params
        "surfaceLandColor: vec4<f32>," +
        "surfaceWaterColor: vec4<f32>," +
        "surfaceIceColor: vec4<f32>," +
        "surfaceNoise: vec4<f32>," +
        "atmosphereColor: vec4<f32>," +
        "atmosphereParams: vec4<f32>," +
        "gasBandColorA: vec4<f32>," +
        "gasBandColorB: vec4<f32>," +
        "starColor: vec4<f32>," +
        "planetScalars: vec4<f32>," +
        //host star world transform
        "starModelMatrix: mat4x4<f32>," +
        //cloud params
        "cloudColor: vec4<f32>," +
        "cloudParams: vec4<f32>," +
        //appended for WebGPU (WGSL has no inverse(), hence computed on CPU)
        "normalMatrix: mat4x4<f32>," +
        "starNormalMatrix: mat4x4<f32>," +
        "inverseViewProjectionMatrix: mat4x4<f32>," +
    "};" +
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

    // -------------------- SPHERE: Mesh, Position Buffer, Normal Buffer, Index Buffer --------------------
    // Generate sphere mesh (radius 0.5 matches the mesh of Sphere.dll used by the Vulkan renderer)
    const sphere = new Mesh();
    makeSphere(sphere, 0.5, 20, 20);

    // Arrays returned by getMeshData() are over-allocated and zero padded, hence use only the filled part
    const sphereData = sphere.getMeshData();
    const numVertices_sphere = sphere.getVertexCount();
    numIndices_sphere = sphere.getIndexCount();

    const sphere_vertex_position = sphereData.verticesArray.subarray(0, numVertices_sphere * 3);
    const sphere_vertex_normal = sphereData.normalsArray.subarray(0, numVertices_sphere * 3);

    // queue.writeBuffer() needs a byte size which is a multiple of 4, hence upload an even number of Uint16 indices
    // (the extra index, if any, is never drawn as drawIndexed() uses numIndices_sphere)
    const numIndicesToUpload_sphere = numIndices_sphere + (numIndices_sphere % 2);
    const sphere_element_index = sphereData.indicesArray.subarray(0, numIndicesToUpload_sphere);

    //position buffer for sphere
    buffer_position_sphere = createVertexBuffer(sphere_vertex_position, GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST);

    //normal buffer for sphere
    buffer_normal_sphere = createVertexBuffer(sphere_vertex_normal, GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST);

    //index buffer for sphere
    buffer_index_sphere = createIndexBuffer(sphere_element_index, GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST);

    // -------------------- MyUniformData: Bind Group Layout, Uniform Buffer, Bind Group --------------------
    //Uniform Sizes (first 576 bytes are the exact MyUniformData layout of Vk.cpp)
    // 3 mat4 (192 bytes) + 7 vec4 (112 bytes) + materialShininess, lKeyPressed, timeSeconds, _pad_after_time (16 bytes)
    // + 10 vec4 planet params (160 bytes) + starModelMatrix (64 bytes) + cloudColor, cloudParams (32 bytes) = 576 bytes
    // + normalMatrix, starNormalMatrix, inverseViewProjectionMatrix (192 bytes) = 768 bytes
    const myUniformDataSize = (4 * 16 * 3) + (4 * 4 * 7) + 4 + 4 + 4 + 4 + (4 * 4 * 10) + (4 * 16) + (4 * 4 * 2) + (4 * 16 * 3);

    //bind group layout entry (type = GPUBindGroupLayoutEntry)
    //MyUniformData is used by both vertex and fragment shaders
    const bindGroupLayout_myUniformData = createBindGroupLayoutForUniform(0, GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, "uniform");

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

    // -------------------- SKYBOX: Pipeline --------------------
    // no vertex buffers (VERTEX_LAYOUT_NONE), cull none, no blend, depth test off (compare always) / write off
    render_pipeline_skybox = createRenderPipeline(pipelineLayout, shaderModule_vertexShader_skybox, shaderModule_fragmentShader_skybox, [], "none", null, false, "always");

    // -------------------- PLANET: Pipeline --------------------
    // position + normal buffers (VERTEX_LAYOUT_SPHERE), cull none, no blend, depth less-equal / write on
    render_pipeline_planet = createRenderPipeline(pipelineLayout, shaderModule_vertexShader_planet, shaderModule_fragmentShader_planet, [positionVertexBufferLayout, normalVertexBufferLayout], "none", null, true, "less-equal");

    // -------------------- ATMOSPHERE: Pipeline --------------------
    // BLEND_MODE_PREMULTIPLIED: out = src.rgb + dst.rgb * (1 - src.a) (type = GPUBlendState)
    // lets one shell carry both occluding clouds (alpha hides the surface) and additive scattering glow
    const blendState_premultiplied =
    {
        color: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
        alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
    };
    // sphere buffers, cull back, premultiplied blend, depth less-equal / write off
    render_pipeline_atmosphere = createRenderPipeline(pipelineLayout, shaderModule_vertexShader_atmosphere, shaderModule_fragmentShader_atmosphere, [positionVertexBufferLayout, normalVertexBufferLayout], "back", blendState_premultiplied, false, "less-equal");

    // -------------------- STAR: Pipeline --------------------
    // sphere buffers (star.vert only reads location 0), cull back, no blend, depth less-equal / write on
    render_pipeline_star = createRenderPipeline(pipelineLayout, shaderModule_vertexShader_star, shaderModule_fragmentShader_star, [positionVertexBufferLayout, normalVertexBufferLayout], "back", null, true, "less-equal");

    // -------------------- STAR GLOW: Pipeline --------------------
    // BLEND_MODE_ADDITIVE: out = src.rgb + dst.rgb (type = GPUBlendState)
    const blendState_additive =
    {
        color: { srcFactor: "one", dstFactor: "one", operation: "add" },
        alpha: { srcFactor: "one", dstFactor: "zero", operation: "add" },
    };
    // sphere buffers, cull back, additive blend, depth less-equal / write off
    // (brightens the star and the sky, but is still occluded by the planet)
    render_pipeline_starGlow = createRenderPipeline(pipelineLayout, shaderModule_vertexShader_starGlow, shaderModule_fragmentShader_starGlow, [positionVertexBufferLayout, normalVertexBufferLayout], "back", blendState_additive, false, "less-equal");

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
    render_pipeline_text = createRenderPipeline(pipelineLayout_text, shaderModule_vertexShader_text, shaderModule_fragmentShader_text, [positionVertexBufferLayout_text, texcoordVertexBufferLayout_text], "none", blendState_alpha, false, "always");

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

// Parameterised like createPipeline() in Vk.cpp: all pipelines share the pipeline layout, the color format
// and the depth format; they only differ in shader modules, vertex buffer layouts, cull mode, blend state
// and depth test / write.
// _vertexBufferLayouts: [] for no vertex buffers (skybox), [position, normal] for the sphere, [position, texcoord] for text
// _blendState: null for opaque (BLEND_MODE_NONE), otherwise a GPUBlendState
// _depthCompare: "always" when depth test is disabled, "less-equal" otherwise (as Vk.cpp)
function createRenderPipeline(_pipelineLayout, _vertexShaderModule, _fragmentShaderModule, _vertexBufferLayouts, _cullMode, _blendState, _depthWriteEnabled, _depthCompare)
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
        format: canvasFormat,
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
        format: "depth24plus-stencil8",
    };

    // Create PSO (GPURenderPipelineDescriptor)
    const pipelineDescriptor =
    {
        layout: _pipelineLayout,
        vertex: vertexShaderState,
        fragment: fragmentShaderState,
        primitive: primitiveState,
        depthStencil: depthStencilState,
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
    const FONT_HEIGHT = 32;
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

function resize()
{
    //code
    if (bFullscreen == true)
    {
        canvas.width = window.innerWidth;
        canvas.height = window.innerHeight;
    }
    else
    {
        canvas.width = canvas_original_width;
        canvas.height = canvas_original_height;
    }

    //depth texture
    if (device != null)
    {
        if (depthTexture != null)
        {
            depthTexture.destroy();
            depthTexture = null;
        }

        //To create a depth texture, we need a depth texture descriptor
        const depthTextureDescriptor =
        {
            size: [canvas.width, canvas.height, 1],
            dimension: "2d",
            format: "depth24plus-stencil8",
            usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
        };

        //create depth texture using the above descriptor
        depthTexture = device.createTexture(depthTextureDescriptor);
        if (depthTexture == null)
        {
            console.log("depthTexture creation failed!!\n");
            throw Error("depthTexture creation failed!!");
        }
        else
        {
            console.log("depthTexture created!!\n");
        }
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

    // Create renderpass color attachment (GPURenderpassColorAttachment)
    const renderpassColorAttachment =
    {
        view: context.getCurrentTexture().createView(),
        clearValue: clearColor,
        loadOp: "clear",
        storeOp: "store",
    };

    // Create Renderpass depth attachment
    const renderpassDepthAttachment =
    {
        view: depthTexture.createView(),
        depthClearValue: 1.0,
        depthLoadOp: "clear",
        depthStoreOp: "store",
        stencilClearValue: 0,
        stencilLoadOp: "clear",
        stencilStoreOp: "store",
    };

    // Create renderpass descriptor. (type GPURenderpassDescriptor)
    const renderpassDescriptor =
    {
        colorAttachments: [renderpassColorAttachment],
        depthStencilAttachment: renderpassDepthAttachment,
    };

    // write uniform buffer
    updateUniformBuffer();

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
    updateTextGeometry(label);

    //-------------------- Start Renderpass --------------------
    const renderpassEncoder = commandEncoder.beginRenderPass(renderpassDescriptor);

    // set encoder properties
    renderpassEncoder.setViewport(0, 0, canvas.width, canvas.height, 0, 1);
    renderpassEncoder.setScissorRect(0, 0, canvas.width, canvas.height);

    // All 3D pipelines share the same pipeline layout, so one bind group binding covers them all
    // (the text pipeline, drawn last, binds its own atlas bind group)
    renderpassEncoder.setBindGroup(0, bindingGroup_myUniformData);

    //-------------------- DRAW SKYBOX --------------------
    // fullscreen triangle, depth test off. No vertex buffers; the vertex shader emits the corners from vertex_index.
    renderpassEncoder.setPipeline(render_pipeline_skybox);

    //draw
    renderpassEncoder.draw(3, 1, 0, 0);

    //-------------------- DRAW PLANET --------------------
    renderpassEncoder.setPipeline(render_pipeline_planet);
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

    //-------------------- DRAW TEXT --------------------
    // Own bind group (atlas texture + sampler) and own position / texcoord buffers.
    // Always draws TEXT_MAX_VERTS; glyphs past the current label are degenerate (zero) triangles.
    renderpassEncoder.setPipeline(render_pipeline_text);
    renderpassEncoder.setBindGroup(0, bindingGroup_fontAtlas);
    renderpassEncoder.setVertexBuffer(0, buffer_position_text);
    renderpassEncoder.setVertexBuffer(1, buffer_texcoord_text);

    //draw
    renderpassEncoder.draw(TEXT_MAX_VERTS, 1, 0, 0);

    //-------------------- End Renderpass --------------------
    renderpassEncoder.end();

    // Finish the command encoder. There can be multiple command encoders (we currently have one) and Submit the command encoder(s) to the queue
    queue.submit([commandEncoder.finish()]);

    // Start animation loop
    animationFrameId = requestAnimationFrame(display);

    // update
    update();
}

function updateUniformBuffer()
{
    //code
    // CPU side copy of MyUniformData: one ArrayBuffer with a float view (matrices, vectors, scalars)
    // and a uint view (lKeyPressed). Indices below are in 4 byte elements (byte offset / 4).
    // A new ArrayBuffer is zero filled, as the memset() in Vk.cpp.
    const myUniformData = new ArrayBuffer(buffer_myUniformData.size);
    const myUniformData_float = new Float32Array(myUniformData);
    const myUniformData_uint = new Uint32Array(myUniformData);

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

    myUniformData_float.set(modelMatrix, 0);                    //modelMatrix (offset 0)
    myUniformData_float.set(viewMatrix, 16);                    //viewMatrix (offset 64)
    myUniformData_float.set(perspectiveProjectionMatrix, 32);   //projectionMatrix (offset 128)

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
    myUniformData_float.set([0.0, 0.0, 0.0, 1.0], 64);          //materialAmbient (offset 256)
    myUniformData_float.set([0.4, 0.2, 0.8, 1.0], 68);          //materialDiffuse (offset 272)
    myUniformData_float.set([0.7, 0.7, 0.7, 1.0], 72);          //materialSpecular (offset 288)
    myUniformData_float[76] = 128.0;                            //materialShininess (offset 304)

    //key press
    if (bLight == true)
    {
        myUniformData_uint[77] = 1;                             //lKeyPressed (offset 308)
    }
    else
    {
        myUniformData_uint[77] = 0;
    }

    // wall-clock seconds since start (computed in update()). Drives star twinkle in the skybox shader.
    myUniformData_float[78] = timeSeconds;                      //timeSeconds (offset 312)
    myUniformData_float[79] = 0.0;                              //_pad_after_time (offset 316)

    //-------------------- PLANET UNIFORMS --------------------
    // Pull the currently selected planet and pack it into the vec4 slots.
    // If g_planets is empty, the fields stay zeroed.
    if (g_planets.length > 0)
    {
        const p = g_planets[g_currentPlanet];

        // Surface block: when missing, neutral grey fallback in surfaceLandColor (the rest stays zero)
        if (p.has_surface)
        {
            myUniformData_float.set([p.surface.land_color_rgb[0], p.surface.land_color_rgb[1], p.surface.land_color_rgb[2], p.surface.land_fraction], 80);      //surfaceLandColor (offset 320)
            myUniformData_float.set([p.surface.water_color_rgb[0], p.surface.water_color_rgb[1], p.surface.water_color_rgb[2], p.surface.ice_fraction], 84);    //surfaceWaterColor (offset 336)
            myUniformData_float.set([p.surface.ice_color_rgb[0], p.surface.ice_color_rgb[1], p.surface.ice_color_rgb[2], p.surface.land_variation], 88);        //surfaceIceColor (offset 352)
            myUniformData_float.set([p.surface.noise_scale, p.surface.noise_octaves, 0.0, 0.0], 92);                                                            //surfaceNoise (offset 368)
        }
        else
        {
            myUniformData_float.set([0.5, 0.5, 0.5, 1.0], 80);      //surfaceLandColor (offset 320)
        }

        // Atmosphere block (always present in JSON)
        myUniformData_float.set([p.atmosphere.color_linear_rgb[0], p.atmosphere.color_linear_rgb[1], p.atmosphere.color_linear_rgb[2], (p.atmosphere.present != 0) ? 1.0 : 0.0], 96);   //atmosphereColor (offset 384)
        myUniformData_float.set([p.atmosphere.thickness_rel, p.atmosphere.density, 0.0, 0.0], 100);                                                                                    //atmosphereParams (offset 400)

        // Gas block: neutral fallback when missing
        if (p.has_gas)
        {
            myUniformData_float.set([p.gas.band_color_a_rgb[0], p.gas.band_color_a_rgb[1], p.gas.band_color_a_rgb[2], p.gas.band_count], 104);    //gasBandColorA (offset 416)
            myUniformData_float.set([p.gas.band_color_b_rgb[0], p.gas.band_color_b_rgb[1], p.gas.band_color_b_rgb[2], p.gas.turbulence], 108);    //gasBandColorB (offset 432)
        }
        else
        {
            myUniformData_float.set([0.5, 0.5, 0.5, 8.0], 104);     //gasBandColorA (offset 416)
            myUniformData_float.set([0.7, 0.7, 0.7, 0.3], 108);     //gasBandColorB (offset 432)
        }

        // Star block
        myUniformData_float.set([p.star.color_linear_rgb[0], p.star.color_linear_rgb[1], p.star.color_linear_rgb[2], p.star.luminosity_relative], 112);     //starColor (offset 448)

        // Tint the light by the host star's colour. Ambient is left near-black.
        lightDiffuse[0] = p.star.color_linear_rgb[0];
        lightDiffuse[1] = p.star.color_linear_rgb[1];
        lightDiffuse[2] = p.star.color_linear_rgb[2];
        lightDiffuse[3] = 1.0;

        lightSpecular[0] = p.star.color_linear_rgb[0];
        lightSpecular[1] = p.star.color_linear_rgb[1];
        lightSpecular[2] = p.star.color_linear_rgb[2];
        lightSpecular[3] = 1.0;

        // Scalars (gaseousBlend, seed, classification packed as floats)
        myUniformData_float.set([p.gaseous_blend, p.seed, p.classification, 0.0], 116);     //planetScalars (offset 464)

        // Cloud block (rendered on the atmosphere shell). coverage 0 = none.
        myUniformData_float.set([p.clouds.color_rgb[0], p.clouds.color_rgb[1], p.clouds.color_rgb[2], p.clouds.coverage], 136);     //cloudColor (offset 544)
        myUniformData_float.set([p.clouds.opacity, p.clouds.reflectivity, (bAtmosphere == true) ? 1.0 : 0.0, 0.0], 140);            //cloudParams (offset 560)
    }

    myUniformData_float.set(lightAmbient, 48);                  //lightAmbient (offset 192)
    myUniformData_float.set(lightDiffuse, 52);                  //lightDiffuse (offset 208)
    myUniformData_float.set(lightSpecular, 56);                 //lightSpecular (offset 224)
    myUniformData_float.set(lightPosition, 60);                 //lightPosition (offset 240)

    myUniformData_float.set(starModelMatrix, 120);              //starModelMatrix (offset 480)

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

    myUniformData_float.set(normalMatrix, 144);                 //normalMatrix (offset 576)
    myUniformData_float.set(starNormalMatrix, 160);             //starNormalMatrix (offset 640)
    myUniformData_float.set(inverseViewProjectionMatrix, 176);  //inverseViewProjectionMatrix (offset 704)

    //log the packed values once per planet change (to compare with the Vulkan build)
    if (bUniformLogPending == true)
    {
        bUniformLogPending = false;
        console.log("updateUniformBuffer: [" + (g_currentPlanet + 1) + "/" + g_planets.length + "]" +
                    " lightAmbient " + formatVec4(myUniformData_float, 48) +
                    " lightDiffuse " + formatVec4(myUniformData_float, 52) +
                    " lightSpecular " + formatVec4(myUniformData_float, 56) +
                    " lightPosition " + formatVec4(myUniformData_float, 60) +
                    "\n  materialShininess " + myUniformData_float[76].toFixed(4) +
                    " lKeyPressed " + myUniformData_uint[77] +
                    " timeSeconds " + myUniformData_float[78].toFixed(4) +
                    "\n  surfaceLandColor " + formatVec4(myUniformData_float, 80) +
                    " surfaceWaterColor " + formatVec4(myUniformData_float, 84) +
                    " surfaceIceColor " + formatVec4(myUniformData_float, 88) +
                    " surfaceNoise " + formatVec4(myUniformData_float, 92) +
                    "\n  atmosphereColor " + formatVec4(myUniformData_float, 96) +
                    " atmosphereParams " + formatVec4(myUniformData_float, 100) +
                    " gasBandColorA " + formatVec4(myUniformData_float, 104) +
                    " gasBandColorB " + formatVec4(myUniformData_float, 108) +
                    "\n  starColor " + formatVec4(myUniformData_float, 112) +
                    " planetScalars " + formatVec4(myUniformData_float, 116) +
                    " starWorldPos " + formatVec4(myUniformData_float, 132) +
                    " starVisualRadius " + myUniformData_float[120].toFixed(4) +
                    "\n  cloudColor " + formatVec4(myUniformData_float, 136) +
                    " cloudParams " + formatVec4(myUniformData_float, 140));
    }

    // write uniform buffer
    queue.writeBuffer(buffer_myUniformData, 0, myUniformData_float, 0, myUniformData_float.length);
}

// Port of updateTextGeometry in Vk.cpp: refills the text position / texcoord buffers with glyph quads
// for _str, laid out left-to-right from the top-left corner. Unused vertices are zero (degenerate triangles).
// Pixel coordinates are converted to WebGPU NDC, whose Y axis points up (Vulkan's points down):
//   nx = x / width * 2 - 1,  ny = 1 - y / height * 2
function updateTextGeometry(_str)
{
    //code
    if (buffer_position_text == null || buffer_texcoord_text == null || g_atlasCellW == 0)
    {
        return;
    }

    // new typed arrays are zero filled, as the memset() of the unused tail in Vk.cpp
    const text_position = new Float32Array(TEXT_MAX_VERTS * 2);
    const text_texcoord = new Float32Array(TEXT_MAX_VERTS * 2);
    let vcount = 0;

    const scaleW = g_atlasCellW * TEXT_SCALE;
    const scaleH = g_atlasCellH * TEXT_SCALE;
    const startX = 14.0;        //top-left margin, pixels
    let penX = startX;
    let penY = 12.0;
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
        text_position.set([nx0, ny0, nx1, ny0, nx1, ny1, nx0, ny0, nx1, ny1, nx0, ny1], vcount * 2);
        text_texcoord.set([g.u0, g.v0, g.u1, g.v0, g.u1, g.v1, g.u0, g.v0, g.u1, g.v1, g.u0, g.v1], vcount * 2);
        vcount += 6;

        penX += g.advance * TEXT_SCALE;
    }

    // write text vertex buffers
    queue.writeBuffer(buffer_position_text, 0, text_position, 0, text_position.length);
    queue.writeBuffer(buffer_texcoord_text, 0, text_texcoord, 0, text_texcoord.length);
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

    //destroy depth texture
    if (depthTexture != null)
    {
        depthTexture.destroy();
        depthTexture = null;
    }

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
