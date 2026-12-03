/**
 * Playground snippets as eval-ready code: a port of preloadSnippetCode() in
 * Babylon's visualizationPlaywright.utils.ts and of the parts of
 * @tools/snippet-loader it uses (payload parsing, V2 manifests, legacy V1
 * exports, TS transpiling). Snippets are fetched through the platform's
 * XMLHttpRequest, so the mirror caches them and offline runs repeat.
 */
import ts from "typescript";
import { GLOBAL_CONFIG } from "./paths.js";

interface XhrLike {
  status: number;
  responseText: string;
  onload: (() => void) | null;
  onerror: (() => void) | null;
  open(method: string, url: string): void;
  send(): void;
}

/** One GET through the platform's XMLHttpRequest (mirror-backed). */
function getOnce(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    // The platform's XMLHttpRequest (installed with the browser environment); Node's lib has no type for it.
    const XHR = (globalThis as unknown as { XMLHttpRequest: new () => XhrLike }).XMLHttpRequest;
    const xhr = new XHR();
    xhr.open("GET", url);
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve(xhr.responseText) : reject(new Error(`GET ${url}: ${xhr.status}`)));
    xhr.onerror = () => reject(new Error(`GET ${url}: network error`));
    xhr.send();
  });
}

/** GET with 3 tries, 1 s apart: Node's fetch sees transient network errors that a browser would retry. */
export async function getText(url: string): Promise<string> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await getOnce(url);
    } catch (err) {
      if (attempt >= 3 || !String(err).includes("network error")) throw err;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

function transpile(source: string, fileName: string): string {
  return ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
      jsx: fileName.endsWith(".tsx") ? ts.JsxEmit.ReactJSX : undefined,
      esModuleInterop: false,
      allowJs: true,
      sourceMap: false,
      isolatedModules: true,
      strict: false,
      allowUmdGlobalAccess: true,
    },
    fileName,
  }).outputText;
}

const JS_ENTRY_FUNCTIONS = ["delayCreateScene", "delayLoadScene", "createScene", "CreateScene", "createscene"];

/** snippet-loader's GuessLanguage. */
function guessLanguage(code: string): "TS" | "JS" {
  if (code.includes("class Playground")) return "TS";
  if (JS_ENTRY_FUNCTIONS.some((fn) => code.includes(fn))) return "JS";
  if (!code) return "JS";
  const tsSignals = [
    /\binterface\s+[A-Za-z_]\w*/m,
    /\benum\s+[A-Za-z_]\w*/m,
    /\btype\s+[A-Za-z_]\w*\s*=/m,
    /\bimplements\s+[A-Za-z_]/m,
    /\breadonly\b/m,
    /\bpublic\b|\bprivate\b|\bprotected\b/m,
    /\babstract\s+class\b/m,
    /\bas\s+const\b/m,
    /\bimport\s+type\s+/m,
  ];
  const hasTypeAnn = /[:]\s*[A-Za-z_$][\w$.<>,\s?\\[\]|&]*\b(?![:=])/m.test(code);
  return tsSignals.some((r) => r.test(code)) || hasTypeAnn ? "TS" : "JS";
}

/** snippet-loader's AppendLegacyExports: V1 code as a module, host canvas/engine boilerplate dropped. */
function appendLegacyExports(code: string, language: "TS" | "JS"): string {
  let result = code;
  if (language === "JS") {
    const fnStart = result.search(/(?:var|let|const|function)\s+(?:createScene|delayCreateScene|delayLoadScene|createEngine|CreateScene)\b/);
    const preamble = fnStart > 0 ? result.slice(0, fnStart) : "";
    if (preamble) {
      const stripped = preamble
        .replace(/^[^\S\n]*(?:var|let|const)\s+canvas\s*=\s*document\.getElementById\s*\([^)]*\)\s*;?[^\S\n]*$/gm, "// [snippet-loader] canvas provided by host")
        .replace(/^[^\S\n]*(?:var|let|const)\s+engine\s*=\s*new\s+BABYLON\.\w*Engine\b[^;]*;?[^\S\n]*$/gm, "// [snippet-loader] engine provided by host");
      result = stripped + result.slice(fnStart);
    }
  }
  const defaultExport = language === "TS" ? "Playground" : (JS_ENTRY_FUNCTIONS.find((fn) => result.includes(fn)) ?? "createScene");
  result += `\nexport default ${defaultExport}\n`;
  if (language === "JS" && /\bfunction\s+createEngine\b|\bvar\s+createEngine\s*=|\bconst\s+createEngine\s*=|\blet\s+createEngine\s*=/.test(result)) {
    result += `\nexport { createEngine }\n`;
  }
  return result;
}

/** The harness's stripModuleSyntax: BABYLON is a global, imports are not needed. */
export function stripModuleSyntax(code: string): string {
  return code
    .replace(/^\s*import\b[\s\S]*?\bfrom\s+['"][^'"]*['"]\s*;?\s*$/gm, "")
    .replace(/^\s*import\s+['"][^'"]*['"]\s*;?\s*$/gm, "")
    .replace(/^\s*export\s+default\s+\w+\s*;?\s*$/gm, "")
    .replace(/^\s*export\s+default\s+(?=(?:async\s+)?function\b|class\b)/gm, "")
    .replace(/^\s*export\s+(?=const\b|let\b|var\b|(?:async\s+)?function\b|class\b)/gm, "")
    .replace(/^\s*export\s*\{[^}]*\}(?:\s*from\s*['"][^'"]*['"])?\s*;?\s*$/gm, "")
    .replace(/^\s*export\s*\*\s*(?:from\s*['"][^'"]*['"])?\s*;?\s*$/gm, "");
}

/** The harness's detectSceneCall. */
export function detectSceneCall(code: string): string {
  if (/class\s+Playground\b/.test(code) && /\bCreateScene\b/.test(code)) return "Playground.CreateScene(engine, canvas)";
  if (/\bdelayCreateScene\b/.test(code)) return "delayCreateScene(engine)";
  if (/\bdelayLoadScene\b/.test(code)) return "delayLoadScene(engine)";
  if (/\bCreateScene\b/.test(code) && !/\bcreateScene\b/.test(code)) return "CreateScene(engine)";
  return "createScene(engine)";
}

interface V2Manifest {
  files: Record<string, string>;
  entry?: string;
  language?: "JS" | "TS";
}

/** The snippet's entry file, transpiled: what ParseSnippetResponse puts in jsFiles[entry]. */
function entryCode(payload: Record<string, unknown>): string {
  let manifest: V2Manifest | undefined;
  if (payload.files && typeof payload.files === "object" && payload.v !== undefined) {
    manifest = payload as unknown as V2Manifest;
  } else {
    let code = String(payload.code ?? "");
    if (typeof payload.unicode === "string") code = Buffer.from(payload.unicode, "base64").toString("utf8");
    try {
      const maybeV2 = JSON.parse(code) as V2Manifest;
      if (maybeV2 && maybeV2.files && typeof maybeV2.files === "object") manifest = maybeV2;
    } catch {
      // not a V2 manifest: V1 legacy code
    }
    if (manifest === undefined) {
      const language = guessLanguage(code);
      const withExports = appendLegacyExports(code, language);
      return language === "TS" ? transpile(withExports, "index.ts") : withExports;
    }
  }
  const entry = manifest.entry || (manifest.language === "JS" ? "index.js" : "index.ts");
  const source = manifest.files[entry] ?? "";
  return /\.tsx?$/i.test(entry) ? transpile(source, entry) : source;
}

export interface Snippet {
  code: string;
  sceneCall: string;
}

/** preloadSnippetCode(): fetches and parses a playground snippet, e.g. "#ABC123#1". */
export async function loadSnippet(playgroundId: string): Promise<Snippet> {
  let id = playgroundId;
  if (id[0] !== "#" || id.indexOf("#", 1) === -1) id += "#0";
  let path = id.replace(/#/g, "/");
  if (!path.slice(1).includes("/")) path += "/0";
  const response = JSON.parse(await getText(`${GLOBAL_CONFIG.snippetUrl}${path}`)) as { jsonPayload?: string; payload?: string };
  const payload = JSON.parse(response.jsonPayload ?? response.payload ?? "{}") as Record<string, unknown>;
  const code = stripModuleSyntax(entryCode(payload));
  return { code, sceneCall: detectSceneCall(code) };
}
