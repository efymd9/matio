/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { ru } from "@/lib/i18n/admin-dictionaries";
import BlockErrorBoundary, { BlockErrorFallback } from "./block-error-boundary";

// The analytics filters navigate by `?query` alone; the fallback reads the
// query to reset itself when it changes. `nav.search` is that query.
const nav = vi.hoisted(() => ({ search: "range=30d" }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(nav.search),
}));

afterEach(() => {
  cleanup();
  nav.search = "range=30d";
});

// One failing dashboard block must become a small card with a retry, never
// the whole page; and the thrown message (which may quote a query) is never
// shown.

const ts = ru.analyticsSpec;

describe("BlockErrorFallback", () => {
  it("names the block, says it could not load, and retries by re-fetching", () => {
    const retry = vi.fn();
    const reset = vi.fn();
    function Card() {
      return BlockErrorFallback(
        { title: ts.sectionGeo, message: ts.blockError, retryLabel: ts.blockRetry },
        { retry, reset },
      );
    }
    render(<Card />);
    expect(screen.getByRole("heading", { name: ts.sectionGeo })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(ts.blockError);
    fireEvent.click(screen.getByRole("button", { name: ts.blockRetry }));
    expect(retry).toHaveBeenCalledTimes(1);
    // Mounting (and the retry click) leaves the query alone — no reset.
    expect(reset).not.toHaveBeenCalled();
  });
});

describe("BlockErrorBoundary", () => {
  it("contains a throwing block and does not leak the error text", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    function Broken(): React.ReactNode {
      throw new Error('relation "visitor_days" timed out — SELECT secret_column');
    }
    render(
      <div>
        <BlockErrorBoundary title={ts.sectionPulse} message={ts.blockError} retryLabel={ts.blockRetry}>
          <Broken />
        </BlockErrorBoundary>
        <p>соседний блок</p>
      </div>,
    );
    spy.mockRestore();
    expect(screen.getByText("соседний блок")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(ts.blockError);
    expect(document.body.textContent).not.toContain("secret_column");
  });

  it("clears the error card when the filter query changes and the block now loads", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    function Block({ fail }: { fail: boolean }): React.ReactNode {
      if (fail) throw new Error("pool timeout");
      return <p>данные блока</p>;
    }
    const boundary = (fail: boolean) => (
      <BlockErrorBoundary title={ts.sectionGeo} message={ts.blockError} retryLabel={ts.blockRetry}>
        <Block fail={fail} />
      </BlockErrorBoundary>
    );
    const { rerender } = render(boundary(true));
    expect(screen.getByRole("alert")).toHaveTextContent(ts.blockError);

    // Same query (a re-render that is not a filter change): the card stays,
    // even though the child would now render — only a filter or retry clears.
    rerender(boundary(false));
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.queryByText("данные блока")).not.toBeInTheDocument();

    // The admin picks 7d: only the query changes, the pathname does not.
    nav.search = "range=7d";
    rerender(boundary(false));
    expect(screen.getByText("данные блока")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    // The next filter fails again: the card comes back, and stays (no loop).
    nav.search = "range=7d&country=DE";
    rerender(boundary(true));
    expect(screen.getByRole("alert")).toHaveTextContent(ts.blockError);
    rerender(boundary(true));
    expect(screen.getByRole("alert")).toHaveTextContent(ts.blockError);
    spy.mockRestore();
  });
});
