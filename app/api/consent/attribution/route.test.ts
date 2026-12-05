import { describe, expect, it } from "vitest";

import { POST } from "./route";

// The route is a no-op on purpose — proxy.ts writes the cookies on its way
// here (proxy.test.ts, "the banner's «Accept all» on a campaign landing").
// What the route itself promises is only this: an empty 204, the same for
// every caller, with no cookie of its own.
describe("POST /api/consent/attribution", () => {
  it("answers an empty 204 and sets nothing itself", async () => {
    const res = POST();

    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    expect(res.headers.get("Set-Cookie")).toBeNull();
  });
});
