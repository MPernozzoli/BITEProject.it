/**
 * Invio degli errori di produzione al registro centrale di PynkStudio.
 * Senza `PYNK_ERRORS_KEY` non fa nulla. Non lancia mai e non ritenta.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { waitUntil } from "@vercel/functions";

const INGEST_URL = "https://admin.pynkstudio.eu/api/ingest/errors";
const TIMEOUT_MS = 2000;

export type ErrorEvent = {
  title: string;
  message?: string;
  stack?: string;
  severity?: "warning" | "error" | "critical";
  url?: string;
  platform?: string;
  metadata?: Record<string, string>;
};

/** Toglie email, telefoni, IBAN, token e query string da testo libero. */
export function scrub(text: string): string {
  return text
    // JSON.parse cita nel messaggio un pezzo del corpo ricevuto.
    .replace(/"[^\n]*"(\.\.\.)? is not valid JSON/g, '"…" is not valid JSON')
    .replace(/[\w.+-]+(@|%40)[\w-]+(\.[\w-]+)+/g, "[email]")
    .replace(/\bBearer\s+[\w.~+/=-]+/gi, "Bearer [token]")
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]*/g, "[token]")
    .replace(/(?<=[\w/.%-])[?#][\w.~%+-]+=[^\s"'():]*/g, "")
    .replace(/\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b/g, "[iban]")
    .replace(/\b(?=[\w-]*\d)[\w-]{32,}\b/g, "[token]")
    .replace(/(?<![\w:/.-])\+?\d(?:[ ().-]?\d){7,14}(?![\w:/-])/g, "[numero]");
}

/** Solo il percorso: niente origine, query o frammento. */
export function pathOnly(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return scrub(new URL(url, "http://localhost").pathname);
  } catch {
    return undefined;
  }
}

export async function sendErrorEvent(event: ErrorEvent): Promise<void> {
  const key = process.env.PYNK_ERRORS_KEY?.trim();
  if (!key) return;
  try {
    const environment = process.env.VERCEL_ENV;
    await fetch(INGEST_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        title: scrub(event.title).slice(0, 300),
        message: event.message && scrub(event.message).slice(0, 4000),
        stack: event.stack && scrub(event.stack).slice(0, 12000),
        severity: event.severity ?? "error",
        environment: environment === "production" || environment === "preview" ? environment : "development",
        url: event.url,
        release: process.env.VERCEL_GIT_COMMIT_SHA,
        platform: event.platform ?? "vercel-node",
        metadata: event.metadata,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    // Il registro errori non deve mai diventare a sua volta un errore.
  }
}

const requestScope = new AsyncLocalStorage<{ path?: string; method?: string; reported: boolean }>();

/** Gli errori Supabase e simili sono oggetti semplici: si legge solo il messaggio, mai `details`. */
function describe(error: unknown): { name: string; message: string; stack?: string } {
  const value = (error ?? {}) as { name?: unknown; code?: unknown; message?: unknown; stack?: unknown };
  return {
    name: String(value.name ?? value.code ?? "Errore"),
    message: typeof error === "string" ? error : typeof value.message === "string" ? value.message : "senza messaggio",
    stack: typeof value.stack === "string" ? value.stack : undefined,
  };
}

function capture(tag: string, error: unknown): Promise<void> {
  const scope = requestScope.getStore();
  if (scope) scope.reported = true;
  const { name, message, stack } = describe(error);
  return sendErrorEvent({
    title: `${tag} ${name}: ${message}`,
    message,
    stack,
    url: scope?.path,
    metadata: scope?.method ? { method: scope.method } : undefined,
  });
}

/** `console.error` che in più registra l'errore; l'ultimo argomento è l'errore. */
export function logError(tag: string, ...details: unknown[]): void {
  console.error(tag, ...details);
  waitUntil(capture(tag, details.length ? details[details.length - 1] : tag));
}

/**
 * Registra le eccezioni non gestite e le risposte 5xx di una funzione in `api/`
 * senza cambiarne stato, corpo o comportamento e senza leggere la richiesta.
 */
export function withErrorReport<Req, Res>(handler: (req: Req, res: Res) => unknown) {
  return (req: Req, res: Res): Promise<void> => {
    const { url, method } = req as { url?: string; method?: string };
    const scope = { path: pathOnly(url), method, reported: false };
    return requestScope.run(scope, async () => {
      try {
        await handler(req, res);
      } catch (error) {
        // Atteso: dopo il rilancio l'istanza può essere chiusa.
        await capture("[api] eccezione non gestita", error);
        throw error;
      }
      const status = (res as { statusCode?: number }).statusCode ?? 200;
      if (status >= 500 && !scope.reported) {
        const title = `HTTP ${status} ${method ?? ""} ${scope.path ?? ""}`;
        waitUntil(sendErrorEvent({ title, url: scope.path }));
      }
    });
  };
}
