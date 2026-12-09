import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("server-only", () => ({}));

// The RFC 8058 one-click unsubscribe target. Mailbox providers act on its
// status: a 2xx means "done", so it answers 200 only after the address is
// really off the list, and 400 for a link whose token does not verify —
// without touching the list. A GET (a client rendering the header as a plain
// link, a scanner prefetching it) never deletes: it is handed to the confirm
// page with the query kept. The database-failure branch is pinned in
// lib/log-audit.test.ts. The REAL token functions run here, under a fake
// signing key; only the deletion is faked.
const h = vi.hoisted(() => ({ unsubscribe: vi.fn() }));

vi.mock("@sentry/nextjs", () => ({ captureException: vi.fn() }));
vi.mock("@/lib/email-unsubscribe", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email-unsubscribe")>()),
  unsubscribeEmail: h.unsubscribe,
}));

import { unsubscribeUrls } from "@/lib/email-unsubscribe";
import { GET, POST } from "./route";

const ADDRESS = "fan@example.com";

function oneClick(url: string, method = "POST") {
  return new NextRequest(url, {
    method,
    ...(method === "POST" ? { body: "List-Unsubscribe=One-Click" } : {}),
  });
}

beforeEach(() => {
  vi.stubEnv("MUX_SIGNING_KEY_PRIVATE_KEY", "dummy-signing-key-for-tests");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://matio.test");
  h.unsubscribe.mockReset().mockResolvedValue(1);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("POST /api/email/unsubscribe (one-click)", () => {
  it("takes the address off the list and only then answers 200", async () => {
    const res = await POST(oneClick(unsubscribeUrls(ADDRESS).oneClick));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(h.unsubscribe).toHaveBeenCalledWith(ADDRESS);
  });

  it("answers 400 for a token that does not verify, and deletes nothing", async () => {
    const url = new URL(unsubscribeUrls(ADDRESS).oneClick);
    // The token of ANOTHER address on this address's link.
    url.searchParams.set("t", new URL(unsubscribeUrls("other@example.com").oneClick).searchParams.get("t")!);

    const res = await POST(oneClick(url.toString()));

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_token" });
    expect(h.unsubscribe).not.toHaveBeenCalled();
  });

  it.each([
    ["no query at all", "https://matio.test/api/email/unsubscribe"],
    ["a token of the wrong length", "https://matio.test/api/email/unsubscribe?e=ZmFuQGV4YW1wbGUuY29t&t=short"],
    ["an address that does not decode", "https://matio.test/api/email/unsubscribe?e=%%%&t=x"],
  ])("answers 400 for %s, and deletes nothing", async (_label, url) => {
    const res = await POST(oneClick(url));
    expect(res.status).toBe(400);
    expect(h.unsubscribe).not.toHaveBeenCalled();
  });

  it("never answers 2xx while the address is still on the list", async () => {
    h.unsubscribe.mockRejectedValueOnce(new Error("statement failed"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const res = await POST(oneClick(unsubscribeUrls(ADDRESS).oneClick));

    expect(res.status).toBe(500);
  });
});

describe("GET /api/email/unsubscribe", () => {
  it("hands off to the confirm page with the query kept, and never deletes", async () => {
    const link = new URL(unsubscribeUrls(ADDRESS).oneClick);

    const res = await GET(oneClick(link.toString(), "GET"));

    expect(res.status).toBe(307);
    const to = new URL(res.headers.get("location")!);
    expect(to.pathname).toBe("/unsubscribe");
    expect(to.search).toBe(link.search);
    expect(h.unsubscribe).not.toHaveBeenCalled();
  });

  it("hands off a bare GET without a dangling '?'", async () => {
    const res = await GET(oneClick("https://matio.test/api/email/unsubscribe", "GET"));
    expect(res.headers.get("location")).toBe("https://matio.test/unsubscribe");
  });
});
