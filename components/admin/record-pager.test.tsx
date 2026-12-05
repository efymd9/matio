/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/link", async () => await import("@/tools/test/next-link-probe"));

import { RecordPager } from "./record-pager";

// Previous / next between inbox records (#512): two links in a named nav,
// newer = rel=prev (the list is newest first); a missing side is not a
// control at all.

afterEach(cleanup);

const LABELS = { label: "Neighbouring ideas", newerLabel: "Newer", olderLabel: "Older" };

describe("RecordPager", () => {
  it("links both neighbours inside a named nav", () => {
    render(<RecordPager {...LABELS} newerHref="/admin/ideas/n" olderHref="/admin/ideas/o" />);

    const nav = screen.getByRole("navigation", { name: "Neighbouring ideas" });
    const newer = screen.getByRole("link", { name: "Newer" });
    const older = screen.getByRole("link", { name: "Older" });
    expect(nav.contains(newer) && nav.contains(older)).toBe(true);
    expect(newer.getAttribute("href")).toBe("/admin/ideas/n");
    expect(newer.getAttribute("rel")).toBe("prev");
    expect(older.getAttribute("href")).toBe("/admin/ideas/o");
    expect(older.getAttribute("rel")).toBe("next");
  });

  it("at the newest record there is nothing newer to go to", () => {
    render(<RecordPager {...LABELS} newerHref={null} olderHref="/admin/ideas/o" />);

    expect(screen.queryByRole("link", { name: "Newer" })).toBeNull();
    expect(screen.getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual([
      "/admin/ideas/o",
    ]);
  });

  it("with a single record neither side is a link", () => {
    render(<RecordPager {...LABELS} newerHref={null} olderHref={null} />);

    expect(screen.queryAllByRole("link")).toEqual([]);
  });
});
