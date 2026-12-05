/** @vitest-environment jsdom */
import type { ComponentType } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { en } from "@/lib/i18n/dictionaries";

import ShowError from "./(public)/shows/[slug]/error";
import GlobalSegmentError from "./error";
import GlobalError from "./global-error";
import SubscribeError from "./subscribe/error";
import WatchSegmentError from "./watch/[showSlug]/error";

// Next 16 hands every error boundary both `retry` and `reset`. Only `retry`
// re-fetches (router.refresh() + reset in one transition); `reset` re-renders
// the cached RSC payload, so a server-render failure — a Neon blip on /watch,
// /shows/[slug], /subscribe, any root-segment page, the root layout — comes
// straight back and "Try again" looks dead (#513). Each public boundary and
// global-error must wire its button to `retry`. (app/admin/error.tsx belongs
// to the admin panel's own work and is not covered here.)

type BoundaryProps = {
  error: Error & { digest?: string };
  retry: () => void;
};

const boundaries: Array<[string, ComponentType<BoundaryProps>, string]> = [
  ["app/error.tsx", GlobalSegmentError, en.appError.tryAgain],
  ["app/global-error.tsx", GlobalError, en.globalError.tryAgain],
  ["app/(public)/shows/[slug]/error.tsx", ShowError, "Try again"],
  ["app/subscribe/error.tsx", SubscribeError, "Try again"],
  ["app/watch/[showSlug]/error.tsx", WatchSegmentError, en.watchError.tryAgain],
];

beforeEach(() => {
  // Each boundary reports the error it caught; global-error also draws its own
  // <html>/<body> inside the test container. Neither is under test here.
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("error boundaries — Try again re-fetches", () => {
  it.each(boundaries)(
    "%s calls retry(), never reset()",
    (_file, Boundary, label) => {
      const retry = vi.fn();
      const reset = vi.fn();
      // What Next passes, `reset` included: the boundary must leave it alone.
      const nextProps = {
        error: Object.assign(new Error("dummy server-render failure"), {
          digest: "dummy-digest",
        }),
        retry,
        reset,
      };

      render(<Boundary {...nextProps} />);
      fireEvent.click(screen.getByRole("button", { name: label }));

      expect(retry).toHaveBeenCalledTimes(1);
      // Called with nothing — not handed the click event.
      expect(retry).toHaveBeenCalledWith();
      expect(reset).not.toHaveBeenCalled();
    },
  );
});
