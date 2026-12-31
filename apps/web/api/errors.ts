/**
 * POST /api/errors — raccoglie gli errori del browser delle quattro app e li
 * inoltra al registro centrale. Solo same-origin, corpo piccolo, frequenza
 * limitata, campi scelti uno a uno.
 */
import { waitUntil } from "@vercel/functions";
import { pathOnly, scrub, sendErrorEvent } from "../src/server/error-report.js";
import { sendJson, type NodeRequest, type NodeResponse } from "../src/server/http.js";

const MAX_BODY_BYTES = 16 * 1024;
const WINDOW_MS = 60_000;
const PER_CLIENT = 20;
const PER_INSTANCE = 100;
const APPS = new Set(["web", "pack", "data", "crew"]);
const KINDS = new Set(["error", "rejection", "boundary"]);

// Per istanza: frena un client rumoroso, il limite vero lo applica il registro.
let windowStart = 0;
let total = 0;
const hits = new Map<string, number>();

function allowed(client: string): boolean {
  const now = Date.now();
  if (now - windowStart > WINDOW_MS) {
    windowStart = now;
    total = 0;
    hits.clear();
  }
  const count = (hits.get(client) ?? 0) + 1;
  hits.set(client, count);
  total += 1;
  return count <= PER_CLIENT && total <= PER_INSTANCE;
}

function header(req: NodeRequest, name: string): string {
  const value = req.headers[name];
  return (Array.isArray(value) ? value[0] : value) ?? "";
}

function sameOrigin(req: NodeRequest): boolean {
  const site = header(req, "sec-fetch-site");
  if (site && site !== "same-origin") return false;
  try {
    return new URL(header(req, "origin")).host === (header(req, "x-forwarded-host") || header(req, "host"));
  } catch {
    return false;
  }
}

async function readBody(req: NodeRequest): Promise<Record<string, unknown> | null> {
  try {
    // Su Vercel `req.body` è già letto; altrove si legge lo stream fermandosi al limite.
    let body = req.body;
    if (body === undefined && req.on) {
      body = await new Promise<string>((resolve, reject) => {
        let data = "";
        req.on!("data", (chunk) => {
          if (data.length <= MAX_BODY_BYTES) data += String(chunk);
        });
        req.on!("end", () => resolve(data));
        req.on!("error", reject);
      });
    }
    const raw = typeof body === "string" ? body : JSON.stringify(body ?? null);
    if (Buffer.byteLength(raw) > MAX_BODY_BYTES) return null;
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const text = (value: unknown, max: number) => (typeof value === "string" ? value.slice(0, max) : "");

export default async function handler(req: NodeRequest, res: NodeResponse): Promise<void> {
  if (req.method !== "POST") return sendJson(res, 405, { error: "method_not_allowed" });
  if (!sameOrigin(req)) return sendJson(res, 403, { error: "forbidden" });
  if (Number(header(req, "content-length") || 0) > MAX_BODY_BYTES) return sendJson(res, 413, { error: "too_large" });
  if (!allowed(header(req, "x-forwarded-for").split(",")[0].trim())) return sendJson(res, 429, { error: "rate_limited" });

  const body = await readBody(req);
  const message = text(body?.message, 4000);
  const app = text(body?.app, 10);
  const kind = text(body?.kind, 10);
  if (!body || !message || !APPS.has(app) || !KINDS.has(kind)) return sendJson(res, 400, { error: "invalid_report" });

  const name = text(body.name, 100) || "Error";
  waitUntil(
    sendErrorEvent({
      title: `[${app}] ${name}: ${scrub(message)}`,
      message,
      stack: text(body.stack, 8000) || undefined,
      severity: kind === "boundary" ? "error" : "warning",
      url: pathOnly(text(body.path, 600)),
      platform: "web-browser",
      metadata: { app, kind },
    }),
  );
  res.statusCode = 204;
  res.end();
}
