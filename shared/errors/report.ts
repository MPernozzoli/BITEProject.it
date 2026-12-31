/**
 * Segnala gli errori del browser a `/api/errors` (stessa origine), che li pulisce
 * e li inoltra al registro centrale. Non lancia mai.
 */
export type BiteApp = "web" | "pack" | "data" | "crew";
export type ReportKind = "error" | "rejection" | "boundary";

const MAX_PER_PAGE = 10;
const EXTENSION_RE = /(chrome|moz|safari|safari-web)-extension:\/\//;
const NOISE_RE = /^script error\.?$|resizeobserver loop/i;
// Capitano dopo un deploy e si risolvono ricaricando: se restano, arrivano dall'error boundary.
const STALE_CHUNK_RE = /dynamically imported module|importing a module script failed|unable to preload css/i;

const sent = new Set<string>();
let app: BiteApp = "web";

export function reportBrowserError(kind: ReportKind, error: unknown, source = ""): void {
  try {
    const value = (error ?? {}) as { name?: unknown; message?: unknown; stack?: unknown };
    const name = typeof value.name === "string" ? value.name : "Error";
    const message =
      typeof error === "string" ? error : typeof value.message === "string" ? value.message : "Valore non-Error";
    const stack = typeof value.stack === "string" ? value.stack : undefined;
    if (name === "AbortError" || NOISE_RE.test(message) || EXTENSION_RE.test(`${source} ${stack}`)) return;
    if (kind !== "boundary" && STALE_CHUNK_RE.test(message)) return;

    const key = `${name}:${message}`;
    if (sent.size >= MAX_PER_PAGE || sent.has(key)) return;
    sent.add(key);

    void fetch("/api/errors", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        app,
        kind,
        name: name.slice(0, 100),
        message: message.slice(0, 1000),
        stack: stack?.slice(0, 6000),
        path: window.location.pathname,
      }),
      keepalive: true,
    }).catch(() => undefined);
  } catch {
    // La segnalazione non deve mai aggiungere un errore a quello segnalato.
  }
}

export function installErrorReporting(name: BiteApp): void {
  app = name;
  window.addEventListener("error", (event) => {
    reportBrowserError("error", event.error ?? event.message, event.filename);
  });
  window.addEventListener("unhandledrejection", (event) => {
    reportBrowserError("rejection", event.reason);
  });
}
