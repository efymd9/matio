"use client";

import { useAdminT } from "@/lib/i18n/admin-client";

// What an admin route shows while its server component is still reading the
// database (#512). Before this there was no loading.tsx anywhere under
// app/admin: a click on a show or a section did nothing visible until the
// whole next page had rendered, and a second click queued a second
// navigation. Textless bars on purpose — the shape says "a page is coming",
// the sr-only line says it to a screen reader.

export function AdminPageSkeleton({
  variant = "list",
}: {
  /** "list" — a title and rows; "detail" — a title and two panels. */
  variant?: "list" | "detail";
}) {
  const t = useAdminT();
  return (
    <div
      role="status"
      aria-busy="true"
      className={variant === "detail" ? "mx-auto max-w-4xl space-y-6" : "space-y-6"}
    >
      <span className="sr-only">{t.adminUi.loading}</span>
      <div aria-hidden className="space-y-3">
        <div className="h-3 w-24 animate-pulse rounded-full bg-white/[0.06]" />
        <div className="h-8 w-64 animate-pulse rounded-lg bg-white/[0.08]" />
        <div className="h-3 w-80 max-w-full animate-pulse rounded-full bg-white/[0.05]" />
      </div>
      {variant === "detail" ? (
        <div aria-hidden className="space-y-5">
          <div className="h-56 animate-pulse rounded-2xl border border-white/[0.06] bg-white/[0.02]" />
          <div className="h-40 animate-pulse rounded-2xl border border-white/[0.06] bg-white/[0.02]" />
        </div>
      ) : (
        <div
          aria-hidden
          className="divide-y divide-white/[0.05] overflow-hidden rounded-2xl border border-white/[0.06] bg-white/[0.02]"
        >
          {[0, 1, 2, 3, 4, 5].map((row) => (
            <div key={row} className="flex items-center gap-4 px-5 py-4">
              <div className="h-10 w-10 shrink-0 animate-pulse rounded-lg bg-white/[0.06]" />
              <div className="h-3 flex-1 animate-pulse rounded-full bg-white/[0.06]" />
              <div className="h-3 w-20 animate-pulse rounded-full bg-white/[0.05]" />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
