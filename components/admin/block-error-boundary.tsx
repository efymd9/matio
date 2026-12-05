"use client";

import { useEffect, useRef } from "react";
import { useSearchParams } from "next/navigation";
import { catchError, type ErrorInfo } from "next/error";
import { adminButton, Panel } from "@/components/admin/ui";

// One dashboard block that failed to load (#512). Each block of
// /admin/analytics is its own Suspense island, but Suspense is not an error
// boundary: a throw in any loader (a Neon timeout, the raw generate_series
// query, one of the per-pair release queries) used to bubble up to
// app/admin/error.tsx and replace the WHOLE page — filters included — with a
// red card. Wrapped in this, a failing block becomes a small card with a
// retry and the other blocks stay standing.
//
// `retry()`, not `reset()`: reset re-renders without re-fetching, so it can
// never recover a Server Component error. The thrown message is never shown
// (production masks it anyway, and it may quote a query); the server still
// reports the error through instrumentation's onRequestError.
//
// A filter change resets the card too. catchError clears its error only when
// the PATHNAME changes, and the App Router keeps the page subtree across a
// search-param navigation — and every /admin/analytics filter (preset, range,
// source, country, window, `?ep=`) is a `?query` change. Without this a block
// that failed once would keep its error card through every later filter,
// even after its loader succeeds for the new selection. The navigation has
// already brought a fresh RSC payload, so `reset()` is enough there.

export type BlockErrorProps = {
  /** The block's own title, so the admin sees WHICH block failed. */
  title: string;
  message: string;
  retryLabel: string;
};

export function BlockErrorFallback(
  { title, message, retryLabel }: BlockErrorProps,
  { retry, reset }: Pick<ErrorInfo, "retry" | "reset">,
) {
  // A hook-bearing fallback is legal: catchError calls it inside its own
  // function component. The reset runs in an effect, not during render — it
  // is a setState on the parent boundary. If the new query fails too, the
  // boundary catches again and mounts a fresh fallback, so this cannot loop.
  const query = useSearchParams().toString();
  const failedAt = useRef(query);
  useEffect(() => {
    if (query !== failedAt.current) reset();
  }, [query, reset]);
  return (
    <Panel title={title}>
      <div role="alert" className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-cream/70">{message}</p>
        <button
          type="button"
          onClick={() => retry()}
          className={adminButton({ variant: "secondary", size: "sm" })}
        >
          {retryLabel}
        </button>
      </div>
    </Panel>
  );
}

const BlockErrorBoundary = catchError(BlockErrorFallback);

export default BlockErrorBoundary;
