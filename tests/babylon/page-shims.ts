/**
 * What Babylon's test page (babylonServer's empty.html) has that the
 * platform's browser environment does not: document.getElementById
 * ("babylon-canvas") is the page's canvas. (window is the global object in
 * the platform since node-openxr-core #6.)
 *
 * The rest of a page (elements, running <script>s, Worker, FileReader, a
 * headless requestAnimationFrame, PointerEvent, ...) comes from
 * node-openxr-core 0.3.3's page-dom.ts.
 */
type Element = Record<string, unknown>;

/** After the platform's environment: the page's canvas by id. */
export function installPageShims(canvas: unknown): void {
  const doc = (globalThis as unknown as { document: Element }).document;
  doc.getElementById = (id: string) => (id === "babylon-canvas" ? canvas : null);
}
