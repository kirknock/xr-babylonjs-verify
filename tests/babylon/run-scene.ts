/**
 * One visualization test in this process: a port of the page-side functions
 * of Babylon's visualizationPlaywright.utils.ts (evaluateInitEngineForVisualization,
 * evaluatePrepareScene, evaluateRenderSceneForVisualization, evaluateIsGLError
 * and the afterEach dispose), with the page's globals on globalThis.
 *
 * What differs from the browser:
 *   - baseUrl (the test server) is a file: URL to the extracted babylonServer/public/
 *   - WebGPU: the jsPaths are passed as the browser harness passes them, and
 *     node-openxr-webgpu uses its bundled glslang and twgsl anyway
 *   - fetch() of snippets and scripts goes through the platform's XMLHttpRequest (mirror)
 *   - scene code runs in an AsyncFunction with BABYLON/engine/canvas in scope, not eval
 *   - in an XR session (xr-worker.ts) the WebGPU engine is created with
 *     xrCompatible, as Babylon requires before entering XR on WebGPU
 *   - a worker runs many tests in one process, in whatever order the runner
 *     hands them out, so Babylon's public static settings (booleans, numbers,
 *     strings, null; not "_" internals such as id counters) are put back as
 *     they were before the first test:
 *     "Test code inlining" sets PBRBaseMaterial.ForceGLSL, and a PBR test
 *     after it in the same worker took the GLSL path
 */
import { pathToFileURL } from "node:url";
import { BABYLON_VERSION, GLOBAL_CONFIG, SERVER_PUBLIC } from "./paths.js";
import { getText, loadSnippet } from "./snippet.js";
import type { EngineName, VisTest } from "./test-list.js";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Babylon = any;
const G = globalThis as any;
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (...args: string[]) => (...args: unknown[]) => Promise<unknown>;

const BASE_URL = pathToFileURL(SERVER_PUBLIC).href;

/** Babylon's classes' public plain static values before the first test, by class. */
let staticSnapshot: Map<object, Map<string, unknown>> | null = null;

function isPlain(value: unknown): boolean {
  return value === null || value === undefined || typeof value === "boolean" || typeof value === "number" || typeof value === "string";
}

/** Puts Babylon's classes' plain static values back as before the first test (snapshot on the first call). */
function restoreBabylonStatics(BABYLON: Babylon): void {
  const classes = new Set<object>();
  const collect = (namespace: Record<string, unknown>): void => {
    for (const value of Object.values(namespace)) if (typeof value === "function") classes.add(value);
  };
  collect(BABYLON);
  if (BABYLON.GUI) collect(BABYLON.GUI);
  if (staticSnapshot === null) {
    staticSnapshot = new Map();
    for (const cls of classes) {
      const values = new Map<string, unknown>();
      for (const key of Object.getOwnPropertyNames(cls)) {
        const descriptor = Object.getOwnPropertyDescriptor(cls, key);
        if (!key.startsWith("_") && descriptor && "value" in descriptor && descriptor.writable && isPlain(descriptor.value)) values.set(key, descriptor.value);
      }
      if (values.size > 0) staticSnapshot.set(cls, values);
    }
    return;
  }
  for (const [cls, values] of staticSnapshot) {
    for (const [key, value] of values) {
      if ((cls as Record<string, unknown>)[key] !== value) (cls as Record<string, unknown>)[key] = value;
    }
  }
}

/** evaluateInitEngineForVisualization. */
export async function initEngine(BABYLON: Babylon, canvas: unknown, engineName: EngineName, test: VisTest, xr = false): Promise<void> {
  if (G.engine) {
    G.engine.dispose();
    G.engine = null;
  }
  restoreBabylonStatics(BABYLON);
  BABYLON.SceneLoader.ShowLoadingScreen = false;
  BABYLON.SceneLoader.ForceFullSceneLoadingForIncremental = true;
  BABYLON.DracoDecoder.DefaultConfiguration = {
    wasmUrl: BASE_URL + "/draco_wasm_wrapper_gltf.js",
    wasmBinaryUrl: BASE_URL + "/draco_decoder_gltf.wasm",
    fallbackUrl: BASE_URL + "/draco_decoder_gltf.js",
  };
  BABYLON.MeshoptCompression.Configuration.decoder = { url: BASE_URL + "/meshopt_decoder.js" };
  BABYLON.GLTFValidation.Configuration = { url: BASE_URL + "/gltf_validator.js" };
  BABYLON.KhronosTextureContainer2.URLConfig = {
    // A bundle Babylon's dev server builds, not a file in public/: the CDN's build of this version.
    jsDecoderModule: `https://cdn.babylonjs.com/v${BABYLON_VERSION}/babylon.ktx2Decoder.js`,
    wasmUASTCToASTC: BASE_URL + "/ktx2Transcoders/1/uastc_astc.wasm",
    wasmUASTCToBC7: BASE_URL + "/ktx2Transcoders/1/uastc_bc7.wasm",
    wasmUASTCToRGBA_UNORM: BASE_URL + "/ktx2Transcoders/1/uastc_rgba8_unorm_v2.wasm",
    wasmUASTCToRGBA_SRGB: BASE_URL + "/ktx2Transcoders/1/uastc_rgba8_srgb_v2.wasm",
    jsMSCTranscoder: BASE_URL + "/ktx2Transcoders/1/msc_basis_transcoder.js",
    wasmMSCTranscoder: BASE_URL + "/ktx2Transcoders/1/msc_basis_transcoder.wasm",
    wasmZSTDDecoder: BASE_URL + "/zstddec.wasm",
  };
  BABYLON.BasisToolsOptions.JSModuleURL = BASE_URL + "/basisTranscoder/1/basis_transcoder.js";
  BABYLON.BasisToolsOptions.WasmModuleURL = BASE_URL + "/basisTranscoder/1/basis_transcoder.wasm";
  BABYLON.NodeMaterial.UseNativeShaderLanguageOfEngine = true;

  const useReverseDepthBuffer = test.useReverseDepthBuffer === 1 || test.useReverseDepthBuffer === "true";
  const useNonCompatibilityMode = test.useNonCompatibilityMode === 1 || test.useNonCompatibilityMode === "true";
  G.forceUseReverseDepthBuffer = useReverseDepthBuffer;
  G.forceUseNonCompatibilityMode = useNonCompatibilityMode;
  G.canvas = canvas;

  let engine: any;
  if (engineName === "webgpu") {
    engine = new BABYLON.WebGPUEngine(canvas, {
      enableAllFeatures: true,
      setMaximumLimits: true,
      antialias: false,
      enableGPUDebugMarkers: false,
      useLargeWorldRendering: test.useLargeWorldRendering ?? false,
      ...(xr ? { xrCompatible: true } : {}),
    });
    engine.enableOfflineSupport = false;
    engine.useReverseDepthBuffer = useReverseDepthBuffer;
    engine.compatibilityMode = !useNonCompatibilityMode;
    G.engine = engine;
    await engine.initAsync(
      { jsPath: BASE_URL + "/glslang/glslang.js", wasmPath: BASE_URL + "/glslang/glslang.wasm" },
      { jsPath: BASE_URL + "/twgsl/twgsl.js", wasmPath: BASE_URL + "/twgsl/twgsl.wasm" },
    );
  } else {
    engine = new BABYLON.Engine(canvas, false, {
      useHighPrecisionFloats: true,
      disableWebGL2Support: false,
      forceSRGBBufferSupportState: true,
      failIfMajorPerformanceCaveat: true,
      powerPreference: "high-performance",
      useLargeWorldRendering: test.useLargeWorldRendering ?? false,
    });
    engine.enableOfflineSupport = false;
    engine.setDitheringState(false);
    engine.useReverseDepthBuffer = useReverseDepthBuffer;
    engine.compatibilityMode = !useNonCompatibilityMode;
    G.engine = engine;
  }
  engine.renderEvenInBackground = true;
  engine.getCaps().parallelShaderCompile = undefined;
  if (typeof G.HavokPhysics === "function" && typeof G.HK === "undefined") {
    G.HK = await G.HavokPhysics();
  }
}

function applyReplace(code: string, replace?: string): string {
  if (!replace) return code;
  const split = replace.split(",");
  for (let i = 0; i < split.length; i += 2) code = code.replace(split[i]!.trim(), split[i + 1]!.trim());
  return code;
}

async function run(BABYLON: Babylon, code: string, call: string): Promise<unknown> {
  const fn = new AsyncFunction("BABYLON", "engine", "canvas", `${code}\nreturn ${call};`);
  return await fn(BABYLON, G.engine, G.canvas);
}

/** evaluatePrepareScene: sets the seeded Math.random, then creates the test's scene. */
export async function prepareScene(BABYLON: Babylon, test: VisTest): Promise<void> {
  G.seed = 1;
  Math.random = function () {
    const x = Math.sin(G.seed++) * 10000;
    return x - Math.floor(x);
  };
  BABYLON.SceneLoader.OnPluginActivatedObservable.clear();
  BABYLON.SceneLoader.ShowLoadingScreen = false;
  BABYLON.SceneLoader.ForceFullSceneLoadingForIncremental = true;
  const { root, pgRoot } = GLOBAL_CONFIG;

  if (test.sceneFolder) {
    G.scene = await BABYLON.SceneLoader.LoadAsync(root + test.sceneFolder, test.sceneFilename, G.engine);
  } else if (test.playgroundId) {
    const snippet = await loadSnippet(test.playgroundId);
    let code = snippet.code
      .replace(/("|')\/textures\//g, "$1" + pgRoot + "/textures/")
      .replace(/("|')textures\//g, "$1" + pgRoot + "/textures/")
      .replace(/\/scenes\//g, pgRoot + "/scenes/")
      .replace(/("|')scenes\//g, "$1" + pgRoot + "/scenes/")
      .replace(/("|')\.\.\/\.\.https/g, "$1" + "https")
      .replace("http://", "https://");
    code = applyReplace(code, test.replace);
    // The harness retries a failing snippet up to 5 times (500 ms apart): flaky networks.
    let lastError: unknown;
    for (let attempt = 0; attempt <= 5; attempt++) {
      try {
        G.scene = await run(BABYLON, code, snippet.sceneCall);
        return;
      } catch (err) {
        lastError = err;
        if (attempt < 5) await new Promise((r) => setTimeout(r, 500));
      }
    }
    throw lastError;
  } else if (test.scriptToRun) {
    if (test.specificRoot) BABYLON.Tools.BaseUrl = root + test.specificRoot;
    let script = (await getText(root + test.scriptToRun))
      .replace(/..\/..\/assets\//g, root + "/Assets/")
      .replace(/..\/..\/Assets\//g, root + "/Assets/")
      .replace(/\/assets\//g, root + "/Assets/");
    script = applyReplace(script, test.replace);
    if (test.replaceUrl) {
      for (const source of test.replaceUrl.split(",").map((s) => s.trim())) {
        script = script.replace(new RegExp(source, "g"), root + test.rootPath + source);
      }
    }
    G.scene = await run(BABYLON, script, `${test.functionToCall}(engine)`);
  }
}

/** evaluateRenderSceneForVisualization: renderCount frames once the scene is ready; true if it was. */
export function renderScene(BABYLON: Babylon, renderCount: number, continueRenderingOnDone: boolean): Promise<boolean> {
  return new Promise((resolve) => {
    const scene = G.scene;
    const engine = G.engine;
    if (!scene || !engine) return resolve(false);
    BABYLON.SceneLoader.ShowLoadingScreen = false;
    scene.useConstantAnimationDeltaTime = true;
    scene.executeWhenReady(() => {
      if (scene.activeCamera?.useAutoRotationBehavior) scene.activeCamera.useAutoRotationBehavior = false;
      engine.runRenderLoop(() => {
        try {
          if (renderCount <= 0) {
            const ready = scene.isReady();
            if (!ready || !continueRenderingOnDone) engine.stopRenderLoop();
            if (ready && continueRenderingOnDone) scene.render();
            if (!ready) console.error("Scene is not ready after rendering is done");
            return resolve(ready);
          }
          G.onRenderCallback?.();
          scene.render();
          renderCount--;
        } catch (err) {
          engine.stopRenderLoop();
          console.error(err);
          return resolve(false);
        }
      });
    }, true);
  });
}

/** evaluateIsGLError. */
export function isGLError(): boolean {
  try {
    const gl = G.engine?._gl;
    return gl ? gl.getError() !== 0 : false;
  } catch {
    return true;
  }
}

/** The harness's afterEach. */
export function disposeScene(): void {
  try {
    G.engine?.stopRenderLoop();
    G.scene?.dispose?.();
  } finally {
    G.scene = null;
    G.engine?.dispose?.();
    G.engine = null;
  }
}
