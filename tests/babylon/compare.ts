/**
 * The screenshot comparison of Babylon's harness, which calls Playwright's
 * toHaveScreenshot(): the canvas over the page's background (greenyellow, or
 * the test's canvasBackgroundColor), compared with pixelmatch at threshold
 * 0.035, passing while the share of differing pixels is at most
 * errorRatio % (default 1.1 %).
 *
 * pixelmatch is pinned to 5.3.0 because Playwright (1.63, Babylon's version)
 * vendors that one (packages/utils/third_party/pixelmatch.js): its colour
 * difference is YIQ, which Babylon's threshold of 0.035 was tuned for.
 * pixelmatch 8 measures in OKLab, which is perceptual and so far stricter in
 * dark tones: with it, 43 of the 132 tests that differed in the 0.3.5 runs
 * failed only by small differences in shadows and dark areas that Playwright
 * accepts. Check the vendored version when Babylon moves to a newer Playwright.
 */
import { readFileSync, writeFileSync } from "node:fs";
import pixelmatch from "pixelmatch";
import { PNG } from "pngjs";

const BACKGROUNDS: Record<string, [number, number, number]> = {
  greenyellow: [0xad, 0xff, 0x2f],
  white: [255, 255, 255],
  black: [0, 0, 0],
};

/** The page as the browser composes it: premultiplied canvas pixels over the background. */
export function composite(rgba: Uint8Array, background = "greenyellow"): Uint8Array {
  const [br, bg, bb] = BACKGROUNDS[background] ?? BACKGROUNDS.greenyellow!;
  const out = new Uint8Array(rgba.length);
  for (let i = 0; i < rgba.length; i += 4) {
    const k = 1 - rgba[i + 3]! / 255;
    out[i] = Math.min(255, rgba[i]! + br * k);
    out[i + 1] = Math.min(255, rgba[i + 1]! + bg * k);
    out[i + 2] = Math.min(255, rgba[i + 2]! + bb * k);
    out[i + 3] = 255;
  }
  return out;
}

/** `overlay` (RGBA, not premultiplied: what the page paints over its canvas) over the composed page. */
export function overlayOnto(page: Uint8Array, overlay: Uint8Array): Uint8Array {
  const out = new Uint8Array(page);
  for (let i = 0; i < out.length; i += 4) {
    const a = overlay[i + 3]! / 255;
    if (a === 0) continue;
    for (let c = 0; c < 3; c++) out[i + c] = Math.round(overlay[i + c]! * a + out[i + c]! * (1 - a));
  }
  return out;
}

export function writePng(file: string, rgba: Uint8Array, width: number, height: number): void {
  const png = new PNG({ width, height });
  png.data = Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength);
  writeFileSync(file, PNG.sync.write(png));
}

export interface Comparison {
  /** Share of differing pixels, 0..1. */
  ratio: number;
  pass: boolean;
  diff: Uint8Array;
}

export function compare(actual: Uint8Array, width: number, height: number, referenceFile: string, errorRatio?: number): Comparison {
  const reference = PNG.sync.read(readFileSync(referenceFile));
  if (reference.width !== width || reference.height !== height) {
    throw new Error(`reference is ${reference.width}x${reference.height}, the canvas ${width}x${height}`);
  }
  const diff = new Uint8Array(width * height * 4);
  // As Playwright's compareImages(): expected first, only the threshold set.
  const differing = pixelmatch(reference.data, actual, diff, width, height, { threshold: 0.035 });
  const ratio = differing / (width * height);
  return { ratio, pass: ratio <= (errorRatio || 1.1) / 100, diff };
}
