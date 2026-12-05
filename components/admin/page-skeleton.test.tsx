/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { en, ru } from "@/lib/i18n/admin-dictionaries";

// What an admin route shows while its server component reads the database
// (#512) — and the three loading.tsx files that mount it. The contract: a
// status region that says "loading" to a screen reader, marked busy, whose
// bars are hidden from it; the list shape for a section, the detail shape
// for a show or a season.
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/lib/i18n/admin-actions", () => ({ setAdminLocale: async () => {} }));

import { AdminLocaleProvider } from "@/lib/i18n/admin-client";
import { AdminPageSkeleton } from "./page-skeleton";
import AdminLoading from "@/app/admin/loading";
import ShowLoading from "@/app/admin/shows/[id]/loading";
import SeasonLoading from "@/app/admin/shows/[id]/seasons/[seasonId]/loading";

afterEach(cleanup);

function expectSkeleton(variant: "list" | "detail", label = ru.adminUi.loading) {
  const status = screen.getByRole("status");
  expect(status).toHaveAttribute("aria-busy", "true");
  expect(status).toHaveAttribute("data-variant", variant);
  // The one thing a screen reader hears, and the only text there is.
  const sr = status.querySelector(".sr-only");
  expect(sr).toHaveTextContent(label);
  expect(status).toHaveTextContent(label);
  expect(status.textContent).toBe(label);
  // Every bar is decoration.
  for (const block of status.querySelectorAll(":scope > div")) {
    expect(block).toHaveAttribute("aria-hidden");
  }
  return status;
}

describe("AdminPageSkeleton", () => {
  it("defaults to the list shape: a title and rows", () => {
    render(<AdminPageSkeleton />);
    const status = expectSkeleton("list");
    expect(status.querySelectorAll(".divide-y > div")).toHaveLength(6);
  });

  it("the detail shape is a narrower title and two panels, no rows", () => {
    render(<AdminPageSkeleton variant="detail" />);
    const status = expectSkeleton("detail");
    expect(status).toHaveClass("max-w-4xl");
    expect(status.querySelector(".divide-y")).toBeNull();
    expect(status.querySelectorAll(".rounded-2xl")).toHaveLength(2);
  });

  it("speaks the admin's language", () => {
    render(
      <AdminLocaleProvider locale="en">
        <AdminPageSkeleton />
      </AdminLocaleProvider>,
    );
    expectSkeleton("list", en.adminUi.loading);
  });

  it("only pulses when the viewer allows motion", () => {
    const { container } = render(<AdminPageSkeleton />);
    const animated = container.querySelectorAll("[class*='animate-pulse']");
    expect(animated.length).toBeGreaterThan(0);
    for (const el of animated) {
      expect(el.className).toMatch(/(^|\s)motion-safe:animate-pulse(\s|$)/);
      expect(el.className).not.toMatch(/(^|\s)animate-pulse(\s|$)/);
    }
  });
});

describe("the admin's loading.tsx files", () => {
  it("app/admin — a section is a list", () => {
    render(<AdminLoading />);
    expectSkeleton("list");
  });

  it("app/admin/shows/[id] — a show (and show → season) is a detail page", () => {
    render(<ShowLoading />);
    expectSkeleton("detail");
  });

  it("app/admin/shows/[id]/seasons/[seasonId] — a season → episode is a detail page", () => {
    render(<SeasonLoading />);
    expectSkeleton("detail");
  });
});
