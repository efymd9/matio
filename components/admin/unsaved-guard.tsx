"use client";

import { AlertDialog } from "@base-ui/react/alert-dialog";
import { adminButton } from "@/components/admin/ui";
import { useUnsavedGuard } from "@/components/admin/use-unsaved-guard";
import { useAdminT } from "@/lib/i18n/admin-client";

// The question a form asks when a link would take the admin away from
// unsaved work (#512): the panel's own dialog, in the panel's language,
// with the two answers named — the same shape as the delete confirmation.
// The hook holds the click; this renders the question and acts on the
// answer. Mount it inside the form with `active` = "there is something to
// lose"; it renders nothing until a link is clicked.
//
// "Stay" comes first and is what Escape does: the answer that loses nothing
// is the easy one.
export function UnsavedGuard({
  active,
  navigate,
}: {
  active: boolean;
  /** How a confirmed leave goes where the click was going. Defaults to a
   *  document load; a test passes its own. */
  navigate?: (href: string) => void;
}) {
  const t = useAdminT();
  const { leaving, stay, leave } = useUnsavedGuard(active, navigate);
  return (
    <AlertDialog.Root
      open={leaving !== null}
      onOpenChange={(open) => {
        if (!open) stay();
      }}
    >
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs" />
        {/* scheme-dark and lang again: the portal renders outside the admin
            shell (<html> says "en"). */}
        <AlertDialog.Popup lang={t.language.lang} className="scheme-dark fixed left-1/2 top-1/2 z-50 max-h-[85dvh] w-[min(92vw,460px)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-white/10 bg-espresso-2 p-6 shadow-dialog outline-none">
          <AlertDialog.Title className="text-base font-bold tracking-tight text-cream">
            {t.leaveGuard.title}
          </AlertDialog.Title>
          <AlertDialog.Description className="mt-2 text-sm leading-relaxed text-cream/75">
            {t.leaveGuard.message}
          </AlertDialog.Description>
          <div className="mt-6 flex flex-wrap justify-end gap-2">
            <AlertDialog.Close className={adminButton({ variant: "secondary" })}>
              {t.leaveGuard.stay}
            </AlertDialog.Close>
            <button type="button" className={adminButton({ variant: "danger" })} onClick={leave}>
              {t.leaveGuard.leave}
            </button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
