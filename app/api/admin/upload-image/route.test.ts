import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

// The admin artwork upload-token issuer. It sits OUTSIDE proxy.ts's
// /admin(.*) gate, so the checks inside onBeforeGenerateToken are its only
// guard: an upload token is minted for an admin only, only for a pathname in
// the pinned artwork folders, and the token itself carries the image-type
// allowlist, the 15 MB cap and a random suffix — Vercel Blob enforces those
// on the upload, so a wrong type or an oversized file is refused there.
//
// The REAL handleUpload from @vercel/blob/client runs here: token generation
// is a local HMAC over the payload, no network. Its read-write token is a
// fake (a store id in the 4th `_` segment is all it parses). Without one,
// handleUpload would answer 400 BEFORE consulting our callback — so every
// refusal below also asserts its message, never a bare 400.
const h = vi.hoisted(() => ({
  admin: null as { id: string; role: string } | null,
  adminChecks: 0,
}));

vi.mock("@/lib/admin", () => ({
  getCurrentAdmin: async () => {
    h.adminChecks += 1;
    return h.admin;
  },
}));

import { POST } from "./route";

function tokenRequest(pathname: string) {
  return new Request("https://matio.test/api/admin/upload-image", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      type: "blob.generate-client-token",
      payload: { pathname, clientPayload: null, multipart: false },
    }),
  });
}

// The payload the client token carries — the same decoding Blob applies.
function tokenPayload(clientToken: string): Record<string, unknown> {
  const encoded = clientToken.split("_")[4] ?? "";
  const payload = Buffer.from(encoded, "base64").toString().split(".")[1] ?? "";
  return JSON.parse(Buffer.from(payload, "base64").toString());
}

beforeEach(() => {
  vi.stubEnv("BLOB_READ_WRITE_TOKEN", "vercel_blob_rw_dummystore_dummysecretdummysecret");
  h.admin = { id: "user_admin", role: "admin" };
  h.adminChecks = 0;
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("POST /api/admin/upload-image", () => {
  it("refuses a caller who is not an admin — signed out or a plain account — and mints nothing", async () => {
    h.admin = null; // getCurrentAdmin answers null for both
    const res = await POST(tokenRequest("shows/poster-a.png"));

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Not authorized to upload images" });
    expect(h.adminChecks).toBe(1);
  });

  it.each([
    ["shows/poster-a.png"],
    ["shows/hero-wide_2560.jpg"],
    ["actors/avatar-maria.webp"],
  ])("mints an admin a token for %s carrying the type allowlist, the cap and a random suffix", async (pathname) => {
    const res = await POST(tokenRequest(pathname));

    expect(res.status).toBe(200);
    const json = (await res.json()) as { type: string; clientToken: string };
    expect(json.type).toBe("blob.generate-client-token");
    expect(json.clientToken.startsWith("vercel_blob_client_dummystore_")).toBe(true);
    const payload = tokenPayload(json.clientToken);
    expect(payload).toMatchObject({
      pathname,
      allowedContentTypes: ["image/png", "image/jpeg", "image/webp", "image/avif", "image/gif"],
      maximumSizeInBytes: 15 * 1024 * 1024,
      addRandomSuffix: true,
    });
    // No upload-completed callback: nothing to call back into.
    expect(payload.onUploadCompleted).toBeUndefined();
  });

  it.each([
    ["backups/x.png"],
    ["shows/x.png"],
    ["shows/poster-"],
    ["shows/poster-a/b.png"],
    ["shows/hero-../x.png"],
    ["shows/poster-a.png/../../secrets"],
    ["actors/x.png"],
    ["/shows/poster-a.png"],
    ["shows/poster-a b.png"],
  ])("refuses an admin a token for the path %j", async (pathname) => {
    const res = await POST(tokenRequest(pathname));

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Invalid upload path" });
  });

  it("checks the admin before the path — a stranger learns nothing about the pin", async () => {
    h.admin = null;
    const res = await POST(tokenRequest("backups/x.png"));
    expect(await res.json()).toEqual({ error: "Not authorized to upload images" });
  });

  it("answers a body that is not JSON with a controlled 400, never a 500", async () => {
    const res = await POST(
      new Request("https://matio.test/api/admin/upload-image", { method: "POST", body: "{nope" }),
    );
    expect(res.status).toBe(400);
    expect(h.adminChecks).toBe(0);
  });

  it("refuses an upload-completed event without Blob's signature", async () => {
    const res = await POST(
      new Request("https://matio.test/api/admin/upload-image", {
        method: "POST",
        body: JSON.stringify({ type: "blob.upload-completed", payload: {} }),
      }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: expect.stringContaining("signature") });
    expect(h.adminChecks).toBe(0);
  });
});
