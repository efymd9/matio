/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@/lib/i18n/admin-client", async () => {
  const dicts = await import("@/lib/i18n/admin-dictionaries");
  return { useAdminT: () => dicts.ru, useAdminLocale: () => "ru" };
});

import { ru } from "@/lib/i18n/admin-dictionaries";
import type { SeriesPoint } from "@/lib/admin-analytics";
import { TimeSeriesChart } from "./time-series-chart";

afterEach(cleanup);

// The legacy trend chart (#512): numbers in the admin locale (a bare
// toLocaleString could differ between server and browser above 1,000 — a
// hydration mismatch), a pressed state on the metric switch, and a text
// alternative for the bars.

const point = (key: string, signups: number): SeriesPoint =>
  ({ key, signups, trials: 0, free: 1200, conversions: 0, newSubs: 0 }) as SeriesPoint;

const SERIES = [point("2026-12-01 00:00:00", 2), point("2026-12-02 00:00:00", 3)];

describe("TimeSeriesChart", () => {
  it("formats the total in Russian and states the range, total and peak to a screen reader", () => {
    render(<TimeSeriesChart series={SERIES} granularity="day" freeMode />);
    // free mode opens on «Сессии» = the `free` series: 1 200 + 1 200
    expect(screen.getByText(/всего 2\s400/u)).toBeInTheDocument();
    const img = screen.getByRole("img");
    expect(img.getAttribute("aria-label")).toMatch(
      /^Сессии с 12-01 по 12-02: всего 2\s400, пик 1\s200$/u,
    );
  });

  it("marks the selected metric pressed and switches on click", () => {
    render(<TimeSeriesChart series={SERIES} granularity="day" freeMode />);
    const signups = screen.getByRole("button", { name: ru.timeSeriesChart.metricSignups });
    expect(signups).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(signups);
    expect(signups).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("img").getAttribute("aria-label")).toContain("всего 5");
  });
});
