#!/usr/bin/env node
/**
 * Mesa llvmpipe draws one GL_LINES segment as a filled triangle when an end
 * of it lies far outside the viewport. This is why "FrameGraph nrge bounding
 * boxes" fails on both renderers here (lavapipe, under Dawn, shares
 * llvmpipe's rasterizer).
 *
 * Usage: node scripts/llvmpipe-long-line.mjs [out.png]
 *        GALLIUM_DRIVER=softpipe node scripts/llvmpipe-long-line.mjs   (draws the line correctly)
 *
 * The segment is the one the test's camera2 draws (box 42, edge 11), divided
 * by w already: from NDC (0.297, 0.187), on screen, to (-121.06, 148.23).
 * The far end is where the near plane clips the edge, about 18,000 px left of
 * a 300 x 200 viewport. A line one pixel wide lights about 100 pixels;
 * llvmpipe lights about 3,400. With the far end at half that distance
 * (-60.5, 74.1) it draws the line correctly.
 */
import { writeFileSync } from "node:fs";
import { PNG } from "pngjs";
import { xrEnv, xrEnvDebug } from "@kirknock/node-openxr-core/config/config.js";
import { resolveProfile } from "@kirknock/node-openxr-core/config/profile.js";
import { createHeadlessGlesContext } from "@kirknock/node-openxr-webgl/gles-ffi.js";
import { createWebGL2Context } from "@kirknock/node-openxr-webgl/webgl2-shim.js";

const debug = xrEnvDebug(process.env);
const env = xrEnv(process.env, debug);
createHeadlessGlesContext(resolveProfile(env), env);
const gl = createWebGL2Context(debug);
const W = 300;
const H = 200;

const shader = (type, source) => {
  const s = gl.createShader(type);
  gl.shaderSource(s, source);
  gl.compileShader(s);
  return s;
};
const program = gl.createProgram();
gl.attachShader(program, shader(gl.VERTEX_SHADER, "#version 300 es\nin vec4 pos;\nvoid main() { gl_Position = pos; }"));
gl.attachShader(program, shader(gl.FRAGMENT_SHADER, "#version 300 es\nprecision highp float;\nout vec4 color;\nvoid main() { color = vec4(1.0); }"));
gl.linkProgram(program);
gl.useProgram(program);

const texture = gl.createTexture();
gl.bindTexture(gl.TEXTURE_2D, texture);
gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, W, H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
gl.viewport(0, 0, W, H);
gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
gl.enableVertexAttribArray(0);
gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);

const pixels = new Uint8Array(W * H * 4);
const draw = (farX, farY) => {
  gl.clearColor(0, 0, 0, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0.29672, 0.18746, 0.99543, 1, farX, farY, -0.99999, 1]), gl.STATIC_DRAW);
  gl.drawArrays(gl.LINES, 0, 2);
  gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  let lit = 0;
  for (let i = 0; i < pixels.length; i += 4) if (pixels[i] > 0) lit++;
  return lit;
};

console.log(`renderer: ${gl.getParameter(gl.RENDERER)}`);
const half = draw(-60.532, 74.113);
const full = draw(-121.064, 148.226);
console.log(`far end at (-60.5, 74.1): ${half} pixels lit`);
console.log(`far end at (-121.1, 148.2): ${full} pixels lit`);

const out = process.argv[2];
if (out) {
  const png = new PNG({ width: W, height: H });
  for (let y = 0; y < H; y++) png.data.set(pixels.subarray((H - 1 - y) * W * 4, (H - y) * W * 4), y * W * 4);
  writeFileSync(out, PNG.sync.write(png));
  console.log(`picture: ${out}`);
}
console.log(full > 4 * half ? "BUG: the line is drawn as a filled triangle" : "OK: drawn as a line");
process.exit(0);
