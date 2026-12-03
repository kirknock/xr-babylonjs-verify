/**
 * Runs Babylon.js's visualization tests (config.json, or webxr.json with
 * --list webxr) on Babylon.js hosted in Node.js by the node-openxr platform,
 * against the reference images of the pinned Babylon.js version
 * (npm run babylon:fetch extracts them).
 *
 * Usage: npm run test:babylon-vis -- [--engine webgl2|webgpu] [--list config|webxr]
 *          [--filter <regex>] [--workers N] [--timeout <s>] [--save-all] [--xr] [--merge]
 *
 * The tests are spread over N worker processes (vis-worker.ts), each with its
 * own context, its working directory in .cache/babylon-tests/run/ (the
 * mirror caches the network loads there). Before the run, the copies kept in
 * git beside this project (../xr-babylonjs-verify-assets/network/,
 * scripts/network.mjs) fill in what the mirror lacks, so a new checkout runs
 * offline (XR_NET=offline). A test that crashes its worker or
 * runs past the timeout is an error; the worker is replaced and goes on.
 *
 * --xr runs each test inside an OpenXR session instead (xr-worker.ts), one
 * process per test and one at a time: needs the runtime (XR_RUNTIME_JSON,
 * Monado by default) running.
 *
 * Writes out/babylon-vis/<list-engine[-xr]>/ (config + webgl2: webgl2/): report.json, worker-<n>.log, and for each
 * test that did not pass, <title>.actual.png and .diff.png. Prints a summary,
 * with the errors grouped by message. tests/babylon/known-failures.json lists
 * the tests expected not to pass per engine: the exit code is 1 only for a
 * test outside it that did not pass.
 *
 * --merge, with --filter: re-run some tests of the latest full run and put
 * their results into its report.json, instead of replacing the report (and
 * its pictures) with a partial one. The other tests keep their results and
 * pictures. The summary keeps the full run's date and platform and lists
 * the merged re-runs (merged: date, titles, platform), which TESTS.md shows.
 */
import { execFileSync, fork, type ChildProcess } from "node:child_process";
import { createWriteStream, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BABYLON_REF, BABYLON_VERSION, OUT, PROJECT, RUN_DIR, SERVER_PUBLIC, VISUALIZATION } from "./paths.js";
import { loadTests, type EngineName, type VisTest } from "./test-list.js";
import { installStandIns } from "./stand-ins.js";
import type { TestResult } from "./vis-worker.js";

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] !== undefined ? process.argv[i + 1]! : fallback;
}

const engine = arg("engine", "webgl2") as EngineName;
const list = arg("list", "config");
const filterArg = arg("filter", "");
const xr = process.argv.includes("--xr");
const workers = xr ? 1 : Math.max(1, Number(arg("workers", "4")));
const timeoutMs = Number(arg("timeout", "60")) * 1000;
const saveAll = process.argv.includes("--save-all");
const [width, height] = list === "webxr" ? [800, 400] : [600, 400];

if (!existsSync(VISUALIZATION)) {
  console.error(`no Babylon.js ${BABYLON_REF} test data in ${VISUALIZATION}: run npm run babylon:fetch${BABYLON_REF === BABYLON_VERSION ? "" : ` -- --ref ${BABYLON_REF}`}`);
  process.exit(2);
}

const tests = loadTests(list, engine, filterArg ? new RegExp(filterArg, "i") : undefined);
const runName = `${list === "config" ? engine : `${list}-${engine}`}${xr ? "-xr" : ""}`;
const outDir = join(OUT, runName);
const merge = process.argv.includes("--merge");

interface Report {
  summary: Record<string, unknown> & { filter?: string | null; merged?: { date: string; titles: string[]; platform: Record<string, string> }[] };
  results: TestResult[];
}
/** --merge: the latest full run's report, which the re-run results go into. */
function previousReport(): Report {
  const file = join(outDir, "report.json");
  if (!existsSync(file)) {
    console.error(`babylon-vis: --merge needs a full run to merge into; no ${file}`);
    process.exit(2);
  }
  const report = JSON.parse(readFileSync(file, "utf8")) as Report;
  if (report.summary.filter) {
    console.error(`babylon-vis: --merge: the latest ${runName} run is itself partial (--filter ${report.summary.filter}); run the full group first`);
    process.exit(2);
  }
  return report;
}
const previous = merge ? previousReport() : null;
/** As vis-worker.ts names a test's pictures. */
const fileSafe = (title: string): string => title.replace(/[^\w.-]+/g, "_").slice(0, 120);

if (previous === null) {
  rmSync(outDir, { recursive: true, force: true });
} else {
  // Only the re-run tests' pictures go: they are written again if they still don't pass.
  for (const t of tests) for (const ext of [".actual.png", ".diff.png"]) rmSync(join(outDir, fileSafe(t.title) + ext), { force: true });
}
mkdirSync(outDir, { recursive: true });
mkdirSync(RUN_DIR, { recursive: true });
linkServerPublic();
// The network content kept in git, into the mirror where it lacks it.
execFileSync(process.execPath, [join(PROJECT, "scripts/network.mjs"), "restore"], { stdio: "inherit" });
// Babylon's own copies of images a host won't serve this platform (stand-ins.ts).
installStandIns();
console.log(`babylon-vis: ${tests.length} ${list} tests, ${engine}${xr ? " in an OpenXR session" : ""}, Babylon.js ${BABYLON_VERSION} (tests: ${BABYLON_REF}), ${workers} worker(s) -> ${outDir}`);

const results: TestResult[] = [];
let next = 0;
const started = Date.now();
const workerScript = fileURLToPath(new URL(xr ? "./xr-worker.ts" : "./vis-worker.ts", import.meta.url));
const tsx = import.meta.resolve("tsx");

function report(r: TestResult): void {
  results.push(r);
  const detail = r.status === "error" ? ` ${r.message}` : r.ratio !== undefined ? ` ${(r.ratio * 100).toFixed(2)}%` : "";
  const mark = r.status === "pass" ? "ok  " : r.status === "fail" ? "FAIL" : "ERR ";
  console.log(`${String(results.length).padStart(4)}/${tests.length} ${mark} ${r.title} (${(r.ms / 1000).toFixed(1)}s)${detail}`);
}

/** One worker slot: keeps a worker process fed until the list is done, replacing it after a crash or a timeout. */
function slot(n: number): Promise<void> {
  return new Promise((resolveSlot) => {
    const log = createWriteStream(join(outDir, `worker-${n}.log`), { flags: "a" });
    let child: ChildProcess;
    let current: { index: number; test: VisTest; start: number } | null = null;
    let timer: NodeJS.Timeout | undefined;

    const feed = (): void => {
      if (next >= tests.length) {
        child.send({ done: true });
        return;
      }
      const index = next++;
      current = { index, test: tests[index]!, start: Date.now() };
      clearTimeout(timer);
      timer = setTimeout(() => {
        report({ index, title: current!.test.title, status: "error", message: `timeout after ${timeoutMs / 1000}s`, ms: Date.now() - current!.start });
        current = null;
        child.kill("SIGKILL");
      }, timeoutMs);
      child.send({ index, test: current.test });
    };

    const spawn = (): void => {
      child = fork(workerScript, [], {
        cwd: RUN_DIR,
        execArgv: ["--import", tsx],
        // XR: Monado unless XR_RUNTIME_JSON names a runtime, as scripts/run.sh does.
        env: { ...process.env, ...(xr ? { XR_RUNTIME_JSON: process.env.XR_RUNTIME_JSON ?? "/usr/share/openxr/1/openxr_monado.json" } : {}), VIS_ENGINE: engine, VIS_OUT: outDir, VIS_SAVE_ALL: saveAll ? "1" : "0", VIS_WIDTH: String(width), VIS_HEIGHT: String(height) },
        stdio: ["ignore", "pipe", "pipe", "ipc"],
      });
      child.stdout!.pipe(log, { end: false });
      child.stderr!.pipe(log, { end: false });
      child.on("message", (msg: { ready?: boolean } & Partial<TestResult>) => {
        if (msg.ready) return feed();
        clearTimeout(timer);
        current = null;
        report(msg as TestResult);
        // A worker ends after an error (vis-worker.ts), an XR worker after every test; the replacement asks for the next one.
        if (msg.status !== "error" && !xr) feed();
      });
      child.on("exit", (code, signal) => {
        clearTimeout(timer);
        if (current !== null) {
          report({ index: current.index, title: current.test.title, status: "error", message: `worker crashed (${signal ?? `exit ${code}`})`, ms: Date.now() - current.start });
          current = null;
        }
        if (next < tests.length) spawn();
        else {
          log.end();
          resolveSlot();
        }
      });
    };
    spawn();
  });
}

await Promise.all(Array.from({ length: Math.min(workers, tests.length) }, (_, n) => slot(n)));
results.sort((a, b) => a.index - b.index);
const rerun = results.slice();
if (previous !== null) {
  // The full run's results, with the re-run tests' replaced in place (and any new ones appended).
  const byTitle = new Map(rerun.map((x) => [x.title, x]));
  const merged = previous.results.map((old) => {
    const fresh = byTitle.get(old.title);
    byTitle.delete(old.title);
    return fresh ? { ...fresh, index: old.index } : old;
  });
  results.splice(0, results.length, ...merged, ...byTitle.values());
}

const knownFile = join(PROJECT, "tests/babylon/known-failures.json");
const known: Record<string, string[]> = existsSync(knownFile) ? JSON.parse(readFileSync(knownFile, "utf8")) : {};
const knownSet = new Set(known[runName] ?? []);
const notPassed = results.filter((r) => r.status !== "pass");
const unexpected = notPassed.filter((r) => !knownSet.has(r.title));
const fixed = results.filter((r) => r.status === "pass" && knownSet.has(r.title));

const count = (s: TestResult["status"]): number => results.filter((r) => r.status === s).length;
const groups = new Map<string, string[]>();
for (const r of results.filter((r) => r.status === "error")) {
  const key = (r.message ?? "").replace(/https?:\/\/\S+/g, "<url>").replace(/\d+(\.\d+)?/g, "N").slice(0, 140);
  groups.set(key, [...(groups.get(key) ?? []), r.title]);
}
/** The node-openxr packages the run used: their versions, and whether scripts/platform-local.sh put local builds in place. */
function platformBuilds(): Record<string, string> {
  const builds: Record<string, string> = {};
  for (const name of readdirSync(join(PROJECT, "node_modules/@kirknock")).sort()) {
    const manifest = join(PROJECT, "node_modules/@kirknock", name, "package.json");
    if (!existsSync(manifest)) continue;
    const version = (JSON.parse(readFileSync(manifest, "utf8")) as { version: string }).version;
    builds[name] = existsSync(join(PROJECT, ".cache/platform-installed", name)) ? `${version} + local build` : version;
  }
  return builds;
}

const summary = {
  date: previous ? (previous.summary.date as string) : new Date().toISOString(),
  platform: previous ? previous.summary.platform : platformBuilds(),
  babylonVersion: BABYLON_VERSION,
  testsRef: BABYLON_REF,
  engine,
  list,
  xr,
  filter: previous ? null : filterArg || null,
  seconds: previous ? (previous.summary.seconds as number) : Math.round((Date.now() - started) / 1000),
  total: results.length,
  pass: count("pass"),
  fail: count("fail"),
  error: count("error"),
  unexpected: unexpected.map((r) => r.title),
  fixed: fixed.map((r) => r.title),
  errorGroups: [...groups].sort((a, b) => b[1].length - a[1].length).map(([message, titles]) => ({ message, count: titles.length, titles })),
  ...(previous?.summary.rescored ? { rescored: previous.summary.rescored } : {}),
  ...(previous ? { merged: [...(previous.summary.merged ?? []), { date: new Date().toISOString(), titles: rerun.map((x) => x.title), platform: platformBuilds() }] } : {}),
};
writeFileSync(join(outDir, "report.json"), `${JSON.stringify({ summary, results }, null, 2)}\n`);

console.log(`\nbabylon-vis: ${summary.pass} pass, ${summary.fail} fail, ${summary.error} error of ${summary.total} (${summary.seconds}s)`);
for (const g of summary.errorGroups.slice(0, 15)) console.log(`  ${String(g.count).padStart(4)} x ${g.message}`);
if (fixed.length > 0) console.log(`known failures that now pass (remove them from known-failures.json): ${fixed.map((r) => r.title).join(", ")}`);
console.log(`report: ${join(outDir, "report.json")}`);
console.log(unexpected.length === 0 ? "BABYLON VIS: PASS" : `BABYLON VIS: FAIL (${unexpected.length} unexpected)`);
process.exit(unexpected.length === 0 ? 0 : 1);

/**
 * The page's relative URLs resolve against the run directory (the workers'
 * cwd, which also holds the mirror); Babylon's test page is served from
 * babylonServer/public/. Its entries are linked in, so a snippet's
 * "babylonUsdImporter/testAssets/analytic.usda" loads as it does there.
 * Links are refreshed for the selected Babylon.js ref; real files are kept.
 */
function linkServerPublic(): void {
  if (!existsSync(SERVER_PUBLIC)) return;
  for (const name of readdirSync(SERVER_PUBLIC)) {
    const link = join(RUN_DIR, name);
    const stat = lstatSync(link, { throwIfNoEntry: false });
    if (stat !== undefined && !stat.isSymbolicLink()) continue;
    if (stat !== undefined) rmSync(link);
    symlinkSync(join(SERVER_PUBLIC, name), link);
  }
}
