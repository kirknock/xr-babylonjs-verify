# xr-babylonjs-verify

Runs Babylon.js's own test suites on Babylon.js hosted in Node.js by the `@kirknock/node-openxr-*` packages: no browser, rendering through headless GL or WebGPU (Dawn), and, for WebXR, inside a real OpenXR session on Monado.

Babylon.js tests itself in a browser. Its visualization tests drive Chrome through Playwright, load each scene into a page served by a local dev server, and compare a screenshot with a reference image. This project runs the same test lists and reference images, with a Node.js port of that harness, so a failing test shows where the node-openxr platform differs from a browser.

### Results

Babylon.js 9.33.2 (tests and code) ran on a VM where WebGL2 and WebGPU are both Mesa llvmpipe, software rendering. Each row adds to the page of the row before:

| Run | Tests | Pass | Fail (picture differs) | Error | Time |
|---|---|---|---|---|---|
| WebGL2, 0.3.9 | 872 | **837 (96 %)** | 35 | 0 | 4 min |
| WebGPU (Dawn), 0.3.9, 8 tests run again | 876 | **840 (96 %)** | 36 | 0 | 9 min (4 workers) |
| WebXR, WebGL2 on Monado, `webxr.json` | 2 | 2 | 0 | 0 | 30 s |
| WebXR, WebGPU on Monado, `webxr.json` | 2 | 2 | 0 | 0 | 33 s |


All lists are `config.json`, except the WebXR rows'. `npm run babylon:gallery` shows each run's pictures. The 0.3.3 rows were run on local builds identical to the released packages; [docs/platform-fixes/](docs/platform-fixes/README.md) has every step and what is left, in order of priority.
Both renderers are llvmpipe here, so most WebGL2 picture differences come from the platform's WebGL2 path (`@kirknock/node-openxr-webgl`), not from software rendering.

**How far the failing pictures are from the reference:**

| | under 5 % (near misses) | 5–20 % | over 20 % (content wrong or missing) |
|---|---|---|---|
| WebGL2 (355) | 100 | 133 | 122 |
| WebGPU (105) | 41 | 24 | 40 |

**What the errors come from:**

| Cause | WebGL2 | WebGPU | Where to fix |
|---|---|---|---|
| Timeouts (60 s): Gaussian Splatting LOD and parts, FrameGraph, fluid rendering, glTF export; a hang, or more than 60 s on llvmpipe | 23 | 16 | one by one |
| "transparent mesh-blending tags require per-target blend parameters" (`GeometryBufferRenderer`, FrameGraph) | 14 | 0 | the WebGL2 shim: per-attachment blend state (`OES_draw_buffers_indexed`) |
| Image decoding: an `http` URL handed to `Image`, 16-bit PNG, other formats | 7 | 7 | platform: the image polyfill |
| Missing browser APIs: `PointerEvent`, `OffscreenCanvas`, `screen.orientation` | 6 | 5 | platform |
| Worker processes that crashed (`GUI Input Test` and others) | 1 | 5 | one by one (`worker-<n>.log`) |
| Other: loader errors, viewers missing from `BABYLON` | 10 | 8 | one by one (`report.json`) |


## How it works

```
Babylon.js checkout (/code/playground/Babylon.js, any ref)        npm: @babylonjs/* 9.33.2 (the code that runs)
  config.json, webxr.json, ReferenceImages/, decoders  ──fetch──►  .cache/babylon-tests/<ref>/
                                                                          │
tests/babylon/vis-runner.ts ── N worker processes ─────────────────────────┘
  vis-worker.ts: headless GL (EGL) or WebGPU (Dawn) "page"  ─┐
  xr-worker.ts:  an OpenXR session on Monado (--xr)          ├─ BABYLON global, Babylon's harness steps, readback
                                                             └─► pixelmatch against the reference ─► out/babylon-vis/
```

- **The code under test** is the npm `@babylonjs/*` packages at the version the platform pins (`@babylonjs/core` 9.33.2), as ES modules, gathered into a `BABYLON` global the way the UMD bundle has it. Not the UMD bundle itself: the platform patches `@babylonjs/core`'s engine (image decoding, PBR), and a second copy of Babylon would not have those patches.
- **The tests** come from a local Babylon.js checkout. By default this is the tag of that same version (`9.33.2`), so tests and code match. Any other tag, branch, commit, or the checkout's working tree can be chosen.
- **The harness** is a port of Babylon's `visualizationPlaywright.utils.ts`, with the same engine options, the same snippet loading, the seeded `Math.random`, the same render loop and the same comparison: Playwright's pixelmatch (5.3.0, pinned to the version Playwright vendors), threshold 0.035, at most `errorRatio` % of pixels differing, default 1.1 %. Only the browser plumbing is replaced.

## Setup

### 1. This project

Needs Linux x64, Node.js 24+ and npm 11+.

```bash
git clone git@github.com:kirknock/xr-babylonjs-verify.git
cd xr-babylonjs-verify
npm install
npm run typecheck
```

`npm install` brings the platform (`@kirknock/node-openxr-core`, `-webgl`, `-webgpu`, `-dawn`, `-babylonjs`), the Babylon.js packages pinned to the platform's version (`@babylonjs/core`, `loaders`, `gui`, `materials`, `procedural-textures`, `post-processes`, `serializers`, `addons`, `@babylonjs/havok`), `pixelmatch` and `pngjs`. Keep every `@babylonjs/*` package on the same version as `@babylonjs/core`, or two copies of Babylon get installed.

### 2. A local Babylon.js repository

Any clone works, including a shallow one. Nothing in it is built or changed, except that a missing ref gets fetched into it.

```bash
git clone --depth=1 https://github.com/BabylonJS/Babylon.js.git /code/playground/Babylon.js
```

Point the project at it with `--checkout DIR` or `BABYLON_CHECKOUT`. The default is `/code/playground/Babylon.js`.

### 3. The test data

```bash
npm run babylon:fetch                                       # the pinned version's tag (9.33.2)
npm run babylon:fetch -- --checkout ~/src/Babylon.js        # another checkout
```

`scripts/babylon-tests-fetch.sh` extracts three things from the checkout into `.cache/babylon-tests/<ref>/` (gitignored):
- `packages/tools/tests/test/visualization/`: the test lists and about 1000 reference images;
- `packages/tools/babylonServer/public/`: the decoders the dev server serves (Draco, KTX2, Basis, meshopt, glslang, twgsl, Havok), as the tests' `baseUrl`;
- the browser harness, for reference.

If the checkout doesn't have the ref, it fetches just that ref (depth 1). That works in a shallow clone.

### 4. Choosing the Babylon.js version

**Another tag, branch or commit for the tests:** pass `--ref`, then run with the same `BABYLON_REF`.

```bash
npm run babylon:fetch -- --ref master                       # a branch of origin
npm run babylon:fetch -- --ref 9.38.1                       # a release tag
npm run babylon:fetch -- --ref worktree                     # the checkout's files as they are, local edits included
BABYLON_REF=master npm run test:babylon-vis -- --filter Fog
```

The script warns when the tests' Babylon.js version differs from the code that runs (`@babylonjs/core` in `node_modules`). Reference images then track the newer code, so expect differences unrelated to the platform.

**Running Babylon.js code from the local checkout** (not verified yet; for testing a Babylon.js change):
1. In the checkout, check out the ref and build the ES6 packages: `npm ci && npm run build:es6:libs`. They build in place, under `packages/public/@babylonjs/*`.
2. In this project, install them over the npm ones: `npm install --no-save /code/playground/Babylon.js/packages/public/@babylonjs/{core,loaders,gui,materials,procedural-textures,post-processes,serializers}`.
3. Fetch the same ref's tests (`--ref worktree` matches the files just built).
4. Run with `BABYLON_REF` set.

The platform packages pin `@babylonjs/core` 9.33.2 as a peer, and the platform warns about the version at startup. Its engine patches are written against 9.33.2. `npm install` restores the pinned packages.

### 5. Graphics and network

- **Headless WebGL2** needs EGL with GLES 3 (`libegl1 libgles2 libegl-mesa0 libgbm1 libgl1-mesa-dri` on Ubuntu). Mesa's llvmpipe (software) works, and is what CI and VMs get.
- **WebGPU** needs a Vulkan driver (`mesa-vulkan-drivers` gives lavapipe) and glibc 2.38+, for the Dawn build.
- **WebP images** (glTF `EXT_texture_webp`, Gaussian-splat SOG files) decode through the system's libwebp (`libwebp7` on Ubuntu), from node-openxr-core after 0.3.3.

### 6. Monado, for the XR stage

`--xr` needs an OpenXR runtime with its service running: Monado by default (`/usr/share/openxr/1/openxr_monado.json`), or `XR_RUNTIME_JSON`. Run `npm run probe` to check the runtime, and `npm run probe:env` for EGL and the runtime together.

```bash
monado-service &                                            # or your distribution's monado service
```

### 7. Trying unreleased platform fixes

To run against local builds of the node-openxr packages, from the workspace at `/code/sources/node-openxr` (or `NODE_OPENXR_DIR`):

```bash
scripts/platform-local.sh use        # build core, webgl, webgpu, babylonjs; copy each dist/ over node_modules/@kirknock/<package>/dist/;
                                     # and node-openxr-dawn's dawn.node if it differs (build it there first: npm run build)
scripts/platform-local.sh status     # which packages are local builds
scripts/platform-local.sh restore    # back to the installed versions
```

The script copies `dist/` rather than linking the packages: a linked package would resolve `@babylonjs/core` from the workspace, a second copy of Babylon that the platform's patches would not reach.

The harness needs node-openxr 0.3.3 or later: the page DOM, Workers and running `<script>`s come from node-openxr-core, the headless WebGPU page from node-openxr-webgpu's `startHeadlessWebGPU()`, and the `BABYLON` global from node-openxr-babylonjs's `createBabylonNamespace()`.

## Running the tests

```bash
npm run test:babylon-vis -- --filter "^(Fog|Sponza|Particles)$"         # a few, WebGL2
npm run test:babylon-vis -- --workers 6                                 # all of config.json (~870 tests on WebGL2)
npm run test:babylon-vis -- --engine webgpu --workers 4                 # the same on WebGPU (Dawn)
npm run test:babylon-vis -- --list webxr --xr --timeout 180             # webxr.json, inside a Monado session
npm run test:babylon-vis -- --xr --filter "^(Fog|Particles)$"           # config.json scenes, entered in XR
XR_NET=offline npm run test:babylon-vis -- --workers 6                  # from the mirror only
```

| Option | |
|---|---|
| `--engine webgl2\|webgpu` | the renderer (default `webgl2`) |
| `--list config\|webxr` | the test list (`config.json`, about 950 entries, or `webxr.json`) |
| `--filter <regex>` | test titles to run (case-insensitive) |
| `--workers N` | parallel worker processes (default 4; `--xr` always 1) |
| `--timeout <s>` | per test (default 60) |
| `--save-all` | write every test's picture, not only those that did not pass |
| `--xr` | each test inside an OpenXR session (below) |
| `--merge` | with `--filter`: put the re-run tests' results into the latest full run's report, instead of replacing it with a partial one |

Tests are dropped as Babylon drops them: those with `excludeFromAutomaticTesting`, or with the engine listed in `excludedEngines`.

**Results** go to `out/babylon-vis/<run>/`, where `<run>` is `webgl2`, `webgpu`, `webxr-webgl2-xr` and so on:
- `report.json`: every test's status (`pass`, `fail` with its diff ratio, or `error` with its message and stack), plus a summary that groups the errors by message;
- `<title>.actual.png` and `<title>.diff.png` for each test that did not pass;
- `worker-<n>.log`, with the workers' console output.

**Everything at once:** `npm run test:all` (`scripts/test-all.sh`) runs the four groups one after another, then writes TESTS.md and the galleries of all runs. It takes about 12 minutes.

```bash
npm run test:all                    # offline, from the mirror and ../xr-babylonjs-verify-assets
npm run test:all -- --local         # on local builds of the node-openxr packages (put back after)
npm run test:all -- --online        # XR_NET=auto: fetch what the mirror lacks
npm run test:all -- --no-xr         # WebGL2 and WebGPU only
```

- The XR groups need the OpenXR runtime's service running (Monado, or `XR_RUNTIME_JSON`); without it they are skipped, and TESTS.md keeps the previous XR runs (with their dates).
- A group with failing tests doesn't stop the others; the exit code is 1 if any group had an unexpected failure.
- The galleries are static files, written without opening anything: `out/babylon-vis/index.html` links to each run's `gallery.html`. They need a browser to look at, nothing to serve them (open them as files, or serve the folder as below).

**Each test**, as Babylon's harness does it:
1. `initEngine`: a new `Engine` (or `WebGPUEngine`) with the harness's options, decoder URLs pointing at the extracted `babylonServer/public/`, and Havok.
2. `prepareScene`: the seeded `Math.random`, then the scene. A playground snippet is fetched, parsed (V1 code, or V2 manifests with TypeScript transpiled) and run with `BABYLON`, `engine` and `canvas` in scope. A `scriptToRun` demo or a `sceneFolder` scene loads from the CDN.
3. `renderScene`: once the scene is ready, `renderCount` frames, with constant animation steps.
4. A GL error check, then the readback: composited over the page's greenyellow, compared with the reference.
5. Dispose. After an error the worker process is replaced, because a half-disposed scene breaks the next one. A crash or a timeout costs only that test.

**`--xr`:**
1. Each test runs in its own process: `startNodeXR()`, or `startNodeXRWebGPU({ readable: true })`, on the runtime.
2. The scene is created as above, then entered with `enterXRAsync("immersive-vr", "local-floor")`: on the scene's own default experience, or a new one if the scene has none. This replaces Babylon's IWER emulator and the click on the VR button.
3. 90 OpenXR frames run, and one frame is read from the swapchain.
4. A test passes when the frames render with no frame error and no GL error, and the picture is not blank. The head pose comes from the runtime, not IWER's preset, so the difference from the 800×400 reference (each eye scaled to 400×400) is reported but does not decide.

## What differs from Babylon's browser harness

| Browser (Playwright) | Here |
|---|---|
| `empty.html` on the dev server (`localhost:1337`), UMD bundles | `BABYLON` from the npm ES modules (`tests/babylon/babylon-global.ts`), `ADDONS` from `@babylonjs/addons`; classic scripts (earcut, Cannon, Oimo, Ammo, Recast) run with `vm.runInThisContext` from the extracted `public/` |
| the page's `<canvas id="babylon-canvas">`, 600×400 | the platform's canvas on a 600×400 RGBA8 texture (WebGL2, `tests/babylon/headless-gl.ts`) or its WebGPU canvas on a Dawn device (`headless-webgpu.ts`) |
| `window`, the DOM | the platform's browser environment (elements, appended `<script>`s that run, `Worker`, `FileReader`, `PointerEvent`, ...), plus `tests/babylon/page-shims.ts`: `window` is `globalThis`, and `getElementById("babylon-canvas")` |
| `requestAnimationFrame` | Babylon's `setTimeout` fallback (headless); the OpenXR frame loop (`--xr`) |
| `fetch`, `XMLHttpRequest` | the platform's `XMLHttpRequest`, with the mirror, and 3 tries on a network error |
| `eval(code)` in the page | `AsyncFunction("BABYLON", "engine", "canvas", code)` |
| `toHaveScreenshot()` | `readPixels` (or `copyTextureToBuffer`), composited over greenyellow, `pixelmatch` with the same thresholds |
| IWER + click on the VR button (`vr.webxr.test.ts`) | the platform's `navigator.xr` on OpenXR + `enterXRAsync` |


## Development

```bash
npm install                                     # commit package-lock.json
npm run typecheck
```

`.npmrc` pins the registry to `https://registry.npmjs.org/`, overriding any other registry set in `~/.npmrc`.

- The Babylon.js tests have their own runner (above); there is no other test suite.
- Diagnostics from the platform packages: `npm run probe`, `probe:env`, `probe:input`, `probe:bindings`, `pattern` (`scripts/tool.mjs` runs a tool a package ships).


## Conventions and constraints

- ESM with `nodenext` resolution: relative imports use the `.js` extension even for `.ts` sources.
- `strict`, `noUnusedLocals`, `noUnusedParameters` are on.
- Versions are pinned exactly. When upgrading, set the latest version of each `@kirknock/node-openxr-*` package (`-dawn` is versioned separately; `-webgl`/`-webgpu` peer-depend on `^` ranges of `-core`/`-dawn`), and keep `@babylonjs/*`, `iwer`, `koffi`, `@napi-rs/canvas` equal to the packages' peer pins, or duplicate copies get installed (startup warning).
- Doc comments at the top of each module explain what it does and why (including past bugs); keep them current when changing behavior.

## Layout

| Path | Holds |
|---|---|
| `tests/babylon/` | the Babylon.js test harness: `vis-runner.ts` (the CLI, worker processes, report), `vis-worker.ts` / `xr-worker.ts` (one page or one OpenXR session), `run-scene.ts` (Babylon's harness steps), `snippet.ts` (playground snippets), `babylon-global.ts`, `headless-gl.ts`, `headless-webgpu.ts`, `page-shims.ts`, `compare.ts`, `test-list.ts`, `paths.ts`, `gallery.ts` (`npm run babylon:gallery`), `tests-md.ts` (`npm run babylon:tests-md`), `rescore.ts` (`npm run babylon:rescore`), `known-failures.json` |
| `TESTS.md` | the latest full runs' results and an explanation and next step per issue (above) |
| `scripts/babylon-tests-fetch.sh` | `npm run babylon:fetch`: the test data from a Babylon.js checkout into `.cache/babylon-tests/<ref>/` |
| `scripts/test-all.sh` | `npm run test:all`: the four groups, TESTS.md and the galleries (above) |
| `scripts/platform-local.sh` | local builds of the node-openxr packages in place of the installed ones (above) |
| `scripts/tool.mjs` | runs a tool a node-openxr package ships (the `probe*` and `pattern` npm scripts) |
| `docs/platform-fixes/` | what each node-openxr package needed for Babylon.js's tests, the evidence, and the status |
| `../xr-babylonjs-verify-assets/network/` | (a separate local repository) the network content the tests load, a copy of the mirror kept in git: one file per URL, `<host>/<path>`, as node-openxr-core's `mirrorPath()` names them |
| `scripts/network.mjs` | `npm run network:restore` (the assets into the mirror; the runner does it before each run) and `npm run network:capture` (the mirror into the assets) |
| `.cache/` | (gitignored) the extracted test data, and the tests' working directory with its network mirror |
| `out/` | (gitignored) test results: `out/babylon-vis/<run>/` with the report, pictures and gallery |
| `.github/workflows/ci.yml` | CI, below |

## Upgrading

Check the latest versions (`npm view @kirknock/node-openxr-core version`, likewise for the others; `-dawn` is versioned on its own). Set them on the `@kirknock/node-openxr-*` entries in `package.json` and run `npm install`. If a release moves the shared libraries (`@babylonjs/*`, `iwer`, `koffi`, `@napi-rs/canvas`), change their pins to match. The packages' peer pins must equal this project's versions, or two copies get installed (startup warning).

## CI

`.github/workflows/ci.yml`, on every push to `main` and every PR: `npm ci` and the typecheck. The Babylon.js tests need a local Babylon.js checkout and run by hand. The project is private and not published.
