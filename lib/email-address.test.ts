import { describe, expect, it } from "vitest";

import { EMAIL_RE, normalizeEmailAddress } from "./email-address";
import { normalizeIdeaEmail } from "./idea-submission";
import { normalizeJobEmail } from "./job-application";

describe("normalizeEmailAddress — the address as every public form stores it", () => {
  it("trims, lowercases and removes NUL, which Postgres text refuses", () => {
    expect(normalizeEmailAddress("  Fan\u0000@Example.COM ")).toBe("fan@example.com");
  });

  it.each([[undefined], [null], [42], [{ email: "a@b.co" }]])(
    "is empty for %j — a forged request",
    (value) => {
      expect(normalizeEmailAddress(value)).toBe("");
    },
  );

  it("is the rule the /ideas and /careers forms apply too", () => {
    const forged = "Idea\u0000@Example.com";
    expect(normalizeIdeaEmail(forged)).toBe("idea@example.com");
    expect(normalizeJobEmail(forged)).toBe("idea@example.com");
  });
});

describe("EMAIL_RE — the lax shape check", () => {
  it.each([["fan@example.com"], ["a.b+c@sub.example.co"]])("accepts %j", (value) => {
    expect(EMAIL_RE.test(value)).toBe(true);
  });

  it.each([["fan@example"], ["fan example@x.com"], ["@example.com"], ["fan@@x.com"]])(
    "rejects %j",
    (value) => {
      expect(EMAIL_RE.test(value)).toBe(false);
    },
  );
});
