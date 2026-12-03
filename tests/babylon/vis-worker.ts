/**
 * A vis-runner.ts worker: one page (headless context + browser environment +
 * BABYLON), then the tests the runner sends, one at a time, as the harness's
 * per-test sequence: init engine, prepare scene, render, GL error check,
 * screenshot comparison, dispose. The screenshot is the page: the canvas over
 * the background, then what the page shows over the canvas (the loading
 * screen's HTML), painted by node-openxr-core's page-paint.ts when the installed
 * core has it. Each test starts on a page whose body holds only the canvas. Results go back over IPC; the PNGs of a
 * test that did not pass are written next to the report.
 *
 * Messages: runner -> worker { index, test }, then { done: true };
 *           worker -> runner { ready } once the page is up, then a TestResult per test.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { compare, composite, overlayOnto, writePng } from "./compare.js";
import { disposeScene, initEngine, isGLError, prepareScene, renderScene } from "./run-scene.js";
import { referenceFile, type EngineName, type VisTest } from "./test-list.js";
import type { HeadlessPage } from "./headless-gl.js";

export interface TestResult {
  index: number;
  title: string;
  status: "pass" | "fail" | "error";
  /** Share of differing pixels (pass/fail). */
  ratio?: number;
  message?: string;
  /** The error's first stack frames. */
  stack?: string;
  ms: number;
}

const engineName = (process.env.VIS_ENGINE ?? "webgl2") as EngineName;
const outDir = process.env.VIS_OUT!;
const saveAll = process.env.VIS_SAVE_ALL === "1";
const width = Number(process.env.VIS_WIDTH ?? 600);
const height = Number(process.env.VIS_HEIGHT ?? 400);

function send(msg: object): Promise<void> {
  return new Promise((resolve) => process.send!(msg, () => resolve()));
}

/** node-openxr-core's page painter (0.3.5 and later), or null on an older core. */
const pagePaint = (await import("@kirknock/node-openxr-core/platform/page-paint.js" as string).catch(() => null)) as { paintPageOverlay(width: number, height: number): Uint8Array | null } | null;

/** A new page's body: only the canvas (a test's overlays, such as its loading screen, go with it). */
function clearPageBody(canvas: unknown): void {
  const body = (globalThis as { document?: { body?: { children?: unknown[]; removeChild?(node: unknown): unknown } } }).document?.body;
  for (const child of [...(body?.children ?? [])]) if (child !== canvas) body?.removeChild?.(child);
}

function fileSafe(title: string): string {
  return title.replace(/[^\w.-]+/g, "_").slice(0, 120);
}

/** The first errors a test logs, kept for its report line. */
const logged: string[] = [];
const consoleError = console.error.bind(console);
console.error = (...args: unknown[]) => {
  if (logged.length < 3) logged.push(args.map((a) => (a instanceof Error ? a.message : String(a))).join(" ").slice(0, 300));
  consoleError(...args);
};

async function runOne(BABYLON: unknown, page: HeadlessPage, index: number, test: VisTest): Promise<TestResult> {
  const started = Date.now();
  const result = (status: TestResult["status"], extra: Partial<TestResult> = {}): TestResult => ({ index, title: test.title, status, ms: Date.now() - started, ...extra });
  logged.length = 0;
  try {
    page.newPage?.();
    clearPageBody(page.canvas);
    await initEngine(BABYLON, page.canvas, engineName, test);
    await prepareScene(BABYLON, test);
    const ready = await renderScene(BABYLON, test.renderCount || 1, !!test.continueRenderingOnDone);
    if (!ready) return result("error", { message: `render: scene not rendered${logged.length ? `: ${logged[0]}` : ""}` });
    if (engineName === "webgl2" && isGLError()) return result("error", { message: "GL error after rendering" });

    let actual = composite(await page.readPixels(), test.canvasBackgroundColor);
    const overlay = pagePaint?.paintPageOverlay(width, height);
    if (overlay) actual = overlayOnto(actual, overlay);
    const reference = referenceFile(test);
    if (reference === undefined) return result("error", { message: `no reference image for ${test.title}` });
    const cmp = compare(actual, width, height, reference, test.errorRatio);
    if (!cmp.pass || saveAll) {
      const base = join(outDir, fileSafe(test.title));
      writePng(`${base}.actual.png`, actual, width, height);
      if (!cmp.pass) writePng(`${base}.diff.png`, cmp.diff, width, height);
    }
    return result(cmp.pass ? "pass" : "fail", { ratio: cmp.ratio });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const stack = err instanceof Error ? err.stack?.split("\n").slice(1, 6).map((l) => l.trim()).join(" | ") : undefined;
    return result("error", { message: message.slice(0, 500), stack });
  } finally {
    try {
      disposeScene();
    } catch {
      // a scene that fails to dispose must not stop the next test
    }
  }
}

async function main(): Promise<void> {
  mkdirSync(outDir, { recursive: true });
  let page: HeadlessPage;
  if (engineName === "webgpu") {
    const { createHeadlessWebGpuPage } = await import("./headless-webgpu.js");
    page = await createHeadlessWebGpuPage(width, height);
  } else {
    const { createHeadlessGlPage } = await import("./headless-gl.js");
    page = await createHeadlessGlPage(width, height);
  }
  const { installBabylonGlobal } = await import("./babylon-global.js");
  const { BABYLON, warnings } = await installBabylonGlobal();
  for (const w of warnings) console.log(`[vis-worker] script not loaded: ${w}`);

  // Tests arrive one at a time; the next is sent when this one's result is in.
  process.on("message", (msg: { index?: number; test?: VisTest; done?: boolean }) => {
    if (msg.done) process.exit(0);
    // After an error the page is not trusted with the next test (a half-disposed
    // scene breaks later ones): the worker ends and the runner starts a fresh one.
    void runOne(BABYLON, page, msg.index!, msg.test!).then(async (r) => {
      await send(r);
      if (r.status === "error") process.exit(0);
    });
  });
  // Rejections a scene leaves behind (an unawaited load) belong to the running test, not the worker.
  process.on("unhandledRejection", (err) => {
    // A rejected worker error is an Event: its message says what failed.
    const detail = err instanceof Event ? `${err.type} event: ${(err as Event & { message?: string }).message ?? ""}` : err;
    console.error("unhandled rejection:", detail);
  });
  await send({ ready: true });
}

main().catch((err: unknown) => {
  consoleError("[vis-worker] FAILED:", err);
  process.exit(1);
});
