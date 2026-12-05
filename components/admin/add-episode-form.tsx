"use client";

import { startTransition, useActionState, useEffect, useRef, useState } from "react";
import { FormErrorBanner } from "@/components/admin/form-error-banner";
import { Field, Spinner, adminButton } from "@/components/admin/ui";
import { Icon } from "@/components/site/icon";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { AdminFormState } from "@/app/admin/actions";
import { ADMIN_NUMBER_MAX } from "@/lib/admin-episodes";
import { useAdminT } from "@/lib/i18n/admin-client";

// The "new episode" form of the season page (#512). Two things the old
// inline form did not do:
//
// 1. The number starts at the next free one. It used to start empty — and
//    empty again after every add — so the admin read the last number off the
//    list above and typed the next by hand.
// 2. It says where the admin goes next, with TWO submit buttons. The main
//    one opens the new episode's page, where the video is uploaded; before,
//    the row just appeared in the list and the admin had to find and open
//    it. The second adds and STAYS — creating a run of episodes first and
//    uploading afterwards remains one form, no round-trip per episode.
//
// Its own <form> rather than TypedActionForm, for the second button: which
// button was pressed travels as the submitter's `after` value, and
// TypedActionForm builds its FormData without a submitter. Dispatched by
// hand for the same reason as there — React 19 resets a <form action> on
// completion, validation errors included.
export function AddEpisodeForm({
  action,
  nextNumber,
  branchFloor,
}: {
  /** createEpisode, bound to (season, show) by the page. */
  action: (prev: AdminFormState, formData: FormData) => Promise<AdminFormState>;
  /** The next free number, computed by the page (lib/admin-episodes.ts). */
  nextNumber: number;
  /** Where branch numbering starts, for the hint. */
  branchFloor: number;
}) {
  const t = useAdminT();
  const [state, formAction, pending] = useActionState<AdminFormState, FormData>(
    action,
    { status: "idle" },
  );
  const formRef = useRef<HTMLFormElement>(null);
  // Which button is running, so the spinner sits on the one that was
  // pressed.
  const [pressed, setPressed] = useState<"open" | "stay">("open");
  // "Added" belongs to the add that just happened, not to what the admin
  // has typed into the cleared form since.
  const [editedSinceAdd, setEditedSinceAdd] = useState(false);

  // Only "add and stay" comes back with ok (the other one navigates away):
  // clear the form for the next episode. The number field is keyed on
  // `nextNumber`, so it lands on the fresh number whichever arrives first —
  // this reset or the revalidated page.
  useEffect(() => {
    if (state.status === "ok") formRef.current?.reset();
  }, [state]);

  return (
    <form
      ref={formRef}
      onInput={() => setEditedSinceAdd(true)}
      onSubmit={(e) => {
        e.preventDefault();
        const submitter = (e.nativeEvent as SubmitEvent).submitter;
        const formData = new FormData(e.currentTarget, submitter);
        setPressed(formData.get("after") === "stay" ? "stay" : "open");
        setEditedSinceAdd(false);
        startTransition(() => formAction(formData));
      }}
      aria-busy={pending}
    >
      {/* disabled while in flight: a second submit would race the first and
          come back as "number taken" for the row it just inserted. */}
      <fieldset disabled={pending} className="min-w-0 space-y-4">
        <p className="text-sm font-semibold text-cream">
          {t.season.addAnEpisode}
        </p>
        <FormErrorBanner state={state} />
        <div className="grid gap-4 sm:grid-cols-[130px_1fr]">
          <Field
            label={t.season.fieldNumber}
            htmlFor="ep-number"
            required
            hint={t.season.numberHint(branchFloor)}
          >
            <Input
              key={nextNumber}
              id="ep-number"
              name="number"
              type="number"
              min={1}
              max={ADMIN_NUMBER_MAX}
              defaultValue={nextNumber}
              required
              className="text-center"
            />
          </Field>
          <Field label={t.season.fieldTitle} htmlFor="ep-title" required>
            <Input
              id="ep-title"
              name="title"
              required
              // required alone accepts a whitespace-only value; the server
              // trims it to "" and answers title_required — say it here.
              pattern=".*\S.*"
              title={t.formErrors.titleRequired}
              placeholder={t.season.episodeTitlePlaceholder}
            />
          </Field>
        </div>
        <Field label={t.season.fieldDescription} htmlFor="ep-description">
          <Textarea
            id="ep-description"
            name="description"
            rows={2}
            placeholder={t.season.descriptionPlaceholder}
          />
        </Field>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {state.status === "ok" && !pending && !editedSinceAdd ? (
            <p
              role="status"
              className="mr-auto text-xs font-medium text-admin-green"
            >
              {t.season.addedStay}
            </p>
          ) : null}
          {/* The main button comes FIRST in the document: Enter in a field
              submits through a form's first submit button, and Enter should
              do the main thing. */}
          <button
            type="submit"
            name="after"
            value="open"
            aria-busy={pending && pressed === "open"}
            className={adminButton({ variant: "primary" })}
          >
            {pending && pressed === "open" ? (
              <>
                <Spinner />
                {t.season.addPending}
              </>
            ) : (
              <>
                <Icon name="plus" size={15} />
                {t.season.addAndUpload}
              </>
            )}
          </button>
          <button
            type="submit"
            name="after"
            value="stay"
            aria-busy={pending && pressed === "stay"}
            className={adminButton({ variant: "secondary" })}
          >
            {pending && pressed === "stay" ? (
              <>
                <Spinner />
                {t.season.addPending}
              </>
            ) : (
              t.season.addAnother
            )}
          </button>
        </div>
      </fieldset>
    </form>
  );
}
