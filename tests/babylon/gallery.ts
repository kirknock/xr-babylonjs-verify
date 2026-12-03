/**
 * An HTML gallery of a test run: for each test, the reference image, what
 * rendered and pixelmatch's diff side by side, worst first, with filters by
 * status and a title search. Reads out/babylon-vis/<run>/report.json and
 * writes out/babylon-vis/<run>/gallery.html next to the run's pictures, plus
 * out/babylon-vis/index.html listing the runs. Open them in a browser
 * (file: URLs; the images are referenced relatively, nothing is copied).
 *
 * Each test is headed by its name, linked to its playground snippet when it
 * has one; every picture carries the test's name, and so does an enlarged one.
 * When done, the gallery opens in the default browser: the run's when one run
 * was named, otherwise the index.
 *
 * Usage: npm run babylon:gallery [-- <run>...] [-- --no-open]
 *   (default: every run with a report.json)
 *
 * A run's report names its test list, engine and test data ref; the reference
 * images come from that ref's .cache/babylon-tests/<ref>/. Tests that passed
 * have pictures only if the run used --save-all.
 */
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const OUT = join(dirname(fileURLToPath(import.meta.url)), "../../out/babylon-vis");

interface Result {
  index: number;
  title: string;
  status: "pass" | "fail" | "error";
  ratio?: number;
  message?: string;
  stack?: string;
  ms: number;
}

interface Report {
  summary: { babylonVersion: string; testsRef?: string; engine: string; list: string; xr?: boolean; total: number; pass: number; fail: number; error: number; seconds: number };
  results: Result[];
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** The worker's file name for a test's pictures (vis-worker.ts fileSafe). */
function fileSafe(title: string): string {
  return title.replace(/[^\w.-]+/g, "_").slice(0, 120);
}

const STYLE = `
:root { --bg: #f6f7f9; --card: #fff; --text: #1d2125; --muted: #5d6670; --line: #dde1e6; --pass: #1f7a3d; --fail: #b25b00; --error: #b3261e; --chip: #eef1f4; }
@media (prefers-color-scheme: dark) { :root { --bg: #15181c; --card: #1e2227; --text: #e4e7eb; --muted: #9aa3ad; --line: #30363d; --pass: #5cc883; --fail: #f0a04b; --error: #ff7b72; --chip: #2a2f36; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); font: 14px/1.45 system-ui, sans-serif; }
header { position: sticky; top: 0; z-index: 1; background: var(--bg); border-bottom: 1px solid var(--line); padding: 12px 16px; }
h1 { margin: 0 0 4px; font-size: 18px; }
.meta { color: var(--muted); font-size: 13px; }
.controls { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 10px; }
.controls button { border: 1px solid var(--line); background: var(--card); color: var(--text); border-radius: 999px; padding: 4px 12px; cursor: pointer; font: inherit; }
.controls button[aria-pressed="true"] { background: var(--text); color: var(--bg); border-color: var(--text); }
.controls input { flex: 1 1 220px; min-width: 0; border: 1px solid var(--line); background: var(--card); color: var(--text); border-radius: 6px; padding: 5px 10px; font: inherit; }
.controls select { border: 1px solid var(--line); background: var(--card); color: var(--text); border-radius: 6px; padding: 4px 8px; font: inherit; }
main { padding: 12px 16px 40px; display: grid; gap: 12px; }
.test { background: var(--card); border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px; }
.test h2 { margin: 0; font-size: 15px; display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; }
.badge { font-size: 12px; font-weight: 600; padding: 1px 8px; border-radius: 999px; background: var(--chip); }
.badge.pass { color: var(--pass); } .badge.fail { color: var(--fail); } .badge.error { color: var(--error); }
.num { color: var(--muted); font-size: 13px; font-variant-numeric: tabular-nums; }
.message { margin: 6px 0 0; color: var(--error); font-family: ui-monospace, monospace; font-size: 12px; white-space: pre-wrap; overflow-wrap: anywhere; }
.stack { color: var(--muted); }
.images { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; margin-top: 8px; }
figure { margin: 0; }
figcaption { color: var(--muted); font-size: 12px; margin-bottom: 2px; }
figure img { width: 100%; height: auto; display: block; border: 1px solid var(--line); border-radius: 4px; background: var(--chip); cursor: zoom-in; }
.missing { display: grid; place-items: center; aspect-ratio: 3 / 2; border: 1px dashed var(--line); border-radius: 4px; color: var(--muted); font-size: 12px; }
@media (max-width: 700px) { .images { grid-template-columns: 1fr; } }
.test h2 a { color: inherit; text-decoration: none; }
.test h2 a:hover { text-decoration: underline; }
dialog { padding: 0; border: 0; background: transparent; max-width: 96vw; }
dialog p { margin: 0 0 6px; color: #fff; font-size: 14px; }
dialog img { max-width: 96vw; max-height: 88vh; display: block; image-rendering: pixelated; }
dialog::backdrop { background: rgb(0 0 0 / 0.8); }
.empty { color: var(--muted); padding: 24px 0; }
`;

const SCRIPT = `
const tests = [...document.querySelectorAll(".test")];
const main = document.querySelector("main");
const search = document.querySelector("#search");
const sort = document.querySelector("#sort");
const counter = document.querySelector("#shown");
const empty = document.querySelector(".empty");
let status = new URLSearchParams(location.hash.slice(1)).get("status") || "notpass";
function apply() {
  const q = search.value.trim().toLowerCase();
  let shown = 0;
  for (const t of tests) {
    const ok = (status === "all" || (status === "notpass" ? t.dataset.status !== "pass" : t.dataset.status === status)) && (!q || t.dataset.title.toLowerCase().includes(q));
    t.hidden = !ok;
    if (ok) shown++;
  }
  counter.textContent = shown;
  empty.hidden = shown > 0;
  for (const b of document.querySelectorAll("[data-filter]")) b.setAttribute("aria-pressed", String(b.dataset.filter === status));
}
function order() {
  const key = sort.value;
  const val = (t) => key === "ratio" ? -(+t.dataset.ratio) : key === "time" ? -(+t.dataset.ms) : key === "title" ? t.dataset.title.toLowerCase() : +t.dataset.index;
  tests.sort((a, b) => { const x = val(a), y = val(b); return x < y ? -1 : x > y ? 1 : 0; });
  for (const t of tests) main.insertBefore(t, empty);
}
for (const b of document.querySelectorAll("[data-filter]")) b.addEventListener("click", () => { status = b.dataset.filter; location.hash = "status=" + status; apply(); });
search.addEventListener("input", apply);
sort.addEventListener("change", order);
const dialog = document.querySelector("dialog");
main.addEventListener("click", (e) => {
  if (e.target instanceof HTMLImageElement) {
    dialog.querySelector("img").src = e.target.src;
    dialog.querySelector("p").textContent = e.target.title;
    dialog.showModal();
  }
});
dialog.addEventListener("click", () => dialog.close());
order();
apply();
`;

async function buildRun(run: string): Promise<Report["summary"] | null> {
  const dir = join(OUT, run);
  const reportFile = join(dir, "report.json");
  if (!existsSync(reportFile)) return null;
  const report = JSON.parse(readFileSync(reportFile, "utf8")) as Report;
  const { summary } = report;

  // The test list of the run's data ref, for the reference images. paths.ts reads BABYLON_REF when first imported.
  process.env.BABYLON_REF = summary.testsRef ?? summary.babylonVersion;
  const { loadTests, referenceFile } = await import("./test-list.js");
  const byTitle = new Map(loadTests(summary.list, summary.engine as "webgl2" | "webgpu").map((t) => [t.title, t]));

  const image = (file: string | undefined, caption: string, testTitle: string): string =>
    file !== undefined && existsSync(file)
      ? `<figure><figcaption>${caption}</figcaption><img loading="lazy" src="${escapeHtml(relative(dir, file))}" alt="${escapeHtml(`${testTitle}: ${caption}`)}" title="${escapeHtml(`${testTitle}: ${caption}`)}"></figure>`
      : `<figure><figcaption>${caption}</figcaption><div class="missing">none</div></figure>`;

  const cards = report.results.map((r) => {
    const test = byTitle.get(r.title);
    const base = join(dir, fileSafe(r.title));
    const ratio = r.ratio !== undefined ? `${(r.ratio * 100).toFixed(2)} % differ` : "";
    const hasPictures = existsSync(`${base}.actual.png`);
    const message = r.message ? `<p class="message">${escapeHtml(r.message)}${r.stack ? `\n<span class="stack">${escapeHtml(r.stack)}</span>` : ""}</p>` : "";
    const images =
      hasPictures || r.status !== "pass"
        ? `<div class="images">${image(test ? referenceFile(test) : undefined, "reference", r.title)}${image(`${base}.actual.png`, "actual", r.title)}${image(`${base}.diff.png`, "diff", r.title)}</div>`
        : "";
    // The playground snippet, when the test has one (#ID#rev -> playground.babylonjs.com/#ID#rev).
    const name = test?.playgroundId
      ? `<a href="https://playground.babylonjs.com/${escapeHtml(test.playgroundId)}" target="_blank" rel="noopener" title="Open the snippet in the Babylon.js playground">${escapeHtml(r.title)}</a>`
      : escapeHtml(r.title);
    return `<section class="test" data-status="${r.status}" data-ratio="${r.ratio ?? (r.status === "error" ? 2 : 0)}" data-ms="${r.ms}" data-index="${r.index}" data-title="${escapeHtml(r.title)}">
<h2><span class="badge ${r.status}">${r.status}</span>${name}<span class="num">${ratio} · ${(r.ms / 1000).toFixed(1)} s</span></h2>${message}${images}</section>`;
  });

  const title = `Babylon.js ${summary.list} · ${summary.engine}${summary.xr ? " · XR" : ""}`;
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title><style>${STYLE}</style></head>
<body><header>
<h1>${escapeHtml(title)}</h1>
<div class="meta">Babylon.js ${escapeHtml(summary.babylonVersion)} · tests from ${escapeHtml(summary.testsRef ?? summary.babylonVersion)} · ${summary.pass} pass, ${summary.fail} fail, ${summary.error} error of ${summary.total} · ${Math.round(summary.seconds / 60)} min · <a href="../index.html">all runs</a></div>
<div class="controls">
<button data-filter="notpass">not passed</button><button data-filter="fail">fail</button><button data-filter="error">error</button><button data-filter="pass">pass</button><button data-filter="all">all</button>
<input id="search" type="search" placeholder="Search titles" aria-label="Search titles">
<select id="sort" aria-label="Sort"><option value="ratio">worst first</option><option value="index">list order</option><option value="title">title</option><option value="time">slowest first</option></select>
<span class="num"><span id="shown"></span> shown</span>
</div></header>
<main>${cards.join("\n")}<p class="empty" hidden>No tests match.</p></main>
<dialog><p></p><img alt="enlarged"></dialog>
<script>${SCRIPT}</script></body></html>
`;
  writeFileSync(join(dir, "gallery.html"), html);
  return summary;
}

const args = process.argv.slice(2);
const open = !args.includes("--no-open");
const requested = args.filter((a) => a !== "--no-open");
const runs = requested.length > 0 ? requested : existsSync(OUT) ? readdirSync(OUT).filter((d) => statSync(join(OUT, d)).isDirectory()) : [];
for (const run of runs) {
  const r = await buildRun(run);
  if (r === null) console.log(`babylon-gallery: ${run}: no report.json (still running?), skipped`);
  else console.log(`babylon-gallery: ${join(OUT, run, "gallery.html")}`);
}

// The index lists every run that has a gallery, built now or before.
const all = existsSync(OUT) ? readdirSync(OUT).filter((d) => existsSync(join(OUT, d, "gallery.html")) && existsSync(join(OUT, d, "report.json"))) : [];
const rows = all.map((run) => {
  const { summary: s } = JSON.parse(readFileSync(join(OUT, run, "report.json"), "utf8")) as Report;
  return `<tr><td><a href="${escapeHtml(run)}/gallery.html">${escapeHtml(run)}</a></td><td>${escapeHtml(s.list)}</td><td>${escapeHtml(s.engine)}${s.xr ? " (XR)" : ""}</td><td>${s.total}</td><td>${s.pass}</td><td>${s.fail}</td><td>${s.error}</td><td>${escapeHtml(s.testsRef ?? s.babylonVersion)}</td></tr>`;
});
writeFileSync(
  join(OUT, "index.html"),
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Babylon.js test runs</title>
<style>${STYLE} table { border-collapse: collapse; background: var(--card); } td, th { border: 1px solid var(--line); padding: 6px 10px; text-align: left; } th { color: var(--muted); font-weight: 600; } a { color: inherit; }</style></head>
<body><header><h1>Babylon.js test runs</h1><div class="meta">out/babylon-vis/</div></header><main><div style="overflow-x:auto"><table>
<tr><th>Run</th><th>List</th><th>Engine</th><th>Tests</th><th>Pass</th><th>Fail</th><th>Error</th><th>Tests from</th></tr>
${rows.join("\n")}</table></div></main></body></html>
`,
);
console.log(`babylon-gallery: ${join(OUT, "index.html")} (${all.length} run(s))`);

/** Opens a file in the default browser (xdg-open, open, start), detached; never fails the build. */
function openInBrowser(file: string): void {
  const url = pathToFileURL(file).href;
  const [command, commandArgs] =
    process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  try {
    const child = spawn(command, commandArgs, { detached: true, stdio: "ignore" });
    child.on("error", () => console.log(`babylon-gallery: could not run ${command}; open ${url}`));
    child.unref();
    console.log(`babylon-gallery: opening ${url}`);
  } catch {
    console.log(`babylon-gallery: open ${url}`);
  }
}

if (open) {
  const built = requested.length === 1 ? join(OUT, requested[0], "gallery.html") : join(OUT, "index.html");
  openInBrowser(existsSync(built) ? built : join(OUT, "index.html"));
}
