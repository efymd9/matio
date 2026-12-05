"use client";

import { useActionState } from "react";
import { ConfirmDeleteButton } from "@/components/admin/confirm-delete-button";
import { cn } from "@/lib/utils";

// The delete of one inbox record — a story idea or a job application (#297,
// #376, #512) — on its list row and on its detail page. The action is bound
// by the server page (id + where to end up) and answers a TYPED state: a
// failed DELETE is said inline, next to the button, instead of the masked
// error page (a thrown message is a digest in prod — the 2026-07-16 lesson).
//
// A plain <form action>: there are no fields for React's post-action reset
// to wipe, and useFormStatus inside ConfirmDeleteButton sees the pending
// submit, so the button shows its spinner and cannot be pressed twice.

export type DeleteRecordState = { ok: true } | { ok: false; error: "failed" } | null;

export function RecordDeleteForm({
  action,
  label,
  confirm,
  failed,
  context,
  size = "sm",
  className,
}: {
  action: (prev: DeleteRecordState, formData: FormData) => Promise<DeleteRecordState>;
  /** The button's visible word ("Delete"). */
  label: string;
  /** The dialog's text: names the record and what goes with it. */
  confirm: string;
  /** Said inline when the action answers a failure. */
  failed: string;
  /** Which record, for a screen reader: on a list every row's button would
   *  otherwise be announced as the same bare "Delete". */
  context?: string;
  size?: "sm" | "md";
  className?: string;
}) {
  const [state, formAction] = useActionState(action, null);
  return (
    <form action={formAction} className={cn("flex flex-col items-end gap-1.5", className)}>
      <ConfirmDeleteButton message={confirm} size={size}>
        {label}
        {context ? <span className="sr-only">: {context}</span> : null}
      </ConfirmDeleteButton>
      {state && !state.ok ? (
        <p
          role="alert"
          className="max-w-xs rounded-lg border border-admin-red/30 bg-admin-red/[0.08] px-3 py-2 text-xs text-admin-red"
        >
          {failed}
        </p>
      ) : null}
    </form>
  );
}
