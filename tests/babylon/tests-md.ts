/**
 * TESTS.md from the latest full runs, and TESTS-DETAILS.md kept in step with it.
 *
 * Usage: npm run babylon:tests-md
 *
 * Reads out/babylon-vis/<run>/report.json of the runs it knows (config.json on
 * WebGL2 and WebGPU, webxr.json in an OpenXR session on both) and writes:
 *
 *   TESTS.md: when and on what the runs ran, a summary per group (total, pass,
 *   fail, timeout, error), then "Issues": a row per test that did not pass,
 *   with its group, FAIL / TIMEOUT / ERROR, the share of pixels that differ
 *   from the reference and its name, sorted by that share, largest first
 *   (timeouts and errors, which have none, last).
 *
 *   TESTS-DETAILS.md: a key/value table per issue (Name, Status, Explanation,
 *   Next step). This script owns Name and Status and keeps the Explanation
 *   and Next step written by hand; an issue new to the file gets "To review."
 *   in both, and an entry whose test no longer fails is dropped (listed on
 *   the console, its text stays in git history). Review the file after each
 *   run and replace every "To review.".
 *
 * A run made with --filter, or with fewer tests than its list has, is
 * partial: the script stops without writing anything, as it would drop the
 * details of every issue the partial run left out (a single-test debug run
 * replaces its group's report). --allow-partial writes anyway and keeps the
 * entries of a partial run's group, marking the run partial in the summary.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OUT, PROJECT } from "./paths.js";
import { loadTests, type EngineName } from "./test-list.js";

interface Result {
  title: string;
  status: "pass" | "fail" | "error";
  ratio?: number;
  message?: string;
}

interface Summary {
  date?: string;
  platform?: Record<string, string>;
  babylonVersion: string;
  testsRef?: string;
  engine: EngineName;
  list: string;
  xr?: boolean;
  filter?: string | null;
  seconds: number;
  total: number;
  /** Set by rescore.ts: the saved pictures were compared again, with this comparison. */
  rescored?: { date: string; comparison: string };
  /** Set by vis-runner --merge: tests re-run after the full run, their results merged into it. */
  merged?: { date: string; titles: string[] }[];
}

/** The runs, in the order of the summary, by their folder under out/babylon-vis/. */
const RUNS = [
  { dir: "webgl2", group: "WebGL2" },
  { dir: "webgpu", group: "WebGPU" },
  { dir: "webxr-webgl2-xr", group: "WebGL2XR" },
  { dir: "webxr-webgpu-xr", group: "WebGPUXR" },
];

type Status = "FAIL" | "TIMEOUT" | "ERROR";

interface Issue {
  group: string;
  status: Status;
  ratio: number | undefined;
  title: string;
  message: string | undefined;
}

const TODO = "To review.";
const TESTS_MD = join(PROJECT, "TESTS.md");
const DETAILS_MD = join(PROJECT, "TESTS-DETAILS.md");

const statusOf = (r: Result): Status | null =>
  r.status === "pass" ? null : r.status === "fail" ? "FAIL" : /^timeout\b/.test(r.message ?? "") ? "TIMEOUT" : "ERROR";

const percent = (ratio: number | undefined): string => (ratio === undefined ? "—" : `${(ratio * 100).toFixed(2)} %`);

/** A table cell: one line, pipes escaped. */
const cell = (text: string): string => text.replace(/\r?\n+/g, " ").replace(/\|/g, "\\|").trim();

/** The heading of an issue's entry in TESTS-DETAILS.md. */
const heading = (issue: Pick<Issue, "group" | "title">): string => `${issue.group}: ${issue.title}`;

/** GitHub's anchor for a heading: lower case, punctuation dropped, spaces to hyphens. */
function anchor(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N} _-]/gu, "")
    .replace(/ /g, "-");
}

/** The status line of an issue, as TESTS-DETAILS.md shows it. */
function statusLine(issue: Issue): string {
  const what = issue.status === "FAIL" ? `FAIL, ${percent(issue.ratio)} of pixels differ` : issue.status;
  return issue.status === "FAIL" || !issue.message ? `${what} (${issue.group})` : `${what} (${issue.group}): ${issue.message}`;
}

// The runs.
const runs: { group: string; summary: Summary; results: Result[]; partial: string | null }[] = [];
for (const { dir, group } of RUNS) {
  const file = join(OUT, dir, "report.json");
  if (!existsSync(file)) continue;
  const { summary, results } = JSON.parse(readFileSync(file, "utf8")) as { summary: Summary; results: Result[] };
  const listed = loadTests(summary.list, summary.engine).length;
  const partial = summary.filter ? `--filter ${summary.filter}` : results.length < listed ? `${results.length} of ${listed} tests` : null;
  runs.push({ group, summary, results, partial });
}
const allowPartial = process.argv.includes("--allow-partial");
const partialRuns = runs.filter((r) => r.partial !== null);
const partialGroups = new Set(partialRuns.map((r) => r.group));
if (partialRuns.length > 0 && !allowPartial) {
  for (const { group, partial } of partialRuns) console.error(`tests-md: ${group}'s latest run is partial (${partial})`);
  console.error("tests-md: nothing written; run the full group again (npm run test:all), or pass --allow-partial");
  process.exit(2);
}
if (runs.length === 0) {
  console.error(`tests-md: no runs in ${OUT}; run npm run test:babylon-vis first`);
  process.exit(2);
}

const issues: Issue[] = runs.flatMap(({ group, results }) =>
  results.flatMap((r) => {
    const status = statusOf(r);
    return status === null ? [] : [{ group, status, ratio: status === "FAIL" ? r.ratio : undefined, title: r.title, message: r.message }];
  }),
);
issues.sort((a, b) => (b.ratio ?? -1) - (a.ratio ?? -1) || a.group.localeCompare(b.group) || a.title.localeCompare(b.title));
const current = new Set(issues.map(heading));

// TESTS.md
const count = (results: Result[], status: Status | "PASS"): number =>
  results.filter((r) => (statusOf(r) ?? "PASS") === status).length;
const first = runs[0]!.summary;
const lines: string[] = [
  "# Test results",
  "",
  "Babylon.js's own visualization tests (`config.json`) and WebXR tests (`webxr.json`) on Babylon.js hosted in Node.js by the node-openxr packages, generated by `npm run babylon:tests-md` from the latest runs in `out/babylon-vis/`. Why each test fails, and what to do about it: [TESTS-DETAILS.md](TESTS-DETAILS.md).",
  "",
  `Babylon.js ${first.babylonVersion}, tests from ${first.testsRef ?? first.babylonVersion}.`,
  "",
  "## Summary",
  "",
  "| Group | Total | Pass | Fail | Timeout | Error | Run |",
  "|---|---|---|---|---|---|---|",
  ...runs.map(({ group, summary, results, partial }) => {
    const when = summary.date ? summary.date.slice(0, 16).replace("T", " ") + " UTC" : "";
    const rescored = summary.rescored ? `compared again ${summary.rescored.date.slice(0, 16).replace("T", " ")} UTC` : "";
    const reran = (summary.merged ?? []).map((m) => `${m.titles.length === 1 ? cell(m.titles[0]!) : `${m.titles.length} tests`} re-run ${m.date.slice(0, 16).replace("T", " ")} UTC`).join(", ");
    const run = [when, `${Math.round(summary.seconds / 60) || "<1"} min`, rescored, reran, partial ? `**partial: ${cell(partial)}**` : ""].filter(Boolean).join(", ");
    return `| ${group} | ${results.length} | ${count(results, "PASS")} | ${count(results, "FAIL")} | ${count(results, "TIMEOUT")} | ${count(results, "ERROR")} | ${run} |`;
  }),
  "",
  "- **WebGL2**, **WebGPU**: `config.json` on headless GL (EGL) and on WebGPU (Dawn).",
  "- **Compared again**: `npm run babylon:rescore` compared the run's saved pictures with the current comparison, without rendering again; passing tests have no saved picture and kept their result.",
  "- **Re-run**: tests run again after the full run (`npm run test:babylon-vis -- --filter ... --merge`), their results put into the full run's report.",
  "- **WebGL2XR**, **WebGPUXR**: `webxr.json` inside an OpenXR session on Monado. The head pose comes from the runtime, so the difference from the reference is reported but doesn't decide: a test fails only on frame errors or a blank picture.",
  "",
];
const platforms = [...new Set(runs.map((r) => JSON.stringify(r.summary.platform ?? {})))];
if (platforms.length === 1 && platforms[0] !== "{}") {
  const platform = JSON.parse(platforms[0]!) as Record<string, string>;
  lines.push(`Platform: ${Object.entries(platform).map(([name, version]) => `\`@kirknock/${name}\` ${version}`).join(", ")}.`, "");
} else if (platforms.length > 1) {
  lines.push("Platform: the runs used different builds:", "");
  for (const { group, summary } of runs) lines.push(`- ${group}: ${Object.entries(summary.platform ?? {}).map(([name, version]) => `\`@kirknock/${name}\` ${version}`).join(", ") || "not recorded"}`);
  lines.push("");
}
lines.push(
  "## Issues",
  "",
  `${issues.length} tests did not pass, sorted by the share of pixels that differ from the reference image, largest first.`,
  "",
  "| Group | Status | Difference | Test |",
  "|---|---|---|---|",
  ...issues.map((i) => `| ${i.group} | ${i.status} | ${percent(i.ratio)} | [${cell(i.title)}](TESTS-DETAILS.md#${anchor(heading(i))}) |`),
  "",
);
writeFileSync(TESTS_MD, lines.join("\n"));

// TESTS-DETAILS.md: the hand-written Explanation and Next step of each entry, by heading.
const kept = new Map<string, { explanation: string; next: string }>();
let intro: string | null = null;
if (existsSync(DETAILS_MD)) {
  const text = readFileSync(DETAILS_MD, "utf8");
  const firstEntry = text.search(/^## /m);
  intro = firstEntry === -1 ? text.trimEnd() : text.slice(0, firstEntry).trimEnd();
  for (const section of text.split(/^## /m).slice(1)) {
    const title = section.slice(0, section.indexOf("\n")).trim();
    const value = (key: string): string => new RegExp(`^\\| ${key} \\| (.*) \\|\\s*$`, "m").exec(section)?.[1]?.trim() ?? TODO;
    kept.set(title, { explanation: value("Explanation"), next: value("Next step") });
  }
}
const details: string[] = [
  intro ??
    [
      "# Test issues in detail",
      "",
      "One table per test in [TESTS.md](TESTS.md)'s Issues. `npm run babylon:tests-md` keeps the entries in step with the latest runs: it adds new issues, updates Name and Status, and drops tests that now pass. Explanation and Next step are written by hand: review them after every run, and replace every \"To review.\".",
    ].join("\n"),
  "",
];
const added: string[] = [];
for (const issue of issues) {
  const title = heading(issue);
  const text = kept.get(title);
  if (text === undefined || text.explanation === TODO) added.push(title);
  details.push(
    `## ${title}`,
    "",
    "| Key | Value |",
    "|---|---|",
    `| Name | ${cell(issue.title)} |`,
    `| Status | ${cell(statusLine(issue))} |`,
    `| Explanation | ${text?.explanation ?? TODO} |`,
    `| Next step | ${text?.next ?? TODO} |`,
    "",
  );
}
// A partial run's group keeps the entries the run left out, as they were.
const keptSections = existsSync(DETAILS_MD) ? readFileSync(DETAILS_MD, "utf8").split(/^## /m).slice(1) : [];
for (const section of keptSections) {
  const title = section.slice(0, section.indexOf("\n")).trim();
  if (!current.has(title) && partialGroups.has(title.split(":")[0]!)) details.push(`## ${section.trimEnd()}`, "");
}
writeFileSync(DETAILS_MD, details.join("\n"));

const dropped = [...kept.keys()].filter((t) => !current.has(t));
console.log(`tests-md: ${TESTS_MD} (${runs.map((r) => r.group).join(", ")}; ${issues.length} issues)`);
console.log(`tests-md: ${DETAILS_MD}: ${issues.length - added.length} reviewed, ${added.length} to review`);
for (const title of added) console.log(`  to review: ${title}`);
for (const title of dropped) {
  if (partialGroups.has(title.split(":")[0]!)) console.log(`  kept (left out by a partial run): ${title}`);
  else console.log(`  dropped (passes now): ${title}`);
}
for (const { group, partial } of runs) if (partial) console.log(`  partial run: ${group} (${partial})`);
