/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import { ru } from "@/lib/i18n/admin-dictionaries";

vi.mock("@/lib/i18n/admin-client", async () => {
  const dicts = await import("@/lib/i18n/admin-dictionaries");
  return { useAdminT: () => dicts.ru };
});

const nav = vi.hoisted(() => ({
  push: vi.fn(),
  search: "",
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: nav.push }),
  usePathname: () => "/admin/analytics",
  useSearchParams: () => new URLSearchParams(nav.search),
}));

import type { SpecFilters } from "@/lib/admin-analytics-v2";
import {
  patchedHref,
  SpecAnalyticsFilters,
  SpecFiltersProvider,
  SpecPendingRegion,
  SpecWindowToggle,
} from "./spec-filters";

const ts = ru.analyticsSpec;

// The bar only reads these fields; built from a query string the way the
// server's parseSpecFilters would for these simple cases.
function parseSpecFiltersForTest(search: string): SpecFilters {
  const p = new URLSearchParams(search);
  const preset = (p.get("range") ?? "30d") as SpecFilters["preset"];
  const from = new Date("2026-11-05T10:00:00.000Z");
  const to = new Date("2026-12-05T10:00:00.000Z");
  return {
    preset,
    from,
    to,
    prevFrom: new Date("2026-10-06T10:00:00.000Z"),
    prevTo: from,
    source: p.get("src") ?? "all",
    country: p.get("geo") ?? "all",
    window: p.get("w") === "14" ? 14 : 7,
    episode: null,
    customFrom: preset === "custom" ? p.get("from") : null,
    customTo: preset === "custom" ? p.get("to") : null,
  };
}

afterEach(cleanup);
beforeEach(() => {
  nav.push.mockReset();
  nav.search = "";
});

function renderBar(search = "") {
  nav.search = search;
  const f = parseSpecFiltersForTest(search);
  render(
    <SpecFiltersProvider>
      <SpecAnalyticsFilters filters={f} countries={["MX", "US"]} countryNames={{ MX: "Мексика" }} />
      <SpecPendingRegion>
        <p>блоки</p>
      </SpecPendingRegion>
      <SpecWindowToggle days={f.window} />
    </SpecFiltersProvider>,
  );
  return f;
}

describe("patchedHref", () => {
  it("patches the current query and drops cleared keys", () => {
    expect(patchedHref("/admin/analytics", "range=7d&src=ig", { src: null, geo: "MX" })).toBe(
      "/admin/analytics?range=7d&geo=MX",
    );
    expect(patchedHref("/admin/analytics", "w=14", { w: null })).toBe("/admin/analytics");
  });
});

describe("SpecAnalyticsFilters", () => {
  it("names the presets in Russian and marks the active one pressed", () => {
    renderBar("range=7d");
    const group = screen.getByRole("group", { name: ts.rangeGroupAria });
    const week = within(group).getByRole("button", { name: "7 дней" });
    expect(week).toHaveAttribute("aria-pressed", "true");
    expect(within(group).getByRole("button", { name: "30 дней" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    fireEvent.click(within(group).getByRole("button", { name: "90 дней" }));
    expect(nav.push).toHaveBeenCalledWith("/admin/analytics?range=90d", { scroll: false });
  });

  it("labels the source buckets in Russian, Direct included", () => {
    renderBar();
    const source = screen.getByRole("combobox", { name: ts.filterSource });
    expect(within(source).getByRole("option", { name: "Прямые заходы" })).toBeInTheDocument();
    expect(within(source).getByRole("option", { name: "Прочее" })).toBeInTheDocument();
    fireEvent.change(source, { target: { value: "tiktok" } });
    expect(nav.push).toHaveBeenCalledWith("/admin/analytics?src=tiktok", { scroll: false });
    const country = screen.getByRole("combobox", { name: ts.filterCountry });
    expect(within(country).getByRole("option", { name: "Мексика" })).toBeInTheDocument();
  });

  it("narrows to a country and goes back to all of them", () => {
    renderBar();
    fireEvent.change(screen.getByRole("combobox", { name: ts.filterCountry }), {
      target: { value: "MX" },
    });
    expect(nav.push).toHaveBeenLastCalledWith("/admin/analytics?geo=MX", { scroll: false });

    cleanup();
    renderBar("geo=MX&range=7d");
    fireEvent.change(screen.getByRole("combobox", { name: ts.filterCountry }), {
      target: { value: "all" },
    });
    // "All countries" clears the key instead of writing geo=all.
    expect(nav.push).toHaveBeenLastCalledWith("/admin/analytics?range=7d", { scroll: false });
  });

  it("offers a reset only once something differs from the default view", () => {
    renderBar();
    expect(screen.queryByRole("button", { name: ts.resetFilters })).toBeNull();
    cleanup();
    renderBar("src=ig&geo=MX");
    fireEvent.click(screen.getByRole("button", { name: ts.resetFilters }));
    expect(nav.push).toHaveBeenCalledWith("/admin/analytics", { scroll: false });
  });

  it("commits a custom range once, through Apply, not per keystroke", () => {
    renderBar("range=custom&from=2026-11-01&to=2026-11-30");
    const from = screen.getByLabelText(ts.filterFrom);
    fireEvent.change(from, { target: { value: "0002-11-01" } });
    fireEvent.change(from, { target: { value: "2025-11-01" } });
    expect(nav.push).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: ts.applyRange }));
    expect(nav.push).toHaveBeenCalledTimes(1);
    expect(nav.push.mock.calls[0][0]).toBe(
      "/admin/analytics?range=custom&from=2025-11-01&to=2026-11-30",
    );
  });

  it("switches into a custom range seeded with the current window", () => {
    renderBar();
    fireEvent.click(screen.getByRole("button", { name: ts.filterCustom }));
    expect(String(nav.push.mock.calls[0][0])).toMatch(
      /^\/admin\/analytics\?range=custom&from=\d{4}-\d{2}-\d{2}&to=\d{4}-\d{2}-\d{2}$/,
    );
  });
});

describe("SpecWindowToggle", () => {
  it("marks the active window and switches to 14 days", () => {
    renderBar("w=14");
    const group = screen.getByRole("group", { name: ts.windowGroupAria });
    expect(within(group).getByRole("button", { name: "14 дн." })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    fireEvent.click(within(group).getByRole("button", { name: "7 дн." }));
    expect(nav.push).toHaveBeenCalledWith("/admin/analytics", { scroll: false });
  });
});

describe("SpecPendingRegion", () => {
  it("is not busy at rest", () => {
    renderBar();
    expect(screen.getByText("блоки").parentElement).not.toHaveAttribute("aria-busy");
    expect(screen.getByRole("status")).toHaveTextContent("");
  });

  it("throws a clear error without its provider", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<SpecPendingRegion>x</SpecPendingRegion>)).toThrow(
      /SpecFiltersProvider/,
    );
    spy.mockRestore();
  });
});
