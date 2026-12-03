/**
 * The browser page's globals, as Babylon's test page (babylonServer's
 * empty.html) has them: BABYLON (core, loaders, materials, procedural
 * textures, post-processes, serializers; BABYLON.GUI), ADDONS
 * (babylonjs.addons: MSDF text and the like), HavokPhysics, and the classic
 * scripts it loads first (earcut, Cannon, Oimo, Ammo, Recast).
 *
 * BABYLON is built from the npm ESM packages, not the UMD bundle: the
 * platform patches @babylonjs/core's engine (image decoding, PBR), and a
 * second copy of Babylon would not have those patches.
 *
 * Babylon.js bugs that node-openxr-babylonjs fixes (babylon-fixes.ts, 0.3.5
 * and later) are fixed here too, on the same copy of @babylonjs/core: for now,
 * setAlphaMode(-1) turning on additive blending on WebGPU, which washes out the
 * IBL Voxel and Screen-space Shadowing tests. An older node-openxr-babylonjs
 * leaves them unfixed.
 *
 * Load this only after the platform's browser environment is installed.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { runInThisContext } from "node:vm";
import { createBabylonNamespace } from "@kirknock/node-openxr-babylonjs/babylon-namespace.js";
import { SERVER_PUBLIC } from "./paths.js";

const require = createRequire(import.meta.url);

/** node-openxr-babylonjs's fixes for Babylon.js bugs (0.3.5 and later), or null on an older package. */
const babylonFixes = (await import("@kirknock/node-openxr-babylonjs/babylon-fixes.js" as string).catch(() => null)) as { installBabylonFixes(core: object): string[] } | null;

/** A classic <script>: top-level declarations become globals. Returns the error, if any. */
function runScript(file: string): string | null {
  try {
    runInThisContext(readFileSync(join(SERVER_PUBLIC, file), "utf8"), { filename: file });
    return null;
  } catch (err) {
    return `${file}: ${err instanceof Error ? err.message : String(err)}`;
  }
}

export async function installBabylonGlobal(): Promise<{ BABYLON: Record<string, unknown>; warnings: string[] }> {
  const G = globalThis as Record<string, unknown>;
  const warnings: string[] = [];
  // empty.html's script order, less the editors and the inspector.
  for (const file of ["earcut.min.js", "cannon.js", "Oimo.js", "ammo.js", "recast.js"]) {
    const err = runScript(file);
    if (err !== null) warnings.push(err);
  }

  const [core, loaders, materials, proceduralTextures, postProcesses, serializers, gui, addons] = await Promise.all([
    import("@babylonjs/core"),
    import("@babylonjs/loaders"),
    import("@babylonjs/materials"),
    import("@babylonjs/procedural-textures"),
    import("@babylonjs/post-processes"),
    import("@babylonjs/serializers"),
    import("@babylonjs/gui"),
    import("@babylonjs/addons"),
  ]);
  // The UMD bundles' shape, BABYLON.Debug and BABYLON.GLTF2.Loader.Extensions included.
  const BABYLON = createBabylonNamespace({ core, loaders, gui, others: [materials, proceduralTextures, postProcesses, serializers] });
  babylonFixes?.installBabylonFixes(core);
  G.BABYLON = BABYLON;
  G.ADDONS = { ...addons };

  // Havok's wasm handed over directly: the Emscripten loader would fetch it by URL.
  const { default: HavokPhysics } = (await import("@babylonjs/havok")) as unknown as { default: (opts?: object) => Promise<unknown> };
  const wasmBinary = readFileSync(require.resolve("@babylonjs/havok/lib/esm/HavokPhysics.wasm"));
  G.HavokPhysics = (opts: object = {}) => HavokPhysics({ wasmBinary, ...opts });
  return { BABYLON, warnings };
}
