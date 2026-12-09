import { describe, expect, it } from "vitest";
import { SUBSCRIPTION_TIERS } from "../subscription-tiers";
import { tiersEn } from "./tiers-dictionaries";

describe("tiersEn", () => {
  it("builds the chooser CTA from a name and a formatted price", () => {
    expect(tiersEn.chooser.continueWith("Premium", "$25")).toBe(
      "Continue with Premium · $25/mo",
    );
    expect(tiersEn.chooser.choose("Superfan")).toBe("Choose Superfan");
  });

  it("builds the single-plan CTA", () => {
    expect(tiersEn.single.subscribeCta("$25")).toBe("Subscribe · $25/mo");
  });

  it("names every tier", () => {
    for (const t of SUBSCRIPTION_TIERS) {
      expect(tiersEn.names[t].length).toBeGreaterThan(0);
    }
  });

  it("carries no placeholder in any perk", () => {
    for (const s of [
      ...Object.values(tiersEn.perk),
      ...Object.values(tiersEn.perkShort),
    ]) {
      expect(s).not.toContain("[");
      expect(s).not.toMatch(/TBD|TODO/i);
    }
  });

  it("writes no price of its own — prices come from the tier table", () => {
    const strings = JSON.stringify(tiersEn);
    expect(strings).not.toMatch(/\$\d/);
  });
});
