/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

vi.mock("@/lib/i18n/admin-client", async () => {
  const dicts = await import("@/lib/i18n/admin-dictionaries");
  return { useAdminT: () => dicts.ru };
});
const nav = vi.hoisted(() => ({ push: vi.fn(), search: "" }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: nav.push }),
  usePathname: () => "/admin/analytics",
  useSearchParams: () => new URLSearchParams(nav.search),
}));

import { ru } from "@/lib/i18n/admin-dictionaries";
import type { AnalyticsFilters as Filters } from "@/lib/admin-analytics";
import { AnalyticsFilters } from "./analytics-filters";

afterEach(cleanup);
beforeEach(() => {
  nav.push.mockReset();
  nav.search = "view=legacy&range=custom&from=2026-11-01&to=2026-11-30";
});

const tf = ru.analyticsFilters;

const FILTERS: Filters = {
  preset: "custom",
  from: new Date("2026-11-01T00:00:00.000Z"),
  to: new Date("2026-11-30T23:59:59.999Z"),
  prevFrom: new Date("2026-10-02T00:00:00.001Z"),
  prevTo: new Date("2026-11-01T00:00:00.000Z"),
  granularity: "day",
  granularityChoice: "auto",
  show: "all",
  channel: "all",
  campaign: "all",
  attribution: "first",
  status: "ag",
  customFrom: "2026-11-01",
  customTo: "2026-11-30",
};

// The legacy (paid-mode) filter bar: same per-keystroke bug as the main one,
// now a draft applied once; presets and the touch model expose their state.
describe("legacy AnalyticsFilters", () => {
  it("applies a custom range once, through Apply", () => {
    render(<AnalyticsFilters filters={FILTERS} shows={[]} channels={[]} campaigns={[]} />);
    const from = screen.getByLabelText(tf.fromDateAria);
    fireEvent.change(from, { target: { value: "0002-11-01" } });
    expect(nav.push).not.toHaveBeenCalled();
    fireEvent.change(from, { target: { value: "2026-10-01" } });
    fireEvent.click(screen.getByRole("button", { name: tf.apply }));
    expect(nav.push).toHaveBeenCalledTimes(1);
    expect(nav.push.mock.calls[0][0]).toBe(
      "/admin/analytics?view=legacy&range=custom&from=2026-10-01&to=2026-11-30",
    );
  });

  it("marks the active preset and touch model pressed", () => {
    render(<AnalyticsFilters filters={FILTERS} shows={[]} channels={[]} campaigns={[]} />);
    const group = screen.getByRole("group", { name: tf.presetsAria });
    expect(within(group).getByRole("button", { name: tf.customPreset })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(within(group).getByRole("button", { name: "7d" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(screen.getByRole("button", { name: tf.firstTouch })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    fireEvent.click(screen.getByRole("button", { name: tf.reset }));
    expect(nav.push).toHaveBeenCalledWith("/admin/analytics", { scroll: false });
  });

  // Below md the admin header wraps to two rows (~103px tall, z-30); a bar
  // pinned at 60px slid its preset chips under it. Sticky from md up only,
  // at top-16 — the same rule as SectionNav.
  it("pins itself only from md up, clear of the one-row header", () => {
    const { container } = render(
      <AnalyticsFilters filters={FILTERS} shows={[]} channels={[]} campaigns={[]} />,
    );
    const bar = container.firstElementChild as HTMLElement;
    const classes = bar.className.split(/\s+/);
    expect(classes).toEqual(expect.arrayContaining(["md:sticky", "md:top-16", "md:z-20"]));
    expect(classes).not.toContain("sticky");
    expect(classes.some((c) => /^top-/.test(c))).toBe(false);
  });
});
