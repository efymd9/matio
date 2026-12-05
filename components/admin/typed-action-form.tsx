"use client";

import {
  createContext,
  startTransition,
  useActionState,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import { FormErrorBanner } from "@/components/admin/form-error-banner";
import type { AdminFormState } from "@/app/admin/actions";

// A <form> for a server action that RETURNS AdminFormState instead of
// throwing. The fields stay in the server page and arrive as children —
// this wrapper only owns the three things that need the client: the
// action state, the inline error banner, and the submit lock.
//
// Manual dispatch instead of action={formAction}: React 19 resets every
// uncontrolled field to its defaultValue when a <form action> completes,
// INCLUDING when the action returns a validation error, so the admin's
// typed values would vanish along with the explanation. Dispatching
// through useActionState inside our own transition schedules no reset —
// the same pattern (and the same reason) as components/admin/show-form.
// Native constraint validation still runs before submit fires.
//
// The caller's layout classes go on the FIELDSET, not the form: Tailwind
// compiles space-y-* to a direct-child selector, and wrapping the fields
// in anything would otherwise make them grandchildren and collapse every
// gap. min-w-0 undoes the fieldset's own min-inline-size:min-content, which
// would keep the grid rows inside from shrinking.
const PendingContext = createContext(false);

/** Pending state of the enclosing TypedActionForm. False everywhere else,
 *  so a button can read it next to useFormStatus without caring which kind
 *  of form it sits in. */
export function useTypedActionPending(): boolean {
  return useContext(PendingContext);
}

function SavedLine({ label }: { label: string }) {
  return (
    <p
      role="status"
      className="flex items-center gap-2 text-xs font-medium text-admin-green"
    >
      <span aria-hidden className="inline-block size-1.5 rounded-full bg-admin-green" />
      {label}
    </p>
  );
}

export function TypedActionForm({
  action,
  className,
  resetOnSuccess = false,
  savedLabel,
  children,
}: {
  action: (prev: AdminFormState, formData: FormData) => Promise<AdminFormState>;
  className?: string;
  /** Create forms clear themselves after a successful insert; edit forms
   *  must keep what the admin just saved. */
  resetOnSuccess?: boolean;
  /** Opt-in "Saved" line for EDIT forms, shown after an ok result until the
   *  admin edits a field again or submits. Create forms leave it out — they
   *  clear themselves and the new row appears, which is the confirmation;
   *  delete forms unmount. */
  savedLabel?: string;
  children: ReactNode;
}) {
  const [state, formAction, pending] = useActionState<AdminFormState, FormData>(
    action,
    { status: "idle" },
  );
  const formRef = useRef<HTMLFormElement>(null);
  // "Saved" next to a field the admin has typed into since is a lie about
  // THOSE edits — the line goes as soon as the form hears an input.
  const [editedSinceSave, setEditedSinceSave] = useState(false);

  useEffect(() => {
    if (resetOnSuccess && state.status === "ok") formRef.current?.reset();
  }, [resetOnSuccess, state]);

  return (
    <form
      ref={formRef}
      onInput={() => setEditedSinceSave(true)}
      onSubmit={(e) => {
        e.preventDefault();
        // Read the fields BEFORE the fieldset goes disabled — a disabled
        // control contributes nothing to FormData.
        const formData = new FormData(e.currentTarget);
        setEditedSinceSave(false);
        startTransition(() => formAction(formData));
      }}
      aria-busy={pending}
    >
      <PendingContext.Provider value={pending}>
        {/* disabled while in flight: a second submit would otherwise race
            the first and come back as "number taken" for the row it just
            inserted. */}
        <fieldset
          disabled={pending}
          className={className ? `min-w-0 ${className}` : "min-w-0"}
        >
          <FormErrorBanner state={state} />
          {children}
          {/* Unmounted while the next save is in flight, so a second
              save mounts the line afresh and is announced again. */}
          {savedLabel && state.status === "ok" && !pending && !editedSinceSave ? (
            <SavedLine label={savedLabel} />
          ) : null}
        </fieldset>
      </PendingContext.Provider>
    </form>
  );
}
