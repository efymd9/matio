import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("server-only", () => ({}));

// The first-party visit beacon. What it must guarantee, whatever is posted:
// it always answers an empty 204 (a beacon has no reader); it writes only for
// the aid in the httpOnly cookie, never one from the body; a known crawler,
// a malformed aid, a non-path or an /admin path writes nothing; and the
// campaign values reach the ledger through the same UTM normalisation the
// attribution pipeline uses. The ledger write itself (and its new-visitor
// brake) is lib/visitor.ts's, tested there.
const h = vi.hoisted(() => ({ record: vi.fn() }));

vi.mock("@/lib/visitor", () => ({ recordVisitorDay: h.record }));

import { POST } from "./route";

const AID = "6a1f0c2e-3b4d-4e5f-8a9b-0c1d2e3f4a5b";
const BROWSER =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

function beacon(
  body: unknown,
  { aid = AID as string | null, ua = BROWSER, raw }: { aid?: string | null; ua?: string; raw?: string } = {},
) {
  const headers = new Headers({ "user-agent": ua, "x-vercel-ip-country": "MX" });
  if (aid !== null) headers.set("cookie", `matio_aid=${aid}`);
  return new NextRequest("https://matio.test/api/t", {
    method: "POST",
    headers,
    body: raw ?? JSON.stringify(body),
  });
}

beforeEach(() => {
  h.record.mockReset().mockResolvedValue(undefined);
});

describe("POST /api/t", () => {
  it("records a page view for the cookie's aid, flags from the path, UTM normalised", async () => {
    const res = await POST(
      beacon({
        p: "/watch/the-show",
        r: "https://www.tiktok.com/",
        q: "?utm_source=TikTok&utm_medium=Paid%20Social&utm_campaign=Fall_Launch!",
        aid: "00000000-0000-4000-8000-000000000000", // ignored: never from the body
      }),
    );

    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    expect(h.record).toHaveBeenCalledTimes(1);
    const [aid, flags, meta] = h.record.mock.calls[0];
    expect(aid).toBe(AID);
    expect(flags).toEqual({ landedHome: false, showViewed: true });
    expect(meta).toMatchObject({
      firstPath: "/watch/the-show",
      referrer: "https://www.tiktok.com/",
      utmSource: "tiktok",
      utmMedium: "paidsocial",
      utmCampaign: "fall_launch",
      country: "MX",
    });
  });

  it("marks a home landing", async () => {
    await POST(beacon({ p: "/" }));
    expect(h.record.mock.calls[0][1]).toEqual({ landedHome: true, showViewed: false });
  });

  it.each([
    ["no aid cookie", null],
    ["a malformed aid", "not-a-uuid"],
  ])("writes nothing with %s", async (_label, aid) => {
    const res = await POST(beacon({ p: "/" }, { aid }));
    expect(res.status).toBe(204);
    expect(h.record).not.toHaveBeenCalled();
  });

  it("writes nothing for a known crawler", async () => {
    const res = await POST(
      beacon({ p: "/" }, { ua: "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)" }),
    );
    expect(res.status).toBe(204);
    expect(h.record).not.toHaveBeenCalled();
  });

  it.each([["/admin"], ["/admin/analytics"], ["https://evil.example/"], [""]])(
    "writes nothing for the path %j",
    async (p) => {
      const res = await POST(beacon({ p }));
      expect(res.status).toBe(204);
      expect(h.record).not.toHaveBeenCalled();
    },
  );

  it("answers 204 and writes nothing for a body that is not JSON", async () => {
    const res = await POST(beacon(null, { raw: "{not json" }));
    expect(res.status).toBe(204);
    expect(h.record).not.toHaveBeenCalled();
  });

  it("still answers 204 when the ledger write fails", async () => {
    h.record.mockRejectedValueOnce(new Error("connection terminated"));
    const res = await POST(beacon({ p: "/" }));
    expect(res.status).toBe(204);
  });
});
