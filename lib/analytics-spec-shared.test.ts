import { describe, expect, it } from "vitest";

import { en, ru } from "@/lib/i18n/admin-dictionaries";
import {
  BLOCK_FILTER_SCOPE,
  describeFilterScope,
  SOURCE_BUCKETS,
  sourceBucketLabel,
} from "./analytics-spec-shared";

// The per-block filter scope is a statement about the loaders in
// lib/admin-analytics-v2.ts. Pinned here so a change to the map is
// deliberate; lib/admin-analytics-v2.test.ts checks the SQL-filtered blocks
// against the queries the loaders actually send.
describe("which filters each dashboard block honours", () => {
  it("pins every block's scope as the loaders apply it", () => {
    expect(BLOCK_FILTER_SCOPE).toEqual({
      kpis: { period: true, source: true, country: true },
      pulse: { period: true, source: true, country: true },
      funnel: { period: true, source: true, country: true },
      geo: { period: true, source: true, country: false },
      geoRelease: { period: false, source: true, country: false },
      matrix: { period: true, source: false, country: false },
      content: { period: true, source: true, country: true },
      watchTime: { period: true, source: false, country: false },
      release: { period: false, source: true, country: true },
    });
  });

  const words = (t: typeof ru) => ({
    period: t.analyticsSpec.scopePeriod,
    source: t.analyticsSpec.scopeSource,
    country: t.analyticsSpec.scopeCountry,
    applies: t.analyticsSpec.scopeApplies,
    ignores: t.analyticsSpec.scopeIgnores,
  });

  it("says in Russian what a block uses and what it ignores", () => {
    expect(describeFilterScope(BLOCK_FILTER_SCOPE.kpis, words(ru))).toBe(
      "Учитывает: период · источник · страну",
    );
    expect(describeFilterScope(BLOCK_FILTER_SCOPE.matrix, words(ru))).toBe(
      "Учитывает: период; не учитывает: источник · страну",
    );
    expect(describeFilterScope(BLOCK_FILTER_SCOPE.release, words(ru))).toBe(
      "Учитывает: источник · страну; не учитывает: период",
    );
  });

  it("says the same in English", () => {
    expect(describeFilterScope(BLOCK_FILTER_SCOPE.geo, words(en))).toBe(
      "Uses: period · source; ignores: country",
    );
  });

  it("does not print an empty 'uses' clause", () => {
    expect(
      describeFilterScope({ period: false, source: false, country: false }, words(en)),
    ).toBe("ignores: period · source · country");
  });
});

describe("source bucket labels", () => {
  it("translates direct/other and keeps brands", () => {
    const w = { direct: ru.analyticsSpec.sourceDirect, other: ru.analyticsSpec.sourceOther };
    expect(sourceBucketLabel("direct", w)).toBe("Прямые заходы");
    expect(sourceBucketLabel("other", w)).toBe("Прочее");
    expect(sourceBucketLabel("tiktok", w)).toBe("TikTok");
    expect(sourceBucketLabel("ig", w)).toBe("Instagram");
    expect(sourceBucketLabel("mystery", w)).toBe("mystery");
  });

  it("has a label for every bucket in both locales", () => {
    for (const t of [ru, en]) {
      const w = { direct: t.analyticsSpec.sourceDirect, other: t.analyticsSpec.sourceOther };
      for (const b of SOURCE_BUCKETS) {
        expect(sourceBucketLabel(b, w).length, b).toBeGreaterThan(0);
      }
    }
  });
});
