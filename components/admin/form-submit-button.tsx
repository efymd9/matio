"use client";

import { useFormStatus } from "react-dom";
import { Icon } from "@/components/site/icon";
import { Spinner, adminButton } from "@/components/admin/ui";
import { useAdminT } from "@/lib/i18n/admin-client";
import { useTypedActionPending } from "@/components/admin/typed-action-form";

// Reusable submit button for admin server-action forms. Reads the
// wrapping form's pending state (useFormStatus for a <form action>,
// TypedActionForm's context for a hand-dispatched one) and swaps to a
// spinner + label while the action runs. Lives in its own client
// component so the pages embedding it can stay server components.
export function FormSubmitButton({
  children,
  pendingLabel,
  icon,
  pending: ownPending = false,
  variant = "primary",
  size = "md",
}: {
  children: React.ReactNode;
  pendingLabel?: string;
  icon?: "check" | "plus";
  /** For a form that dispatches by hand OUTSIDE TypedActionForm (it owns a
   *  useActionState itself): neither of the two sources below can see that
   *  submit, so the form passes its own isPending. */
  pending?: boolean;
  variant?: "primary" | "secondary";
  size?: "sm" | "md";
}) {
  // Two kinds of form use this button. A <form action={serverAction}>
  // reports through useFormStatus; TypedActionForm dispatches by hand, and
  // useFormStatus cannot see that (there is no form action), so it reports
  // through its own context. Exactly one of them is ever true.
  const { pending: nativePending } = useFormStatus();
  const dispatchedPending = useTypedActionPending();
  const pending = nativePending || dispatchedPending || ownPending;
  const t = useAdminT();
  return (
    <button
      type="submit"
      disabled={pending}
      aria-busy={pending}
      className={adminButton({ variant, size })}
    >
      {pending ? (
        <>
          <Spinner />
          <span>{pendingLabel ?? t.formSubmit.savingDefault}</span>
        </>
      ) : (
        <>
          {icon ? <Icon name={icon} size={15} /> : null}
          <span>{children}</span>
        </>
      )}
    </button>
  );
}
