import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import type { PulseData, RetentionCurve } from "@/lib/admin-analytics-v2";
import { DurationCompletionPlot, PulseChart, RetentionCurveChart } from "./spec-charts";
import { WorldMap } from "./world-map";

// The dashboard's static SVG charts (#512): every chart is a named image
// (role="img" + an accessible name the page builds from the data), and the
// pulse axis prints integer gridlines with no duplicates at low counts.

const LABELS = {
  wau: "Активные за 7 дней",
  newUsers: "Новые",
  returning: "Вернувшиеся",
  lost: "Потерянные",
  release: "Выход эпизода",
  summary: "График активной аудитории: максимум 1",
};

const pulse = (wau: number[]): PulseData => ({
  points: wau.map((w, i) => ({
    day: `2026-12-0${i + 1}`,
    wau: w,
    newUsers: w > 0 ? 1 : 0,
    returning: 0,
    lost: 0,
  })),
  windowDays: 7,
  netToday: { new: 0, lost: 0 },
  netWeek: { new: 0, lost: 0 },
  releases: [{ day: "2026-12-02", showTitle: "Show A", episodeNumber: 3 }],
});

const svgTexts = (html: string) =>
  [...html.matchAll(/<text[^>]*>([^<]*)</g)].map((m) => m[1]);

describe("PulseChart", () => {
  it("is a named image and labels days through the locale formatter", () => {
    const html = renderToStaticMarkup(
      <PulseChart data={pulse([1, 1, 0])} labels={LABELS} formatDay={(d) => `day:${d.slice(8)}`} />,
    );
    expect(html).toContain('role="img"');
    expect(html).toContain(`aria-label="${LABELS.summary}"`);
    expect(svgTexts(html)).toContain("day:01");
    expect(html).not.toContain(">12-01<");
    expect(html).toContain("Выход эпизода: Show A — E3");
  });

  it("falls back to a month-day label when the page passes no formatter", () => {
    const html = renderToStaticMarkup(<PulseChart data={pulse([1, 1, 0])} labels={LABELS} />);
    expect(svgTexts(html)).toContain("12-01");
    expect(svgTexts(html)).not.toContain("2026-12-01");
  });

  it("prints integer y ticks without duplicates at a max of 1, 3 and 5", () => {
    for (const [max, expected] of [
      [1, ["1"]],
      [3, ["1", "2", "3"]],
      [5, ["2", "4", "6"]],
    ] as const) {
      const html = renderToStaticMarkup(
        <PulseChart data={pulse([max, 0])} labels={LABELS} formatDay={() => "x"} />,
      );
      const ticks = svgTexts(html).filter((t) => /^\d+$/.test(t));
      expect(ticks).toEqual(expected);
    }
  });
});

describe("RetentionCurveChart", () => {
  const curve: RetentionCurve = {
    episodeId: "e1",
    title: "Pilot",
    showTitle: "Show A",
    episodeNumber: 1,
    seasonNumber: 1,
    durationSeconds: 30,
    bucketSeconds: 10,
    buckets: [
      { bucket: 0, views: 10 },
      { bucket: 1, views: 6 },
      { bucket: 2, views: 3 },
      { bucket: 3, views: 2 },
    ],
  };

  it("carries the summary the page built as its accessible name", () => {
    const html = renderToStaticMarkup(
      <RetentionCurveChart
        curve={curve}
        labels={{ yAxis: "% от начавших", views: "просмотров", noData: "нет", summary: "начали 10" }}
      />,
    );
    expect(html).toContain('aria-label="начали 10"');
  });
});

describe("DurationCompletionPlot", () => {
  it("has an accessible name (it had none)", () => {
    const html = renderToStaticMarkup(
      <DurationCompletionPlot
        items={[{ label: "S1E1", durationMinutes: 8, completionRate: 50 }]}
        emptyLabel="нет"
        ariaLabel="Точечный график для 1 эпизода"
      />,
    );
    expect(html).toContain('aria-label="Точечный график для 1 эпизода"');
  });
});

describe("WorldMap", () => {
  it("uses the localized names and accessible label the page passes", () => {
    const html = renderToStaticMarkup(
      <WorldMap
        data={{ MX: 3 }}
        emptyLabel="нет регистраций"
        formatValue={(n) => `регистраций: ${n}`}
        countryName={(iso) => (iso === "MX" ? "Мексика" : iso)}
        ariaLabel="Карта регистраций: стран с регистрациями — 1"
      />,
    );
    expect(html).toContain('aria-label="Карта регистраций: стран с регистрациями — 1"');
    expect(html).toContain("<title>Мексика — регистраций: 3</title>");
    expect(html).not.toContain("countries with data");
  });

  it("keeps its English defaults for callers that pass nothing", () => {
    const html = renderToStaticMarkup(<WorldMap data={{}} emptyLabel="No data" />);
    expect(html).toContain('aria-label="World map — No data"');
    expect(html).toContain("<title>Mexico — 0</title>");
  });
});
