/**
 * vis-runner.ts --xr: one test inside a real OpenXR session (Monado, or the
 * runtime in XR_RUNTIME_JSON), one process per test. The scene is created as
 * the harness creates it, then entered as Babylon's WebXR test does it, less
 * the browser: instead of IWER's emulated headset and a click on the VR
 * button, the platform's navigator.xr (IWER fed by OpenXR) and
 * enterXRAsync("immersive-vr", "local-floor") on the scene's own
 * default experience (or a new one if the scene has none). On WebGPU the
 * engine is xrCompatible and the WebXR Layers feature is enabled first,
 * which Babylon's WebGPU XR path requires.
 *
 * Passes when the session renders its frames with no frame error, no GL
 * error and a picture that is not blank. The head pose comes from the
 * runtime, not IWER's preset, so the difference from the reference image
 * (the eyes scaled to 400x400 each) is reported but does not decide.
 */
// Registers the WebXR Layers feature, which Babylon's WebGPU XR path renders through (Babylon 9 keeps the index pure).
import "@babylonjs/core/XR/features/WebXRLayers.js";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { compare, composite, writePng } from "./compare.js";
import { installPageShims } from "./page-shims.js";
import { disposeScene, initEngine, isGLError, prepareScene } from "./run-scene.js";
import { referenceFile, type EngineName, type VisTest } from "./test-list.js";
import type { TestResult } from "./vis-worker.js";
import { env } from "./xr-env.js";

/* eslint-disable @typescript-eslint/no-explicit-any */
const G = globalThis as any;
const engineName = (process.env.VIS_ENGINE ?? "webgl2") as EngineName;
const outDir = process.env.VIS_OUT!;
const FRAMES = Number(process.env.VIS_XR_FRAMES ?? 90);
const [REF_W, REF_H] = [800, 400];

function send(msg: object): Promise<void> {
  return new Promise((resolve) => process.send!(msg, () => resolve()));
}

/** Each eye of a side-by-side image box-filtered to (w/2) x h, side by side again. */
function scaleEyes(src: Uint8Array, sw: number, sh: number, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h * 4);
  const eyeW = w / 2;
  const srcEyeW = sw / 2;
  for (let eye = 0; eye < 2; eye++) {
    for (let y = 0; y < h; y++) {
      const y0 = Math.floor((y * sh) / h), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * sh) / h));
      for (let x = 0; x < eyeW; x++) {
        const x0 = eye * srcEyeW + Math.floor((x * srcEyeW) / eyeW), x1 = Math.max(x0 + 1, eye * srcEyeW + Math.floor(((x + 1) * srcEyeW) / eyeW));
        const sum = [0, 0, 0, 0];
        for (let sy = y0; sy < y1; sy++) for (let sx = x0; sx < x1; sx++) for (let c = 0; c < 4; c++) sum[c]! += src[(sy * sw + sx) * 4 + c]!;
        const n = (y1 - y0) * (x1 - x0);
        for (let c = 0; c < 4; c++) out[(y * w + eye * eyeW + x) * 4 + c] = sum[c]! / n;
      }
    }
  }
  return out;
}

/** Share of pixels away from the image's most common colour: ~0 for a blank picture. */
function contentRatio(rgba: Uint8Array): number {
  const counts = new Map<number, number>();
  for (let i = 0; i < rgba.length; i += 4) {
    const key = ((rgba[i]! >> 3) << 10) | ((rgba[i + 1]! >> 3) << 5) | (rgba[i + 2]! >> 3);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return 1 - Math.max(...counts.values()) / (rgba.length / 4);
}

/** The side-by-side frame from the swapchain image of the frame just rendered (top row first). */
async function readFrame(platform: any, image: any, width: number, height: number): Promise<{ rgba: Uint8Array; w: number; h: number }> {
  if (engineName === "webgl2") {
    const rows = platform.internals.gl.readForeignTexturePixels(image, width, height) as Uint8Array;
    const out = new Uint8Array(rows.length);
    const stride = width * 4;
    for (let y = 0; y < height; y++) out.set(rows.subarray((height - 1 - y) * stride, (height - y) * stride), y * stride);
    return { rgba: out, w: width, h: height };
  }
  // WebGPU: one array layer per eye. Both copies are submitted before waiting:
  // while a map is pending the session goes on and reuses the swapchain image,
  // so a copy made after it read the next use of the image (the right eye was blank).
  const device = platform.internals.device;
  const bytesPerRow = Math.ceil((width * 4) / 256) * 256;
  const out = new Uint8Array(width * 2 * height * 4);
  const encoder = device.createCommandEncoder();
  const buffers = [0, 1].map((layer) => {
    const buffer = device.createBuffer({ size: bytesPerRow * height, usage: 0x8 | 0x1 });
    encoder.copyTextureToBuffer({ texture: image, origin: { x: 0, y: 0, z: layer } }, { buffer, bytesPerRow, rowsPerImage: height }, [width, height, 1]);
    return buffer;
  });
  device.queue.submit([encoder.finish()]);
  for (let layer = 0; layer < 2; layer++) {
    const buffer = buffers[layer];
    await buffer.mapAsync(0x1);
    const mapped = new Uint8Array(buffer.getMappedRange());
    for (let y = 0; y < height; y++) out.set(mapped.subarray(y * bytesPerRow, y * bytesPerRow + width * 4), (y * width * 2 + layer * width) * 4);
    buffer.unmap();
    buffer.destroy();
  }
  if (String(image.format).startsWith("bgra")) for (let i = 0; i < out.length; i += 4) [out[i], out[i + 2]] = [out[i + 2]!, out[i]!];
  return { rgba: out, w: width * 2, h: height };
}

async function runTest(index: number, test: VisTest): Promise<TestResult> {
  const started = Date.now();
  const result = (status: TestResult["status"], extra: Partial<TestResult> = {}): TestResult => ({ index, title: test.title, status, ms: Date.now() - started, ...extra });
  mkdirSync(outDir, { recursive: true });
  const platform: any =
    engineName === "webgpu"
      ? await (await import("@kirknock/node-openxr-webgpu/platform.js")).startNodeXRWebGPU({ readable: true, env })
      : await (await import("@kirknock/node-openxr-webgl/platform.js")).startNodeXR({ env });
  try {
    installPageShims(platform.canvas);
    const { installBabylonGlobal } = await import("./babylon-global.js");
    const { BABYLON } = (await installBabylonGlobal()) as { BABYLON: any };

    // The scene's own default experience, if its code makes one.
    const experiences: any[] = [];
    const createAsync = BABYLON.WebXRDefaultExperience.CreateAsync;
    BABYLON.WebXRDefaultExperience.CreateAsync = async (...args: unknown[]) => {
      const xr = await createAsync.apply(BABYLON.WebXRDefaultExperience, args);
      experiences.push(xr);
      return xr;
    };

    await initEngine(BABYLON, platform.canvas, engineName, test, true);
    await prepareScene(BABYLON, test);
    const scene = G.scene;
    if (!scene) return result("error", { message: "the test made no scene" });
    await scene.whenReadyAsync();
    scene.useConstantAnimationDeltaTime = true;
    const xr =
      experiences[0] ??
      (await scene.createDefaultXRExperienceAsync({ disableDefaultUI: true, disableTeleportation: true, inputOptions: { doNotLoadControllerMeshes: true } }));
    if (xr.baseExperience.state !== BABYLON.WebXRState.IN_XR) {
      // Babylon's WebGPU XR path is layers-only, as in the platform's app (node-openxr-babylonjs xr.ts).
      if (engineName === "webgpu") xr.baseExperience.featuresManager.enableFeature(BABYLON.WebXRFeatureName.LAYERS, "latest");
      await xr.baseExperience.enterXRAsync("immersive-vr", "local-floor");
    }
    G.engine.runRenderLoop(() => scene.render());

    let frame: { rgba: Uint8Array; w: number; h: number } | null = null;
    let seen = 0;
    const reads: Promise<void>[] = [];
    platform.internals.onFrameRendered = (_frame: unknown, image: unknown, width: number, height: number) => {
      // Not the last frame: the runtime does not have every requested frame rendered (shouldRender false).
      if (++seen === FRAMES - 10) reads.push(readFrame(platform, image, width, height).then((f) => void (frame = f)));
    };
    const stats = await platform.run(FRAMES);
    await Promise.all(reads);
    const glError = engineName === "webgl2" && isGLError();
    G.engine.stopRenderLoop();
    await xr.baseExperience.exitXRAsync().catch(() => {});

    const errors = [...stats.frameErrors.keys()] as string[];
    if (errors.length > 0) return result("error", { message: `frame errors: ${errors.slice(0, 2).join(" | ")}` });
    if (stats.webxrFrames === 0) return result("error", { message: "no WebXR frames rendered" });
    if (glError) return result("error", { message: "GL error after rendering" });
    if (frame === null) return result("error", { message: `only ${seen} of ${FRAMES} frames reached the swapchain` });
    const f = frame as { rgba: Uint8Array; w: number; h: number };
    const shot = composite(scaleEyes(f.rgba, f.w, f.h, REF_W, REF_H), test.canvasBackgroundColor);
    const base = join(outDir, test.title.replace(/[^\w.-]+/g, "_").slice(0, 120));
    writePng(`${base}.actual.png`, shot, REF_W, REF_H);
    const content = contentRatio(shot);
    if (content < 0.01) return result("fail", { message: `blank picture (${(content * 100).toFixed(2)}% content)` });
    const reference = referenceFile(test);
    let ratio: number | undefined;
    // Only a reference of the same shape says anything (webxr.json's are 800x400).
    try {
      if (reference !== undefined) ratio = compare(shot, REF_W, REF_H, reference, test.errorRatio).ratio;
    } catch {
      ratio = undefined;
    }
    return result("pass", { ratio, message: `${stats.webxrFrames} WebXR frames, ${(content * 100).toFixed(0)}% content` });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const stack = err instanceof Error ? err.stack?.split("\n").slice(1, 6).map((l) => l.trim()).join(" | ") : undefined;
    return result("error", { message: message.slice(0, 500), stack });
  } finally {
    try {
      disposeScene();
    } catch {
      // the process ends anyway
    }
    await platform.shutdown().catch(() => {});
  }
}

process.on("message", (msg: { index?: number; test?: VisTest; done?: boolean }) => {
  if (msg.done) process.exit(0);
  void runTest(msg.index!, msg.test!).then(async (r) => {
    await send(r);
    process.exit(0);
  });
});
process.on("unhandledRejection", (err) => console.error("unhandled rejection:", err));
await send({ ready: true });
