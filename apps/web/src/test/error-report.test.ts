import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import errorsHandler from "../../api/errors";
import { logError, scrub, sendErrorEvent, withErrorReport } from "@/server/error-report";
import type { NodeRequest, NodeResponse } from "@/server/http";

const fetchMock = vi.fn(async () => new Response(null, { status: 202 }));
const sentBody = (call = 0) => JSON.parse((fetchMock.mock.calls[call] as unknown as [string, RequestInit])[1].body as string);
const response = () => ({ statusCode: 200, setHeader: vi.fn(), end: vi.fn() }) satisfies NodeResponse;

beforeEach(() => {
  vi.stubEnv("PYNK_ERRORS_KEY", "pyk_test");
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  fetchMock.mockClear();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("registro errori, server", () => {
  it("toglie i dati personali e le query string", () => {
    const clean = scrub(
      "mario@example.com +39 333 123 4567 Bearer abc.def https://x.it/a?token=1 IT60X0542811101000000123456",
    );
    expect(clean).toBe("[email] [numero] Bearer [token] https://x.it/a [iban]");
    expect(scrub("at f (https://x.it/assets/index-Ab12.js:12:3456789)")).toContain("index-Ab12.js:12:3456789");
  });

  it("non riporta il corpo citato da JSON.parse", () => {
    expect(scrub(`Unexpected token 'x', "xx Mario Rossi" is not valid JSON`)).not.toContain("Mario");
    expect(scrub(`Unexpected token 'x', "xx Mario R"... is not valid JSON`)).not.toContain("Mario");
  });

  it("senza chiave tace", async () => {
    vi.stubEnv("PYNK_ERRORS_KEY", "");
    await sendErrorEvent({ title: "x" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("non lancia se il registro è irraggiungibile", async () => {
    fetchMock.mockRejectedValueOnce(new Error("rete"));
    await expect(sendErrorEvent({ title: "x" })).resolves.toBeUndefined();
  });

  it("registra un 500 senza query e non cambia la risposta", async () => {
    const res = response();
    await withErrorReport<NodeRequest, NodeResponse>((_req, r) => {
      r.statusCode = 500;
    })({ method: "GET", url: "/api/x?secret=1", headers: {} }, res);
    expect(res.statusCode).toBe(500);
    expect(sentBody()).toMatchObject({ title: "HTTP 500 GET /api/x", url: "/api/x" });
  });

  it("un errore già registrato con logError non viene contato due volte", async () => {
    await withErrorReport<NodeRequest, NodeResponse>((_req, r) => {
      logError("[x] failed", new TypeError("boom"));
      r.statusCode = 500;
    })({ method: "POST", url: "/api/x", headers: {} }, response());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sentBody().title).toBe("[x] failed TypeError: boom");
  });

  it("registra un'eccezione non gestita e la rilancia", async () => {
    const handler = withErrorReport<NodeRequest, NodeResponse>(() => {
      throw new Error("boom");
    });
    await expect(handler({ headers: {} }, response())).rejects.toThrow("boom");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("POST /api/errors", () => {
  const headers = { origin: "https://biteproject.it", host: "biteproject.it" };
  const body = { app: "web", kind: "error", message: "boom a@b.it", path: "/it/x?token=1", extra: "no" };
  const call = async (req: Partial<NodeRequest>) => {
    const res = response();
    await errorsHandler({ method: "POST", headers, body, ...req }, res);
    return res.statusCode;
  };

  it("inoltra solo i campi previsti, puliti", async () => {
    expect(await call({})).toBe(204);
    expect(sentBody()).toMatchObject({ title: "[web] Error: boom [email]", url: "/it/x", metadata: { app: "web" } });
    expect(JSON.stringify(sentBody())).not.toContain("extra");
  });

  it("rifiuta altre origini, altri metodi e corpi troppo grandi", async () => {
    expect(await call({ headers: { ...headers, origin: "https://evil.example" } })).toBe(403);
    expect(await call({ headers: { host: "biteproject.it" } })).toBe(403);
    expect(await call({ method: "GET" })).toBe(405);
    expect(await call({ body: { ...body, stack: "x".repeat(20_000) } })).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
