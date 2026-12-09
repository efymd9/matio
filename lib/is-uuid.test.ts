import { describe, expect, it } from "vitest";

import { isUuid } from "./is-uuid";

describe("isUuid", () => {
  it("accepts a canonical UUID in either case", () => {
    expect(isUuid("3f0c2a4e-8b1d-4c6a-9e2f-5a7b8c9d0e1f")).toBe(true);
    expect(isUuid("3F0C2A4E-8B1D-4C6A-9E2F-5A7B8C9D0E1F")).toBe(true);
  });

  it.each([
    "",
    "not-a-uuid",
    "3f0c2a4e-8b1d-4c6a-9e2f-5a7b8c9d0e1", // one character short (a truncated link)
    "3f0c2a4e8b1d4c6a9e2f5a7b8c9d0e1f", // no hyphens
    "3f0c2a4e-8b1d-4c6a-9e2f-5a7b8c9d0e1f' or 1=1",
    " 3f0c2a4e-8b1d-4c6a-9e2f-5a7b8c9d0e1f",
  ])("rejects %j", (value) => {
    expect(isUuid(value)).toBe(false);
  });
});

describe("isUuid — a value that is not a string", () => {
  it.each([undefined, null, 42, {}, ["3f0c2a4e-8b1d-4c6a-9e2f-5a7b8c9d0e1f"]])(
    "rejects %j without throwing",
    (value) => {
      expect(isUuid(value)).toBe(false);
    },
  );

  it("accepts any version, as the Postgres uuid type does", () => {
    // v7 (time-ordered) and the nil UUID — neither is v1–5.
    expect(isUuid("018f3c4e-8b1d-7c6a-9e2f-5a7b8c9d0e1f")).toBe(true);
    expect(isUuid("00000000-0000-0000-0000-000000000000")).toBe(true);
  });
});
