"use client";

import {
  startTransition,
  useActionState,
  useEffect,
  useRef,
  useState,
} from "react";
import { useAdminT } from "@/lib/i18n/admin-client";
import { Icon } from "@/components/site/icon";
import { FormErrorBanner } from "@/components/admin/form-error-banner";
import { ImageUploadField } from "@/components/admin/image-upload-field";
import { OrientationSelect } from "@/components/admin/orientation-select";
import { SaveBar } from "@/components/admin/save-bar";
import { StatusSelect } from "@/components/admin/status-select";
import { Field, Panel } from "@/components/admin/ui";
import { UnsavedGuard } from "@/components/admin/unsaved-guard";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { SLUG_PATTERN, slugify } from "@/lib/slug";
import type { AdminFormState } from "@/app/admin/actions";

export type ShowFormValues = {
  title: string;
  slug: string;
  description: string;
  posterImageUrl: string;
  heroImageUrl: string;
  genre: string;
  status: "draft" | "published";
  orientation: "horizontal" | "vertical";
  justReleased: boolean;
  popularNow: boolean;
};

export const EMPTY_SHOW_FORM: ShowFormValues = {
  title: "",
  slug: "",
  description: "",
  posterImageUrl: "",
  heroImageUrl: "",
  genre: "",
  status: "draft",
  orientation: "horizontal",
  justReleased: false,
  popularNow: false,
};

/** Anchor ids of the form's panels — the show page's section nav links to
 *  them, so they are exported instead of typed twice. */
export const SHOW_FORM_SECTIONS = {
  details: "details",
  artwork: "artwork",
  visibility: "visibility",
} as const;

/** Is the admin about to move a LIVE show to another address? Keyed on the
 *  SAVED status and slug (`saved`), never on what the form currently shows:
 *  "unpublish and rename" in one save breaks the same links. */
export function renamesPublishedShow(
  mode: "create" | "edit",
  saved: Pick<ShowFormValues, "status" | "slug">,
  slug: string,
): boolean {
  return (
    mode === "edit" &&
    saved.status === "published" &&
    slug.trim() !== saved.slug
  );
}

// Unified create/edit form. Shared by /admin/shows/new and the details
// card on /admin/shows/[id] so the two surfaces can't drift. The server
// action (createShow or updateShow.bind(id)) is passed in as `action` —
// this component is purely presentational + the live-preview state.
//
// Poster/hero URLs are controlled state so the artwork previews update
// as you type; the slug is controlled for auto-slugify. Everything else
// is uncontrolled (defaultValue) — cheaper, and the values are read from
// the FormData on submit anyway.
export function ShowForm({
  action,
  defaultValues,
  mode,
  cancelHref,
}: {
  action: (prev: AdminFormState, formData: FormData) => Promise<AdminFormState>;
  defaultValues: ShowFormValues;
  mode: "create" | "edit";
  cancelHref?: string;
}) {
  const t = useAdminT();
  const [state, formAction, pending] = useActionState<AdminFormState, FormData>(
    action,
    { status: "idle" },
  );
  const [poster, setPoster] = useState(defaultValues.posterImageUrl);
  const [hero, setHero] = useState(defaultValues.heroImageUrl);
  const [dirty, setDirty] = useState(false);
  // In create mode the slug tracks the title until the admin edits the
  // slug by hand; clearing the slug re-enables tracking. Edit mode never
  // auto-syncs — a slug change means new public URLs and must stay
  // deliberate.
  const [slug, setSlug] = useState(defaultValues.slug);
  const [slugTouched, setSlugTouched] = useState(mode === "edit");
  // The two selects keep their own value; the form only needs to know
  // whether a pick CHANGED it — Base UI reports a re-pick of the current
  // option too, and that must not read as an edit.
  const [status, setStatus] = useState(defaultValues.status);
  const [orientation, setOrientation] = useState(defaultValues.orientation);
  // Artwork uploads in flight (poster and cover can run at once) and
  // whether a save was just refused because of them.
  const [uploads, setUploads] = useState(0);
  const [uploadBlocked, setUploadBlocked] = useState(false);
  const slugRef = useRef<HTMLInputElement>(null);

  // What the server said about the LAST save, while it still describes the
  // form: a new save in flight or a fresh keystroke retires it (the save
  // bar follows the same rule).
  const errorCode =
    state.status === "error" && !pending && !dirty ? state.code : null;
  const slugTaken = errorCode === "slug_taken";

  // A taken address is the one server error that belongs to a field the
  // admin can fix on the spot: bring it into view and put the cursor in it.
  // (`state` is a fresh object per submission, so a repeated refusal
  // re-focuses too.) No field is focused for a publish-guard error — it
  // runs on EVERY save of a published show, and pointing at "Status" would
  // nudge the admin to unpublish a live show to save a title.
  useEffect(() => {
    if (state.status !== "error" || state.code !== "slug_taken") return;
    const el = slugRef.current;
    if (!el) return;
    el.scrollIntoView?.({ block: "center" });
    el.focus({ preventScroll: true });
  }, [state]);

  // Unsaved work: edits, an error return (dirty was cleared at submit, yet
  // nothing was saved), or an upload still running.
  const unsavedWork = dirty || uploads > 0 || state.status === "error";

  const onUploadingChange = (uploading: boolean) => {
    setUploads((n) => Math.max(0, n + (uploading ? 1 : -1)));
    if (uploading) setUploadBlocked(false);
  };

  return (
    <form
      // Manual dispatch instead of action={formAction}: React 19 resets
      // every uncontrolled field to its defaultValue when a <form action>
      // completes — INCLUDING when the action returns a validation error
      // (requestFormReset is unconditional on that path). The admin's
      // typed values must survive an error return, so we submit through
      // the useActionState dispatch inside our own transition, where no
      // reset is scheduled. Native constraint validation (required,
      // pattern) still runs before the submit event fires.
      onSubmit={(e) => {
        e.preventDefault();
        // An upload still running: saving now would store the OLD artwork
        // (or, on a new show, none) and leave the file being uploaded
        // attached to nothing. Say so and wait.
        if (uploads > 0) {
          setUploadBlocked(true);
          return;
        }
        const formData = new FormData(e.currentTarget);
        startTransition(() => formAction(formData));
        // Cleared at submit, not on the "ok" answer: an edit typed while
        // the save is in flight is not part of it and must stay "unsaved".
        setDirty(false);
      }}
      onInput={() => setDirty(true)}
      className="space-y-5"
    >
      <UnsavedGuard active={unsavedWork} />
      <Panel
        id={SHOW_FORM_SECTIONS.details}
        kicker={t.showForm.identityKicker}
        title={t.showForm.identityTitle}
        bodyClassName="space-y-5"
      >
        <div className="grid gap-5 sm:grid-cols-[1fr_auto]">
          <Field label={t.showForm.titleLabel} htmlFor="title" required>
            <Input
              id="title"
              name="title"
              defaultValue={defaultValues.title}
              required
              // required alone accepts a whitespace-only value that the
              // server trims to "" — demand one non-space character here.
              pattern=".*\S.*"
              title={t.formErrors.titleRequired}
              placeholder={t.showForm.titlePlaceholder}
              onChange={(e) => {
                if (!slugTouched) setSlug(slugify(e.target.value));
              }}
            />
          </Field>
          <Field
            label={t.showForm.slugLabel}
            htmlFor="slug"
            required
            hint={t.showForm.slugHint}
            error={slugTaken ? t.formErrors.showSlugTaken : undefined}
          >
            <Input
              ref={slugRef}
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
              title={t.showForm.slugHint}
              placeholder={t.showForm.slugPlaceholder}
              aria-invalid={slugTaken || undefined}
              className="font-mono sm:w-72"
            />
          </Field>
        </div>
        {renamesPublishedShow(mode, defaultValues, slug) ? (
          <p
            role="alert"
            className="rounded-lg border border-admin-amber/35 bg-admin-amber/[0.08] px-3 py-2 text-sm text-admin-amber"
          >
            {t.showForm.slugChangeWarning(defaultValues.slug)}
          </p>
        ) : null}
        <Field label={t.showForm.descriptionLabel} htmlFor="description">
          <Textarea
            id="description"
            name="description"
            defaultValue={defaultValues.description}
            rows={4}
            placeholder={t.showForm.descriptionPlaceholder}
          />
        </Field>
        <Field
          label={t.showForm.genreLabel}
          htmlFor="genre"
          hint={t.showForm.genreHint}
        >
          <Input
            id="genre"
            name="genre"
            defaultValue={defaultValues.genre}
            placeholder={t.showForm.genrePlaceholder}
          />
        </Field>
      </Panel>

      <Panel
        id={SHOW_FORM_SECTIONS.artwork}
        kicker={t.showForm.artworkKicker}
        title={t.showForm.artworkTitle}
        hint={t.showForm.artworkHint}
      >
        <div className="grid gap-6 sm:grid-cols-[minmax(0,200px)_minmax(0,1fr)]">
          <ImageUploadField
            label={t.showForm.posterLabel}
            name="posterImageUrl"
            value={poster}
            onChange={(v) => {
              setPoster(v);
              setDirty(true);
            }}
            onUploadingChange={onUploadingChange}
            ratio="poster"
            hint={t.showForm.posterHint}
          />
          <ImageUploadField
            label={t.showForm.heroLabel}
            name="heroImageUrl"
            value={hero}
            onChange={(v) => {
              setHero(v);
              setDirty(true);
            }}
            onUploadingChange={onUploadingChange}
            ratio="hero"
            hint={t.showForm.heroHint}
          />
        </div>
      </Panel>

      <Panel
        id={SHOW_FORM_SECTIONS.visibility}
        kicker={t.showForm.visibilityKicker}
        title={t.showForm.visibilityTitle}
        bodyClassName="space-y-5"
      >
        <div className="grid gap-5 sm:grid-cols-2">
          <Field
            label={t.showForm.statusLabel}
            htmlFor="status"
            hint={t.showForm.statusHint}
          >
            <StatusSelect
              id="status"
              name="status"
              defaultValue={defaultValues.status}
              // A select fires no `input` event, so the form's onInput
              // never hears it: without this, switching draft → published
              // left the bar saying nothing was changed.
              onValueChange={(next) => {
                if (next === status) return;
                setStatus(next);
                setDirty(true);
              }}
            />
          </Field>

          <Field
            label={t.showForm.orientationLabel}
            htmlFor="orientation"
            hint={t.showForm.orientationHint}
          >
            <OrientationSelect
              id="orientation"
              name="orientation"
              defaultValue={defaultValues.orientation}
              onValueChange={(next) => {
                if (next === orientation) return;
                setOrientation(next);
                setDirty(true);
              }}
            />
          </Field>
        </div>

        <fieldset className="min-w-0 rounded-xl border border-white/[0.08] bg-black/20 p-4">
          <legend className="px-1 text-[11px] font-bold uppercase tracking-[0.14em] text-cream/70">
            {t.showForm.homepageRowsLabel}
          </legend>
          <p className="text-xs text-cream/60">{t.showForm.homepageRowsHint}</p>
          <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
            <CheckCard
              name="justReleased"
              label={t.showForm.justReleasedLabel}
              defaultChecked={defaultValues.justReleased}
            />
            <CheckCard
              name="popularNow"
              label={t.showForm.popularNowLabel}
              defaultChecked={defaultValues.popularNow}
            />
          </div>
        </fieldset>
      </Panel>

      {/* The save bar and whatever stands in the way of a save, pinned
          together at the bottom of the viewport: the error used to render
          in the page flow under the last panel, off-screen for an admin who
          pressed Save from the top of the form. The wrapper is the sticky
          box (SaveBar's own `sticky` is inert inside a parent of exactly
          its height); its opaque backing keeps the message legible over
          the fields scrolling beneath. */}
      <div className="sticky bottom-[max(1rem,env(safe-area-inset-bottom))] z-20 space-y-2">
        {uploadBlocked && uploads > 0 ? (
          <div className="rounded-lg bg-espresso-2/95 shadow-dialog backdrop-blur-xl">
            <p
              role="alert"
              className="rounded-lg border border-admin-amber/35 bg-admin-amber/[0.08] px-3 py-2 text-sm text-admin-amber"
            >
              {t.showForm.uploadInProgress}
            </p>
          </div>
        ) : null}
        {/* A taken address is said at the field itself (focused and
            scrolled into view above); everything else is said here. */}
        {errorCode && !slugTaken && state.status === "error" ? (
          <div className="rounded-lg bg-espresso-2/95 shadow-dialog backdrop-blur-xl">
            <FormErrorBanner state={state} />
          </div>
        ) : null}
        <SaveBar
          dirty={dirty}
          status={state.status}
          pending={pending}
          submitLabel={
            mode === "create" ? t.showForm.createShow : t.showForm.saveChanges
          }
          icon={mode === "create" ? "plus" : "check"}
          cancelHref={cancelHref}
        />
      </div>
    </form>
  );
}

// Checkbox styled card. Uses the `peer-checked:` sibling combinator
// (Safari 3+) rather than `:has()` — CLAUDE.md flags `:has()` as a
// silent no-op on iOS Safari < 15.4. Both peer-checked targets (the
// tinting card and the absolutely-positioned check) are DIRECT siblings
// of the sr-only input — peer-* only reaches siblings, not descendants,
// so nesting them inside the card would silently never fire.
function CheckCard({
  name,
  label,
  defaultChecked,
}: {
  name: string;
  label: string;
  defaultChecked: boolean;
}) {
  return (
    <label className="relative block cursor-pointer">
      <input
        type="checkbox"
        name={name}
        defaultChecked={defaultChecked}
        className="peer sr-only"
      />
      <div className="flex items-center gap-2.5 rounded-lg border border-white/10 bg-white/[0.03] px-3.5 py-3 pr-9 transition-colors hover:border-white/20 hover:bg-white/[0.06] peer-checked:border-gold/60 peer-checked:bg-gold/[0.08] peer-focus-visible:ring-2 peer-focus-visible:ring-gold/70">
        <span className="text-sm font-medium text-cream/85">{label}</span>
      </div>
      <span
        aria-hidden
        className="pointer-events-none absolute right-3 top-1/2 flex size-5 -translate-y-1/2 scale-50 items-center justify-center rounded-full bg-gold text-gold-deep opacity-0 transition-all duration-150 peer-checked:scale-100 peer-checked:opacity-100"
      >
        <Icon name="check" size={12} />
      </span>
    </label>
  );
}
