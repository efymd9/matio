"use client";

import { startTransition, useActionState, useState } from "react";
import { useAdminT } from "@/lib/i18n/admin-client";
import { FormErrorBanner } from "@/components/admin/form-error-banner";
import { ImageUploadField } from "@/components/admin/image-upload-field";
import { SaveBar, type SaveBarStatus } from "@/components/admin/save-bar";
import { Field, Panel } from "@/components/admin/ui";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { SLUG_PATTERN, slugify } from "@/lib/slug";
import type { AdminFormState } from "@/app/admin/actions";

export type ActorFormValues = {
  name: string;
  slug: string;
  tagline: string;
  bio: string;
  avatarImageUrl: string;
};

export const EMPTY_ACTOR_FORM: ActorFormValues = {
  name: "",
  slug: "",
  tagline: "",
  bio: "",
  avatarImageUrl: "",
};

/** What the shared SaveBar should say about the last answer. */
export function saveBarStatus(state: AdminFormState): SaveBarStatus {
  return state.status === "idle" ? "idle" : state.status;
}

// Unified create/edit form for virtual actors — the same shape as ShowForm
// (shared by /admin/actors/new and /admin/actors/[id] so the surfaces can't
// drift). The avatar URL is controlled state so the upload preview updates;
// the slug is controlled for auto-slugify and for the address warning;
// everything else is uncontrolled and read from FormData on submit.
//
// The save bar is the shared one (#512): it says nothing on a blank create
// form, "Saving…" while the action runs, and "Saved" only after an ok
// answer — the pasted copy said "All changes saved" in all three cases.
export function ActorForm({
  action,
  defaultValues,
  mode,
  cancelHref,
  linkedFromPublishedShow = false,
}: {
  action: (prev: AdminFormState, formData: FormData) => Promise<AdminFormState>;
  defaultValues: ActorFormValues;
  mode: "create" | "edit";
  cancelHref?: string;
  /** The actor is credited on a published show: their page is in the
   *  sitemap and linked from show pages, so an address change costs more. */
  linkedFromPublishedShow?: boolean;
}) {
  const t = useAdminT();
  const [state, formAction, pending] = useActionState<AdminFormState, FormData>(
    action,
    { status: "idle" },
  );
  const [avatar, setAvatar] = useState(defaultValues.avatarImageUrl);
  const [dirty, setDirty] = useState(false);
  // Same auto-slugify contract as ShowForm: create mode tracks the name
  // until the slug is hand-edited; clearing re-enables tracking.
  const [slug, setSlug] = useState(defaultValues.slug);
  const [slugTouched, setSlugTouched] = useState(mode === "edit");

  // The public page lives at /actors/<slug> and nothing redirects an old
  // address (#512, warning only). Compared with the SAVED slug: after a
  // save the page re-renders with the new one and the warning goes.
  const slugChanged = mode === "edit" && slug.trim() !== defaultValues.slug;

  return (
    <form
      // Manual dispatch instead of action={formAction} — see ShowForm:
      // React 19 resets uncontrolled fields when a <form action>
      // completes, even on an error return; dispatching inside our own
      // transition preserves the admin's typed values.
      onSubmit={(e) => {
        e.preventDefault();
        const formData = new FormData(e.currentTarget);
        startTransition(() => formAction(formData));
        // "Saving…" covers the round trip; an edit made meanwhile sets it
        // again and outlives the answer ("unsaved" beats "saved").
        setDirty(false);
      }}
      onInput={() => setDirty(true)}
      className="space-y-5"
    >
      <Panel
        kicker={t.actorForm.identityKicker}
        title={t.actorForm.identityTitle}
        bodyClassName="space-y-5"
      >
        <div className="grid gap-5 sm:grid-cols-[1fr_auto]">
          <Field label={t.actorForm.nameLabel} htmlFor="name" required>
            <Input
              id="name"
              name="name"
              defaultValue={defaultValues.name}
              required
              // required alone accepts a whitespace-only value that the
              // server trims to "" — demand one non-space character here.
              pattern=".*\S.*"
              title={t.formErrors.nameRequired}
              placeholder={t.actorForm.namePlaceholder}
              className="h-10 text-sm"
              onChange={(e) => {
                if (!slugTouched) setSlug(slugify(e.target.value));
              }}
            />
          </Field>
          <Field
            label={t.actorForm.slugLabel}
            htmlFor="slug"
            required
            hint={t.actorForm.slugHint}
          >
            <Input
              id="slug"
              name="slug"
              value={slug}
              onChange={(e) => {
                setSlug(e.target.value);
                setSlugTouched(e.target.value.trim() !== "");
              }}
              required
              // Blocks submit in the browser with a native message — the
              // server's slug_invalid answer is the fallback, not the UX.
              pattern={SLUG_PATTERN}
              title={t.actorForm.slugHint}
              placeholder={t.actorForm.slugPlaceholder}
              aria-describedby={slugChanged ? "slug-change-warning" : undefined}
              className="h-10 font-mono text-sm sm:w-64"
            />
          </Field>
        </div>
        {slugChanged ? (
          <p
            id="slug-change-warning"
            role="note"
            className="rounded-lg border border-admin-amber/30 bg-admin-amber/[0.08] px-3 py-2 text-xs leading-relaxed text-admin-amber"
          >
            {t.actorForm.slugChangeWarning(
              `/actors/${defaultValues.slug}`,
              linkedFromPublishedShow,
            )}
          </p>
        ) : null}
        <Field
          label={t.actorForm.taglineLabel}
          htmlFor="tagline"
          hint={t.actorForm.taglineHint}
        >
          <Input
            id="tagline"
            name="tagline"
            defaultValue={defaultValues.tagline}
            placeholder={t.actorForm.taglinePlaceholder}
            className="h-10 text-sm"
          />
        </Field>
        <Field label={t.actorForm.bioLabel} htmlFor="bio" hint={t.actorForm.bioHint}>
          <Textarea
            id="bio"
            name="bio"
            defaultValue={defaultValues.bio}
            rows={5}
            placeholder={t.actorForm.bioPlaceholder}
            className="text-sm"
          />
        </Field>
      </Panel>

      <Panel
        kicker={t.actorForm.avatarKicker}
        title={t.actorForm.avatarTitle}
        bodyClassName="space-y-5"
      >
        <ImageUploadField
          label={t.actorForm.avatarLabel}
          name="avatarImageUrl"
          value={avatar}
          onChange={(v) => {
            setAvatar(v);
            setDirty(true);
          }}
          ratio="avatar"
          hint={t.actorForm.avatarHint}
        />
      </Panel>

      {/* The error and the bar pinned together, as in the show form: the
          bar says «fix the error above», so the error must BE right above
          it, not in the page flow under the photo panel, off-screen for an
          admin who saved from the top. The wrapper is the sticky box
          (SaveBar's own `sticky` is inert inside a parent of its height);
          the opaque backing keeps the message legible over the fields. */}
      <div className="sticky bottom-[max(1rem,env(safe-area-inset-bottom))] z-20 space-y-2">
        {state.status === "error" ? (
          <div className="rounded-lg bg-espresso-2/95 shadow-dialog backdrop-blur-xl">
            <FormErrorBanner state={state} />
          </div>
        ) : null}
        <SaveBar
          dirty={dirty}
          status={saveBarStatus(state)}
          pending={pending}
          submitLabel={mode === "create" ? t.actorForm.createActor : t.actorForm.saveChanges}
          icon={mode === "create" ? "plus" : "check"}
          cancelHref={cancelHref}
        />
      </div>
    </form>
  );
}
