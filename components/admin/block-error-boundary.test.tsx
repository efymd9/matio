/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { ru } from "@/lib/i18n/admin-dictionaries";
import BlockErrorBoundary, { BlockErrorFallback } from "./block-error-boundary";

afterEach(cleanup);

// One failing dashboard block must become a small card with a retry, never
// the whole page; and the thrown message (which may quote a query) is never
// shown.

const ts = ru.analyticsSpec;

describe("BlockErrorFallback", () => {
  it("names the block, says it could not load, and retries by re-fetching", () => {
    const retry = vi.fn();
    render(
      BlockErrorFallback(
        { title: ts.sectionGeo, message: ts.blockError, retryLabel: ts.blockRetry },
        { retry },
      ),
    );
    expect(screen.getByRole("heading", { name: ts.sectionGeo })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(ts.blockError);
    fireEvent.click(screen.getByRole("button", { name: ts.blockRetry }));
    expect(retry).toHaveBeenCalledTimes(1);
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
});
