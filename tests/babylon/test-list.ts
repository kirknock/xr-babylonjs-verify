/**
 * Babylon.js's visualization test lists (config.json, webxr.json), filtered
 * as its Playwright harness filters them: excludeFromAutomaticTesting and
 * excludedEngines drop a test.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { VISUALIZATION } from "./paths.js";

export type EngineName = "webgl2" | "webgpu";

/** One entry of a test list; only the fields the harness reads. */
export interface VisTest {
  title: string;
  playgroundId?: string;
  scriptToRun?: string;
  functionToCall?: string;
  sceneFolder?: string;
  sceneFilename?: string;
  specificRoot?: string;
  rootPath?: string;
  replace?: string;
  replaceUrl?: string;
  referenceImage?: string;
  renderCount?: number;
  errorRatio?: number;
  excludedEngines?: string[];
  excludeFromAutomaticTesting?: boolean;
  useReverseDepthBuffer?: string | number;
  useNonCompatibilityMode?: string | number;
  useLargeWorldRendering?: boolean;
  canvasBackgroundColor?: string;
  continueRenderingOnDone?: boolean;
}

export function loadTests(list: string, engine: EngineName, filter?: RegExp): VisTest[] {
  const raw = readFileSync(join(VISUALIZATION, `${list}.json`), "utf8");
  const config = JSON.parse(raw.replace(/^\uFEFF/, "")) as { tests: VisTest[] };
  return config.tests.filter(
    (t) => !t.excludeFromAutomaticTesting && !t.excludedEngines?.includes(engine) && (filter === undefined || filter.test(t.title)),
  );
}

/**
 * The reference image of a test, as toHaveScreenshot() finds it: the name as
 * given, or as Playwright sanitizes it for the file system (each run of
 * characters other than letters, digits and "-" becomes "-"). Undefined if neither exists.
 */
export function referenceFile(test: VisTest): string | undefined {
  const base = (test.referenceImage || test.title).replace(".png", "");
  const sanitized = base.replace(/[\x00-\x2C\x2E-\x2F\x3A-\x40\x5B-\x60\x7B-\x7F]+/g, "-");
  return [`${base}.png`, `${sanitized}.png`].map((name) => join(VISUALIZATION, "ReferenceImages", name)).find((file) => existsSync(file));
}
