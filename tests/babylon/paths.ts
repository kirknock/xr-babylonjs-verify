/**
 * Where the Babylon.js test data and results live. The data is extracted by
 * scripts/babylon-tests-fetch.sh into .cache/babylon-tests/<ref>/: the ref is
 * BABYLON_REF if set (a tag, branch, commit or "worktree"), otherwise the
 * @babylonjs/core version this project pins. Results go to out/babylon-vis/.
 *
 * Workers run with their working directory in .cache/babylon-tests/run/: the
 * platform's mirror (<cwd>/mirror) then caches the tests' network loads there,
 * not in the project's committed mirror/.
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const PROJECT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const BABYLON_VERSION: string = JSON.parse(readFileSync(join(PROJECT, "node_modules/@babylonjs/core/package.json"), "utf8")).version;
/** The Babylon.js ref the test data comes from. */
export const BABYLON_REF = process.env.BABYLON_REF || BABYLON_VERSION;
export const DATA = join(PROJECT, ".cache/babylon-tests", BABYLON_REF.replace(/\//g, "_"), "packages/tools");
/** config.json, webxr.json, ReferenceImages/. */
export const VISUALIZATION = join(DATA, "tests/test/visualization");
/** What Babylon's test server serves as its baseUrl: decoders, glslang/twgsl, Havok. */
export const SERVER_PUBLIC = join(DATA, "babylonServer/public");
export const RUN_DIR = join(PROJECT, ".cache/babylon-tests/run");
export const OUT = join(PROJECT, "out/babylon-vis");

/** getGlobalConfig() of Babylon's @tools/test-tools, less the local server. */
export const GLOBAL_CONFIG = {
  snippetUrl: "https://snippet.babylonjs.com",
  pgRoot: "https://playground.babylonjs.com",
  root: "https://cdn.babylonjs.com",
  assetsUrl: "https://assets.babylonjs.com",
};
