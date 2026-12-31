import { afterEach, describe, expect, it, vi } from "vitest";
import { reportBrowserError } from "@shared/errors/report";

afterEach(() => vi.unstubAllGlobals());

describe("registro errori, browser", () => {
  it("ignora il rumore, deduplica e si ferma a 10", () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    reportBrowserError("error", "Script error.");
    reportBrowserError("error", "ResizeObserver loop limit exceeded");
    reportBrowserError("rejection", new DOMException("annullata", "AbortError"));
    reportBrowserError("error", new Error("x"), "chrome-extension://abc/content.js");
    expect(fetchMock).not.toHaveBeenCalled();

    reportBrowserError("error", new Error("uguale"));
    reportBrowserError("error", new Error("uguale"));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    for (let i = 0; i < 20; i += 1) reportBrowserError("error", new Error(`n ${i}`));
    expect(fetchMock).toHaveBeenCalledTimes(10);
  });
});
