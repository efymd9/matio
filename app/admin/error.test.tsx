/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { en, ru } from "@/lib/i18n/admin-dictionaries";

// The admin's error boundary (#512). Two fixes are pinned here:
// - «Повторить» calls `retry` (re-fetches the segment). `reset` only
//   re-rendered the router's cached payload, which for a failed server
//   render IS the error — the button did nothing.
// - In production the admin reads our localized sentence. Next masks a
//   server error's message behind fixed English text, which the Russian
//   panel used to print verbatim; the digest line stays as the link to the
//   server log.
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/lib/i18n/admin-actions", () => ({ setAdminLocale: async () => {} }));

import { AdminLocaleProvider } from "@/lib/i18n/admin-client";
import AdminSegmentError from "./error";

const MASKED =
  "An error occurred in the Server Components render. The specific message is omitted in production builds to avoid leaking sensitive details.";

function serverError(digest = "1234567890") {
  return Object.assign(new Error(MASKED), { digest });
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("app/admin/error — production", () => {
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "production");
  });

  it("shows the localized sentence and the digest, never the masked English text", () => {
    render(<AdminSegmentError error={serverError("abc123")} retry={() => {}} />);
    expect(screen.getByText(ru.errorBoundary.title)).toBeInTheDocument();
    expect(screen.getByText(ru.errorBoundary.unexpectedError)).toBeInTheDocument();
    expect(screen.getByText("ref · abc123")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("Server Components");
  });

  it("a client-side error without a digest also gets our sentence, and no ref line", () => {
    render(
      <AdminSegmentError error={new Error("Cannot read properties of undefined")} retry={() => {}} />,
    );
    expect(screen.getByText(ru.errorBoundary.unexpectedError)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("Cannot read properties");
    expect(document.body.textContent).not.toContain("ref ·");
  });

  it("follows the admin locale", () => {
    render(
      <AdminLocaleProvider locale="en">
        <AdminSegmentError error={serverError()} retry={() => {}} />
      </AdminLocaleProvider>,
    );
    expect(screen.getByText(en.errorBoundary.title)).toBeInTheDocument();
    expect(screen.getByText(en.errorBoundary.unexpectedError)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: en.errorBoundary.tryAgain })).toBeInTheDocument();
  });
});

describe("app/admin/error — development", () => {
  it("keeps the real message, which is what a developer needs", () => {
    vi.stubEnv("NODE_ENV", "development");
    render(<AdminSegmentError error={new Error("relation \"x\" does not exist")} retry={() => {}} />);
    expect(screen.getByText('relation "x" does not exist')).toBeInTheDocument();
  });

  it("an error with an empty message still says something", () => {
    vi.stubEnv("NODE_ENV", "development");
    render(<AdminSegmentError error={new Error("")} retry={() => {}} />);
    expect(screen.getByText(ru.errorBoundary.unexpectedError)).toBeInTheDocument();
  });
});

describe("app/admin/error — the way out", () => {
  it("«Повторить» re-fetches through retry, exactly once per press", () => {
    const retry = vi.fn();
    render(<AdminSegmentError error={serverError()} retry={retry} />);
    fireEvent.click(screen.getByRole("button", { name: ru.errorBoundary.tryAgain }));
    expect(retry).toHaveBeenCalledTimes(1);
    // Called with no arguments — not handed the click event.
    expect(retry).toHaveBeenCalledWith();
  });

  it("offers the admin home as the other way out", () => {
    render(<AdminSegmentError error={serverError()} retry={() => {}} />);
    expect(
      screen.getByRole("link", { name: ru.errorBoundary.backToAdminHome }),
    ).toHaveAttribute("href", "/admin");
  });

  it("logs the error to the console once (the browser's own error report)", () => {
    const error = serverError();
    render(<AdminSegmentError error={error} retry={() => {}} />);
    expect(console.error).toHaveBeenCalledWith(error);
  });
});
