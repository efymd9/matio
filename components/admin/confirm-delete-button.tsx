"use client";

import { useEffect, useRef, useState } from "react";
import { useFormStatus } from "react-dom";
import { AlertDialog } from "@base-ui/react/alert-dialog";
import { Spinner, adminButton } from "@/components/admin/ui";
import { useTypedActionPending } from "@/components/admin/typed-action-form";
import { useAdminT } from "@/lib/i18n/admin-client";

// The gate in front of every destructive admin action: a button that opens
// a confirmation dialog and, on confirm, submits the <form> it sits in.
//
// It replaced window.confirm() (#512) for three reasons. The native box
// cannot be styled or translated beyond its text (the browser's own
// "OK / Cancel" sat under a Russian question), it gave no feedback while
// the delete was running — a slow delete looked like a dead button and got
// clicked again — and it named neither the action nor its consequence in a
// way that could be told apart from the previous box.
//
// How it submits: the dialog is PORTALED out of the form, so a
// type="submit" button inside it would submit nothing. The trigger keeps a
// ref to its own <form>, and confirm calls requestSubmit() on it — which
// runs native validation and fires `submit`, so both kinds of host form
// work unchanged: a plain <form action={serverAction}> and TypedActionForm.
export function ConfirmDeleteButton({
  children,
  message,
  title,
  confirmLabel,
  pendingLabel,
  size = "sm",
}: {
  /** The trigger's label. */
  children: React.ReactNode;
  /** What is about to happen and what it takes with it. Newlines are kept. */
  message: string;
  /** Dialog heading; defaults to a neutral "Confirm this action". */
  title?: string;
  /** The destructive button's label; defaults to "Delete". */
  confirmLabel?: string;
  /** Shown on the trigger while the action runs; defaults to "Deleting…". */
  pendingLabel?: string;
  size?: "sm" | "md";
}) {
  const t = useAdminT();
  const formRef = useRef<HTMLFormElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const submittedRef = useRef(false);
  const [open, setOpen] = useState(false);
  // Two kinds of host form, as in FormSubmitButton: useFormStatus sees a
  // <form action>, the context sees a hand-dispatched TypedActionForm.
  const { pending: nativePending } = useFormStatus();
  const dispatchedPending = useTypedActionPending();
  const pending = nativePending || dispatchedPending;

  // Focus after a confirm. The dialog hands focus back to the trigger as it
  // closes, but the trigger is disabled for as long as the action runs (by
  // us, and by TypedActionForm's fieldset), and a browser drops focus from a
  // disabled control to <body>. On success the row is usually gone anyway;
  // on a typed failure the trigger comes back — and so does focus, unless
  // the admin has already put it somewhere else.
  useEffect(() => {
    if (pending || !submittedRef.current) return;
    submittedRef.current = false;
    const active = document.activeElement;
    if (active === null || active === document.body) triggerRef.current?.focus();
  }, [pending]);

  return (
    <AlertDialog.Root open={open} onOpenChange={setOpen}>
      <AlertDialog.Trigger
        ref={(el) => {
          triggerRef.current = el;
          formRef.current = el?.closest("form") ?? null;
        }}
        disabled={pending}
        aria-busy={pending}
        className={adminButton({ variant: "danger", size })}
      >
        {pending ? (
          <>
            <Spinner className="size-3.5" />
            {pendingLabel ?? t.formSubmit.deletingDefault}
          </>
        ) : (
          children
        )}
      </AlertDialog.Trigger>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs" />
        {/* scheme-dark and lang again: the portal renders outside the admin
            shell, so it inherits neither the shell's color-scheme nor its
            lang (<html> says "en"; Russian would be voiced as English). */}
        {/* max-h + overflow: a long message (a cascade spelled out) on a
            phone in landscape still leaves the two buttons reachable. */}
        <AlertDialog.Popup lang={t.language.lang} className="scheme-dark fixed left-1/2 top-1/2 z-50 max-h-[85dvh] w-[min(92vw,460px)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-white/10 bg-espresso-2 p-6 shadow-dialog outline-none">
          <AlertDialog.Title className="text-base font-bold tracking-tight text-cream">
            {title ?? t.confirm.title}
          </AlertDialog.Title>
          <AlertDialog.Description className="mt-2 whitespace-pre-line text-sm leading-relaxed text-cream/75">
            {message}
          </AlertDialog.Description>
          <div className="mt-6 flex flex-wrap justify-end gap-2">
            <AlertDialog.Close className={adminButton({ variant: "secondary" })}>
              {t.confirm.cancel}
            </AlertDialog.Close>
            <button
              type="button"
              className={adminButton({ variant: "danger" })}
              onClick={() => {
                setOpen(false);
                submittedRef.current = true;
                formRef.current?.requestSubmit();
              }}
            >
              {confirmLabel ?? t.confirm.confirmDelete}
            </button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
