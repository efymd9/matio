"use client";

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

export type BlockErrorProps = {
  /** The block's own title, so the admin sees WHICH block failed. */
  title: string;
  message: string;
  retryLabel: string;
};

export function BlockErrorFallback(
  { title, message, retryLabel }: BlockErrorProps,
  { retry }: Pick<ErrorInfo, "retry">,
) {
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
