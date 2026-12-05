"use client";

import Link from "next/link";
import { Icon } from "@/components/site/icon";
import { Spinner, adminButton } from "@/components/admin/ui";
import { useAdminT } from "@/lib/i18n/admin-client";
import { cn } from "@/lib/utils";

// The sticky save bar of the long admin forms (show, actor). ONE component —
// it used to be pasted into each form, and both copies said "All changes
// saved" in three situations where nothing was saved: on a blank create
// form, after an edit that only touched a select, and while the save was
// still in flight (#512).

export type SaveBarStatus = "idle" | "ok" | "error";

/** What the bar says. The order is the point:
 *  1. a save in flight is "saving", whatever came before;
 *  2. edits since the last result are "unsaved" — a stale "saved" or a
 *     stale error must not outlive the next keystroke;
 *  3. otherwise the last result speaks; with no result yet there is
 *     nothing to claim, so the bar says nothing. */
export function saveBarLabel(
  { pending, dirty, status }: { pending: boolean; dirty: boolean; status: SaveBarStatus },
): "saving" | "unsaved" | "notSaved" | "saved" | null {
  if (pending) return "saving";
  if (dirty) return "unsaved";
  if (status === "error") return "notSaved";
  if (status === "ok") return "saved";
  return null;
}

const DOT: Record<NonNullable<ReturnType<typeof saveBarLabel>>, string> = {
  saving: "bg-admin-amber",
  unsaved: "bg-gold",
  notSaved: "bg-admin-red",
  saved: "bg-admin-green",
};

export function SaveBar({
  dirty,
  status,
  pending,
  submitLabel,
  icon = "check",
  cancelHref,
}: {
  dirty: boolean;
  status: SaveBarStatus;
  /** From useActionState — useFormStatus cannot see a hand-dispatched form. */
  pending: boolean;
  submitLabel: string;
  icon?: "check" | "plus";
  cancelHref?: string;
}) {
  const t = useAdminT();
  const label = saveBarLabel({ pending, dirty, status });
  return (
    // bottom: at least 1rem, more on a notched iPhone — viewport-fit=cover
    // (app/layout.tsx) puts the page under the home indicator.
    <div className="sticky bottom-[max(1rem,env(safe-area-inset-bottom))] z-20 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/10 bg-espresso-2/95 px-4 py-3 shadow-dialog backdrop-blur-xl sm:px-5">
      {/* aria-live, not role="alert": "saved" is news, not an emergency. The
          region stays mounted while empty so the next label is announced. */}
      <p
        role="status"
        aria-live="polite"
        className="flex min-h-5 items-center gap-2 text-xs text-cream/70"
      >
        {label ? (
          <>
            <span
              aria-hidden
              className={cn("inline-block size-1.5 rounded-full", DOT[label])}
            />
            {t.saveBar[label]}
          </>
        ) : null}
      </p>
      <div className="flex items-center gap-2">
        {cancelHref ? (
          <Link href={cancelHref} className={adminButton({ variant: "secondary" })}>
            {t.saveBar.cancel}
          </Link>
        ) : null}
        <button
          type="submit"
          disabled={pending}
          aria-busy={pending}
          className={adminButton({ variant: "primary" })}
        >
          {pending ? <Spinner /> : <Icon name={icon} size={15} />}
          <span>{pending ? t.saveBar.saving : submitLabel}</span>
        </button>
      </div>
    </div>
  );
}
