"use client";

// Admin-specific error boundary — the last resort for unexpected throws
// (forged-post integrity guards, transient DB/API errors). NOT for form
// validation: anything an admin can trip by typing returns a typed error
// code rendered inline in the form (AdminFormState in app/admin/actions.ts,
// CreateLinkState in app/admin/links/actions.ts).
//
// Two things this file gets right since #512:
// - The button calls `retry`, not `reset`. In Next 16.4 `reset` only clears
//   the boundary's state and re-renders the router's CACHED payload — which
//   for a failed server render IS the error, so the button did nothing.
//   `retry` re-fetches the segment.
// - In production the message is ours. Next masks a server error's message
//   behind a fixed English paragraph ("An error occurred in the Server
//   Components render…"), which the Russian panel used to print verbatim.
//   Development keeps the real message; the digest line is the link to the
//   server log in both.

import { useEffect } from "react";
import Link from "next/link";
import { EmptyState, adminButton } from "@/components/admin/ui";
import { useAdminT } from "@/lib/i18n/admin-client";

export default function AdminSegmentError({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  const t = useAdminT();

  useEffect(() => {
    console.error(error);
  }, [error]);

  const message =
    process.env.NODE_ENV !== "production" && error.message
      ? error.message
      : t.errorBoundary.unexpectedError;

  return (
    <div className="mx-auto max-w-xl py-10">
      <EmptyState
        title={t.errorBoundary.title}
        hint={message}
        action={
          <>
            {error.digest ? (
              <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-cream/55">
                ref · {error.digest}
              </p>
            ) : null}
            <div className="flex flex-wrap justify-center gap-2">
              <button
                type="button"
                onClick={() => retry()}
                className={adminButton({ variant: "primary" })}
              >
                {t.errorBoundary.tryAgain}
              </button>
              <Link href="/admin" className={adminButton({ variant: "secondary" })}>
                {t.errorBoundary.backToAdminHome}
              </Link>
            </div>
          </>
        }
      />
    </div>
  );
}
