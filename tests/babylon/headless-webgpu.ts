/**
 * A WebGPU "page" with no OpenXR runtime: node-openxr-webgpu's
 * startHeadlessWebGPU() (Dawn on its own Vulkan device, the platform's browser
 * environment, its WebGPU canvas and Babylon bridges), plus Babylon's test
 * page specifics (page-shims.ts). Readback is of the current test's engine.
 *
 * As a browser does, the page also offers WebGL on the canvases it creates:
 * Babylon's DumpTools (the glTF serializer's texture export) always draw with
 * WebGL, on WebGPU pages too. That takes a GLES context on this thread
 * (surfaceless EGL, llvmpipe works) for node-openxr-webgl's per-canvas contexts.
 */
import { resolveProfile } from "@kirknock/node-openxr-core/config/profile.js";
import { createHeadlessGlesContext } from "@kirknock/node-openxr-webgl/gles-ffi.js";
import { installCanvasWebGL } from "@kirknock/node-openxr-webgl/offscreen-context.js";
import { installWebGL2GlobalClasses } from "@kirknock/node-openxr-webgl/webgl2-shim.js";
import { startHeadlessWebGPU } from "@kirknock/node-openxr-webgpu/headless.js";
import { installPageShims } from "./page-shims.js";
import { env, envDebug } from "./xr-env.js";

export async function createHeadlessWebGpuPage(width: number, height: number): Promise<{ canvas: unknown; readPixels(): Promise<Uint8Array> }> {
  const page = await startHeadlessWebGPU(width, height, () => (globalThis as { engine?: { _device?: unknown } }).engine?._device, env);
  installPageShims(page.canvas);
  createHeadlessGlesContext(resolveProfile(env), env);
  installWebGL2GlobalClasses();
  installCanvasWebGL(envDebug);
  return page;
}
