/**
 * Compares the saved pictures of the latest runs again, with the current
 * comparison (compare.ts), without rendering anything.
 *
 * Usage: npm run babylon:rescore [-- webgl2 webgpu]   (default: both config runs)
 *
 * For a change to the comparison itself, such as matching Playwright's
 * pixelmatch: each test that did not pass has its page saved as
 * <title>.actual.png, and is compared again with its reference image and
 * errorRatio. Its ratio and status in report.json are updated, a test that
 * passes now loses its .actual.png and .diff.png (as in a run), and the
 * summary's counts and unexpected list follow. Passing tests have no saved
 * picture and stay as they were: a comparison stricter than before needs a
 * new run to show its failures. Errors and timeouts are left alone. The XR
 * runs are skipped, as their comparison doesn't decide a test.
 *
 * The summary records the rescore (rescored: date and comparison), so
 * TESTS.md generated afterwards still describes a full run.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PNG } from "pngjs";
import { compare, writePng } from "./compare.js";
import { OUT, PROJECT } from "./paths.js";
import { loadTests, referenceFile, type EngineName } from "./test-list.js";

interface Result {
  title: string;
  status: "pass" | "fail" | "error";
  ratio?: number;
  message?: string;
}

/** As vis-worker.ts names a test's pictures. */
const fileSafe = (title: string): string => title.replace(/[^\w.-]+/g, "_").slice(0, 120);

const COMPARISON = "pixelmatch 5.3.0 (as Playwright 1.63's toHaveScreenshot), threshold 0.035";

const runs = (process.argv.slice(2).length > 0 ? process.argv.slice(2) : ["webgl2", "webgpu"]) as EngineName[];
const knownFile = join(PROJECT, "tests/babylon/known-failures.json");
const known: Record<string, string[]> = existsSync(knownFile) ? JSON.parse(readFileSync(knownFile, "utf8")) : {};

for (const engine of runs) {
  const outDir = join(OUT, engine);
  const reportFile = join(outDir, "report.json");
  if (!existsSync(reportFile)) {
    console.log(`rescore: no ${reportFile}; skipped`);
    continue;
  }
  const report = JSON.parse(readFileSync(reportFile, "utf8")) as { summary: Record<string, unknown>; results: Result[] };
  const tests = new Map(loadTests(report.summary.list as string, engine).map((t) => [t.title, t]));
  const changed: string[] = [];
  let missing = 0;
  for (const r of report.results.filter((x) => x.status === "fail")) {
    const test = tests.get(r.title);
    const reference = test && referenceFile(test);
    const base = join(outDir, fileSafe(r.title));
    if (test === undefined || reference === undefined || !existsSync(`${base}.actual.png`)) {
      missing++;
      continue;
    }
    const png = PNG.sync.read(readFileSync(`${base}.actual.png`));
    const cmp = compare(new Uint8Array(png.data), png.width, png.height, reference, test.errorRatio);
    const before = r.ratio ?? 0;
    r.ratio = cmp.ratio;
    if (cmp.pass) {
      r.status = "pass";
      rmSync(`${base}.actual.png`, { force: true });
      rmSync(`${base}.diff.png`, { force: true });
      changed.push(`  now passes: ${r.title} (${(before * 100).toFixed(2)} % -> ${(cmp.ratio * 100).toFixed(2)} %)`);
    } else {
      writePng(`${base}.diff.png`, cmp.diff, png.width, png.height);
    }
  }

  const count = (s: Result["status"]): number => report.results.filter((r) => r.status === s).length;
  const knownSet = new Set(known[engine] ?? []);
  report.summary.pass = count("pass");
  report.summary.fail = count("fail");
  report.summary.error = count("error");
  report.summary.unexpected = report.results.filter((r) => r.status !== "pass" && !knownSet.has(r.title)).map((r) => r.title);
  report.summary.fixed = report.results.filter((r) => r.status === "pass" && knownSet.has(r.title)).map((r) => r.title);
  report.summary.rescored = { date: new Date().toISOString(), comparison: COMPARISON };
  writeFileSync(reportFile, `${JSON.stringify(report, null, 2)}\n`);

  console.log(`rescore ${engine}: ${changed.length} now pass; ${report.summary.pass} pass, ${report.summary.fail} fail, ${report.summary.error} error of ${report.results.length}${missing ? ` (${missing} failures without a saved picture, unchanged)` : ""}`);
  for (const line of changed) console.log(line);
}
