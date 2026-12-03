/**
 * Stand-ins: network images a test loads from a host that won't serve them
 * here, replaced in the run's mirror by Babylon.js's own copy of the same
 * file, from the pinned Babylon sources (scripts/babylon-tests-fetch.sh
 * extracts it). The test then loads the image as Babylon's CI loads it.
 *
 * i.imgur.com answers HTTP 429 (Too Many Requests) to the platform and to a
 * real Chromium (the Claude desktop app's browser) on this machine alike, so
 * it is how imgur treats this machine or its network, not the platform's
 * requests; the test fails the same way on another machine, with an RTX 4070.
 * Babylon's playground keeps a copy of one of these images under its imgur id
 * (packages/tools/playground/public/textures/), and it matches what the
 * reference picture shows.
 *
 * A stand-in is written only where the mirror has no copy of the URL, so a
 * real download (from a machine imgur serves, XR_NET=auto) takes precedence.
 * When imgur rate-limits a request, the platform does not fall back to the
 * mirror (it does so only on 5xx). So online runs (XR_NET=auto) still get the
 * 429, and the stand-in applies to offline runs, the default.
 */
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DATA, RUN_DIR } from "./paths.js";

interface StandIn {
  /** The URL the test loads. */
  url: string;
  /** Babylon's copy, relative to the extracted packages/tools/. */
  file: string;
  /** The tests that load it. */
  tests: string[];
}

export const STAND_INS: StandIn[] = [
  {
    url: "https://i.imgur.com/JbvoYlB.png",
    file: "playground/public/textures/JbvoYlB.png",
    tests: ["Export GLTF Extension KHR_texture_transform"],
  },
];

/** The mirror's file for `url`, as node-openxr-core's mirrorPath() names it (host, then path segments). */
function mirrorFile(url: URL): string {
  const segments = url.pathname.split("/").filter((s) => s !== "" && s !== "." && s !== "..");
  return join(RUN_DIR, "mirror", url.hostname.toLowerCase(), ...segments);
}

/** Copies each stand-in the mirror lacks into it. Returns the URLs written. */
export function installStandIns(): string[] {
  const written: string[] = [];
  for (const { url, file } of STAND_INS) {
    const source = join(DATA, file);
    const target = mirrorFile(new URL(url));
    if (existsSync(target)) continue;
    if (!existsSync(source)) {
      console.log(`stand-ins: no ${source} (run npm run babylon:fetch); ${url} stays unserved`);
      continue;
    }
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(source, target);
    written.push(url);
  }
  if (written.length > 0) console.log(`stand-ins: ${written.join(", ")} from Babylon's own copies`);
  return written;
}
