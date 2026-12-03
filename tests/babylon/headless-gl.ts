/**
 * A WebGL2 "page" with no OpenXR runtime: a surfaceless EGL GLES3 context
 * (llvmpipe works), the platform's browser environment around it, and a
 * width x height RGBA8 texture standing in for the canvas's drawing buffer,
 * the pattern of tests/welcome-scene-gl-smoke.ts.
 *
 * The drawing buffer follows canvas.width/height as a browser's does
 * (Babylon's setHardwareScalingLevel resizes the canvas), and readPixels
 * returns the page size, the drawing buffer scaled bilinearly as the page
 * shows the canvas: "Scissor test with 1.5 hardware scaling" rendered at the
 * full page size.
 *
 * page-shims.ts adds what Babylon's test page has beyond that. Nothing pumps
 * requestAnimationFrame for Babylon's render loop: it falls back to
 * setTimeout, which is what a test wants (frames as fast as they come).
 */
import { resolveProfile } from "@kirknock/node-openxr-core/config/profile.js";
import { createHeadlessGlesContext } from "@kirknock/node-openxr-webgl/gles-ffi.js";
import { createWebGL2Context } from "@kirknock/node-openxr-webgl/webgl2-shim.js";
import { createBrowserEnvironment } from "@kirknock/node-openxr-webgl/webgl2-engine.js";
import { installPageShims } from "./page-shims.js";
import { env, envDebug } from "./xr-env.js";

type GlCalls = Record<string, (...args: unknown[]) => unknown> & Record<string, number>;

export interface HeadlessPage {
  canvas: unknown;
  /** What the page shows of the canvas, top row first, RGBA as GL has it (not composited). */
  readPixels(): Uint8Array | Promise<Uint8Array>;
  /**
   * A fresh drawing buffer and GL state for the next test, as a new
   * context has: colour 0, depth 1, stencil 0, every state at its initial
   * value. Tests in one worker share the GL context, and a new Babylon engine
   * resets only its own cache of the state: after "FrameGraph nrge frozen
   * meshes" left depth writes off, the next test (OIT) drew without depth.
   */
  newPage?(): void;
}

export async function createHeadlessGlPage(width: number, height: number): Promise<HeadlessPage> {
  createHeadlessGlesContext(resolveProfile(env), env);
  const gl = createWebGL2Context(envDebug);
  const canvas = await createBrowserEnvironment(gl, width, height, env);
  installPageShims(canvas);
  const glAny = gl as unknown as GlCalls;
  const target = glAny.createTexture() as { name: number };
  glAny.bindTexture(glAny.TEXTURE_2D, target);
  glAny.texImage2D(glAny.TEXTURE_2D, 0, glAny.RGBA8, width, height, 0, glAny.RGBA, glAny.UNSIGNED_BYTE, null);
  glAny.bindTexture(glAny.TEXTURE_2D, null);
  gl.setDefaultFramebufferTarget(target.name, width, height);

  // The drawing buffer at the canvas's size, made again when the page resizes the canvas.
  const size = { width, height };
  // The default framebuffer's GL names, old and current (each setDefaultFramebufferTarget may make one).
  const defaultNames = new Set<number>();
  const integer = (pname: number): number => {
    const out = new Int32Array(1);
    (gl.raw.glGetIntegerv as (p: number, o: Int32Array) => void)(pname, out);
    return out[0]!;
  };
  defaultNames.add(integer(glAny.DRAW_FRAMEBUFFER_BINDING));
  const followCanvas = (w: number, h: number): void => {
    w = Math.max(1, Math.floor(w));
    h = Math.max(1, Math.floor(h));
    if (w === size.width && h === size.height) return;
    const PIXEL_UNPACK_BUFFER = 0x88ec;
    const PIXEL_UNPACK_BUFFER_BINDING = 0x88ef;
    const bindings = [integer(glAny.TEXTURE_BINDING_2D), integer(glAny.DRAW_FRAMEBUFFER_BINDING), integer(glAny.READ_FRAMEBUFFER_BINDING), integer(PIXEL_UNPACK_BUFFER_BINDING)];
    gl.raw.glBindBuffer(PIXEL_UNPACK_BUFFER, 0);
    gl.raw.glBindTexture(glAny.TEXTURE_2D, target.name);
    gl.raw.glTexImage2D(glAny.TEXTURE_2D, 0, glAny.RGBA8, w, h, 0, glAny.RGBA, glAny.UNSIGNED_BYTE, null);
    gl.raw.glBindTexture(glAny.TEXTURE_2D, bindings[0]);
    gl.raw.glBindBuffer(PIXEL_UNPACK_BUFFER, bindings[3]);
    gl.setDefaultFramebufferTarget(target.name, w, h); // binds the default framebuffer
    defaultNames.add(integer(glAny.DRAW_FRAMEBUFFER_BINDING));
    // A page framebuffer bound before stays bound.
    if (bindings[1] !== 0 && !defaultNames.has(bindings[1]!)) gl.raw.glBindFramebuffer(glAny.DRAW_FRAMEBUFFER, bindings[1]);
    if (bindings[2] !== 0 && !defaultNames.has(bindings[2]!)) gl.raw.glBindFramebuffer(glAny.READ_FRAMEBUFFER, bindings[2]);
    size.width = w;
    size.height = h;
  };
  const element = canvas as unknown as { width: number; height: number };
  let canvasWidth = element.width;
  let canvasHeight = element.height;
  Object.defineProperty(element, "width", { get: () => canvasWidth, set: (v: number) => { canvasWidth = v; followCanvas(canvasWidth, canvasHeight); }, configurable: true });
  Object.defineProperty(element, "height", { get: () => canvasHeight, set: (v: number) => { canvasHeight = v; followCanvas(canvasWidth, canvasHeight); }, configurable: true });

  return {
    canvas,
    newPage() {
      canvasWidth = width;
      canvasHeight = height;
      followCanvas(width, height);
      resetGlState(gl, width, height);
      glAny.clearBufferfv(glAny.COLOR, 0, [0, 0, 0, 0]);
      gl.setDefaultFramebufferTarget(target.name, width, height); // depth 1, stencil 0
    },
    readPixels() {
      glAny.bindFramebuffer(glAny.FRAMEBUFFER, null);
      glAny.pixelStorei(glAny.PACK_ALIGNMENT, 4);
      // A page may leave a pixel-pack buffer bound (Gaussian-splat LOD readbacks):
      // readPixels into an array is then an INVALID_OPERATION. A browser's
      // screenshot doesn't go through GL state, so the binding is set aside.
      // Restored through the raw call by GL name (the shim's getParameter gives the name).
      const bound = glAny.getParameter(glAny.PIXEL_PACK_BUFFER_BINDING) as unknown as number | { name: number } | null;
      const packBuffer = bound === null ? 0 : typeof bound === "number" ? bound : bound.name;
      if (packBuffer !== 0) gl.raw.glBindBuffer(glAny.PIXEL_PACK_BUFFER, 0);
      const { width: w, height: h } = size;
      const rows = new Uint8Array(w * h * 4);
      glAny.readPixels(0, 0, w, h, glAny.RGBA, glAny.UNSIGNED_BYTE, rows);
      if (packBuffer !== 0) gl.raw.glBindBuffer(glAny.PIXEL_PACK_BUFFER, packBuffer);
      const out = new Uint8Array(rows.length);
      const stride = w * 4;
      for (let y = 0; y < h; y++) out.set(rows.subarray((h - 1 - y) * stride, (h - y) * stride), y * stride);
      return w === width && h === height ? out : scaleBilinear(out, w, h, width, height);
    },
  };
}

/**
 * GL state at its initial values (GLES 3.0 / WebGL 2 defaults), with nothing
 * bound and vertex array 0's attributes off and not instanced.
 */
function resetGlState(gl: ReturnType<typeof createWebGL2Context>, width: number, height: number): void {
  const g = gl as unknown as GlCalls;
  for (const cap of ["BLEND", "CULL_FACE", "DEPTH_TEST", "POLYGON_OFFSET_FILL", "SAMPLE_ALPHA_TO_COVERAGE", "SAMPLE_COVERAGE", "SCISSOR_TEST", "STENCIL_TEST", "RASTERIZER_DISCARD"]) g.disable(g[cap]);
  g.enable(g.DITHER);
  g.blendColor(0, 0, 0, 0);
  g.blendEquation(g.FUNC_ADD);
  g.blendFunc(g.ONE, g.ZERO);
  g.colorMask(true, true, true, true);
  g.depthMask(true);
  g.depthFunc(g.LESS);
  g.depthRange(0, 1);
  g.cullFace(g.BACK);
  g.frontFace(g.CCW);
  g.polygonOffset(0, 0);
  g.sampleCoverage(1, false);
  g.stencilFunc(g.ALWAYS, 0, 0xffffffff);
  g.stencilOp(g.KEEP, g.KEEP, g.KEEP);
  g.stencilMask(0xffffffff);
  g.clearColor(0, 0, 0, 0);
  g.clearDepth(1);
  g.clearStencil(0);
  g.lineWidth(1);
  g.viewport(0, 0, width, height);
  g.scissor(0, 0, width, height);
  g.useProgram(null);
  g.bindVertexArray(null);
  const attribs = g.getParameter(g.MAX_VERTEX_ATTRIBS) as number;
  for (let i = 0; i < attribs; i++) {
    g.disableVertexAttribArray(i);
    g.vertexAttribDivisor(i, 0);
    g.vertexAttrib4f(i, 0, 0, 0, 1);
  }
  for (const target of ["ARRAY_BUFFER", "ELEMENT_ARRAY_BUFFER", "UNIFORM_BUFFER", "PIXEL_PACK_BUFFER", "PIXEL_UNPACK_BUFFER", "COPY_READ_BUFFER", "COPY_WRITE_BUFFER", "TRANSFORM_FEEDBACK_BUFFER"]) g.bindBuffer(g[target], null);
  const units = g.getParameter(g.MAX_COMBINED_TEXTURE_IMAGE_UNITS) as number;
  for (let u = 0; u < units; u++) {
    g.activeTexture(g.TEXTURE0 + u);
    for (const target of ["TEXTURE_2D", "TEXTURE_CUBE_MAP", "TEXTURE_3D", "TEXTURE_2D_ARRAY"]) g.bindTexture(g[target], null);
    g.bindSampler(u, null);
  }
  g.activeTexture(g.TEXTURE0);
  const ubos = g.getParameter(g.MAX_UNIFORM_BUFFER_BINDINGS) as number;
  for (let i = 0; i < ubos; i++) g.bindBufferBase(g.UNIFORM_BUFFER, i, null);
  g.bindRenderbuffer(g.RENDERBUFFER, null);
  g.bindFramebuffer(g.FRAMEBUFFER, null);
  g.drawBuffers([g.BACK]);
  g.readBuffer(g.BACK);
  for (const [pname, value] of [["PACK_ALIGNMENT", 4], ["UNPACK_ALIGNMENT", 4], ["PACK_ROW_LENGTH", 0], ["PACK_SKIP_ROWS", 0], ["PACK_SKIP_PIXELS", 0], ["UNPACK_ROW_LENGTH", 0], ["UNPACK_IMAGE_HEIGHT", 0], ["UNPACK_SKIP_ROWS", 0], ["UNPACK_SKIP_PIXELS", 0], ["UNPACK_SKIP_IMAGES", 0], ["UNPACK_FLIP_Y_WEBGL", 0], ["UNPACK_PREMULTIPLY_ALPHA_WEBGL", 0]] as const) g.pixelStorei(g[pname], value);
}

/** The canvas at the page size, bilinear as a browser draws a canvas whose size differs from its CSS size. */
function scaleBilinear(src: Uint8Array, sw: number, sh: number, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const fy = Math.min(sh - 1, Math.max(0, ((y + 0.5) * sh) / h - 0.5));
    const y0 = Math.floor(fy), y1 = Math.min(sh - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(sw - 1, Math.max(0, ((x + 0.5) * sw) / w - 0.5));
      const x0 = Math.floor(fx), x1 = Math.min(sw - 1, x0 + 1), tx = fx - x0;
      for (let c = 0; c < 4; c++) {
        const top = src[(y0 * sw + x0) * 4 + c]! * (1 - tx) + src[(y0 * sw + x1) * 4 + c]! * tx;
        const bottom = src[(y1 * sw + x0) * 4 + c]! * (1 - tx) + src[(y1 * sw + x1) * 4 + c]! * tx;
        out[(y * w + x) * 4 + c] = Math.round(top * (1 - ty) + bottom * ty);
      }
    }
  }
  return out;
}
