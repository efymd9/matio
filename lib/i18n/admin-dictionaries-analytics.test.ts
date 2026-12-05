import { describe, expect, it } from "vitest";

import { en, ru } from "./admin-dictionaries";

// The analytics sections of the admin dictionary (#512). The owner read
// "COMPLETION", "RELEASE RET." and «рег-гейт» in the Russian dashboard; a
// Russian string with no Cyrillic at all is how an untranslated header
// looks, so the ru block is swept for them. Templates must interpolate,
// and the one factual error (the curve is built from 10-second segments,
// not "per-second tracking") stays fixed.

type Leaf = string | ((...args: never[]) => string);

function leaves(dict: object, prefix = ""): Array<[string, Leaf]> {
  return Object.entries(dict).flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "object" && value !== null) return leaves(value, path);
    return [[path, value as Leaf]];
  });
}

const hasCyrillic = (s: string) => /[Ѐ-ӿ]/u.test(s);

describe("analyticsSpec copy", () => {
  it("has no English-only header left in the Russian block", () => {
    for (const [path, value] of leaves(ru.analyticsSpec)) {
      if (typeof value !== "string") continue;
      if (path === "na") continue; // "—" by design
      expect(hasCyrillic(value), `${path}: ${value}`).toBe(true);
    }
  });

  it("uses no internal jargon in Russian", () => {
    const all = leaves(ru.analyticsSpec)
      .map(([, v]) => (typeof v === "string" ? v : ""))
      .join(" ");
    for (const word of ["леджер", "рег-гейт", "живост", "Зрителе-дней", "деплоя", "Completion", "retention"]) {
      expect(all, word).not.toContain(word);
    }
  });

  it("is translated, not pasted, between RU and EN", () => {
    const enLeaves = new Map(leaves(en.analyticsSpec));
    for (const [path, value] of leaves(ru.analyticsSpec)) {
      expect(enLeaves.has(path), path).toBe(true);
      if (typeof value === "string" && path !== "na") {
        expect(enLeaves.get(path), path).not.toBe(value);
      }
    }
  });

  it("describes the retention curve's real resolution", () => {
    expect(ru.analyticsSpec.curveNoData).toContain("10-секундные");
    expect(ru.analyticsSpec.curveNoData).not.toMatch(/посекундн/u);
    expect(en.analyticsSpec.curveNoData).toContain("10-second");
    expect(en.analyticsSpec.curveNoData).not.toMatch(/per-second/u);
  });

  it("names the rewatch column for what it counts: viewers", () => {
    expect(ru.analyticsSpec.thRewatches).toBe("Пересмотрели");
    expect(en.analyticsSpec.thRewatches).toBe("Rewatchers");
    expect(ru.analyticsSpec.thRewatchesHint).toContain("130%");
  });

  it("interpolates and pluralises in both locales", () => {
    expect(ru.analyticsSpec.pulseNetWeek(1, 2, 7)).toBe(
      "за последние 7 дней периода: +1 новый · −2 потерянных",
    );
    expect(ru.analyticsSpec.pulseNetWeek(5, 1, 2)).toBe(
      "за последние 2 дня периода: +5 новых · −1 потерянный",
    );
    // A one-day range: no "last 1 days" / «последние 1 день».
    expect(en.analyticsSpec.pulseNetWeek(1, 2, 1)).toBe(
      "the last day of the range: +1 new · −2 lost",
    );
    expect(ru.analyticsSpec.pulseNetWeek(1, 0, 1)).toBe(
      "за последний день периода: +1 новый · −0 потерянных",
    );
    expect(en.analyticsSpec.pulseNetWeek(3, 1, 7)).toBe(
      "last 7 days of the range: +3 new · −1 lost",
    );
    expect(ru.analyticsSpec.pulseWau(14)).toBe("Активные за 14 дней");
    expect(ru.analyticsSpec.kpiNorthStarSub(1, 1)).toBe("1 из 1 нового аккаунта");
    expect(ru.analyticsSpec.kpiNorthStarSub(2, 5)).toBe("2 из 5 новых аккаунтов");
    expect(ru.analyticsSpec.presetLabel("7d")).toBe("7 дней");
    expect(ru.analyticsSpec.presetLabel("custom")).toBe("custom");
    expect(en.analyticsSpec.presetLabel("7d")).toBe("7d");
    expect(ru.analyticsSpec.windowOption(14)).toBe("14 дн.");
    for (const t of [ru, en]) {
      expect(t.analyticsSpec.smallSampleTitle(2, 3)).toMatch(/2.*3/u);
      expect(t.analyticsSpec.smallSampleNote(5)).toContain("5");
      expect(t.analyticsSpec.durationPlotAria(3)).toContain("3");
      expect(t.analyticsSpec.worldMapAria("Map", 4)).toContain("4");
      expect(t.analyticsSpec.worldMapEmptyAria("Map")).toContain("Map");
      expect(t.analyticsSpec.curveAria(10, "50 %", "20 %")).toMatch(/10.*50 %.*20 %/u);
      expect(t.analyticsSpec.pulseAria("1", "2", 9, "3", 4, 5)).toMatch(/9.*4.*5/u);
      expect(t.analyticsSpec.selectionSummary("a", "b")).toBe("a — b");
    }
  });
});

describe("legacy dashboard MRR subtitle", () => {
  it("names the price it multiplies by — never a pasted one", () => {
    expect(ru.analytics.kpiActiveSub(3, 25)).toBe("3 активные подписки × $25");
    expect(en.analytics.kpiActiveSub(3, 25)).toBe("3 active × $25");
    expect(ru.analytics.kpiActiveSub(1, 25)).not.toContain("38");
  });

  it("formats counts in the admin locale, not the server's default", () => {
    expect(ru.analytics.sfVisitorsCount(1234)).toMatch(/^1\s234 посетителя$/u);
    expect(en.analytics.sfVisitorsCount(1234)).toBe("1,234 visitors");
  });
});

describe("charts and sessions copy", () => {
  it("has the null-aware delta words and the signed-in label in both locales", () => {
    expect(ru.charts.noPrevious).not.toBe(ru.charts.newDelta);
    expect(ru.charts.deltaPoints("5")).toBe("5 п.п.");
    expect(en.charts.deltaPoints("5")).toBe("5 pp");
    // A noun-like label opposite «Аноним», and no gender assumed.
    expect(ru.analyticsSessions.signedIn).toBe("С аккаунтом");
    expect(en.analyticsSessions.signedInTitle("user_1")).toContain("user_1");
    expect(ru.timeSeriesChart.chartAria("Сессии", "a", "b", "3", "2")).toBe(
      "Сессии с a по b: всего 3, пик 2",
    );
  });
});
