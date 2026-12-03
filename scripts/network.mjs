#!/usr/bin/env node
/**
 * The network content the tests load, kept in git in a local repository
 * beside this one: ../xr-babylonjs-verify-assets/network/ holds a copy of the
 * platform's mirror (.cache/babylon-tests/run/mirror/, one file per URL,
 * named by node-openxr-core's mirrorPath()), so runs work without network.
 *
 *   node scripts/network.mjs restore [--force]   the assets -> the mirror: copies each
 *                                                file the mirror lacks (--force: every file)
 *   node scripts/network.mjs capture             the mirror -> the assets: copies each new or
 *                                                changed file (partial downloads, *.tmp-*, are skipped)
 *
 * vis-runner.ts restores before every run, so a new checkout has the mirror
 * before its first test. After online runs fetch something new, capture it
 * and commit in xr-babylonjs-verify-assets.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const PROJECT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const NETWORK = join(PROJECT, "../xr-babylonjs-verify-assets/network");
export const MIRROR = join(PROJECT, ".cache/babylon-tests/run/mirror");

/** Every file under `dir`, as paths relative to it. */
function files(dir) {
  const out = [];
  const walk = (d) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const path = join(d, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && !/\.tmp-\d+-\d+$/.test(entry.name)) out.push(relative(dir, path));
    }
  };
  if (existsSync(dir)) walk(dir);
  return out;
}

/** Copies the files of `from` that `to` lacks, or that differ in size (`changed`), or all (`force`). */
function sync(from, to, { force = false, changed = false } = {}) {
  let copied = 0;
  let bytes = 0;
  const all = files(from);
  for (const file of all) {
    const source = join(from, file);
    const target = join(to, file);
    const sourceStat = statSync(source);
    if (!force && existsSync(target) && (!changed || statSync(target).size === sourceStat.size)) continue;
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(source, target);
    copied++;
    bytes += sourceStat.size;
  }
  return { total: all.length, copied, bytes };
}

const mb = (bytes) => `${(bytes / 1e6).toFixed(1)} MB`;

/** network/ -> the mirror (missing files, or every file with `force`). */
export function restoreNetwork(force = false) {
  return sync(NETWORK, MIRROR, { force });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, flag] = process.argv.slice(2);
  if (command === "restore") {
    if (!existsSync(NETWORK)) {
      console.log(`network: no ${relative(PROJECT, NETWORK)}/ (the local xr-babylonjs-verify-assets repository); the mirror keeps what it has`);
      process.exit(0);
    }
    const r = restoreNetwork(flag === "--force");
    console.log(`network: restored ${r.copied} of ${r.total} files (${mb(r.bytes)}) into ${relative(PROJECT, MIRROR)}/`);
  } else if (command === "capture") {
    const r = sync(MIRROR, NETWORK, { changed: true });
    console.log(`network: captured ${r.copied} new or changed of ${r.total} files (${mb(r.bytes)}) into ${relative(PROJECT, NETWORK)}/`);
  } else {
    console.error("usage: node scripts/network.mjs restore [--force] | capture");
    process.exit(2);
  }
}
