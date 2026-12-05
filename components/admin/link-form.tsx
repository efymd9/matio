"use client";

import { startTransition, useActionState, useState } from "react";
import { Input } from "@/components/ui/input";
import { Field, Panel } from "@/components/admin/ui";
import { useAdminT } from "@/lib/i18n/admin-client";
import type { AdminDict } from "@/lib/i18n/admin-dictionaries";
import type { ShowStatus } from "@/lib/link-target-health";
import {
  buildTrackedUrl,
  canonicalizeTargetPath,
  canonicalizeUtmTriple,
  isValidTargetPath,
} from "@/lib/tracked-links";
import type { CreateLinkState } from "@/app/admin/links/actions";
import { FormSubmitButton } from "./form-submit-button";
import { CopyButton } from "./copy-button";

// Canonical-value presets (what lands in utm_source after aliasing). Raw
// platform names — not localized; the alias note under the field explains
// the fb/ig collapse.
const SOURCE_PRESETS = [
  "instagram",
  "tiktok",
  "youtube",
  "facebook",
  "x",
  "telegram",
  "vk",
  "reddit",
] as const;

const ERROR_KEY: Record<
  Extract<CreateLinkState, { status: "error" }>["code"],
  keyof AdminDict["links"] & string
> = {
  name_required: "errNameRequired",
  target_invalid: "errTargetInvalid",
  utm_required: "errUtmRequired",
  duplicate: "errDuplicate",
  show_not_found: "errShowNotFound",
  unknown: "errUnknown",
};

export type LinkTargetShow = { slug: string; title: string; status: ShowStatus };

// The tracked-link generator (#512 reworked its submit).
//
// Manual dispatch, not <form action={formAction}>: React 19 calls
// form.reset() after every <form action> result, error or success. That
// wiped the typed name on an error, and — worse — snapped the two
// CONTROLLED selects back to their first option in the DOM while React
// state and the preview kept the admin's pick, so a resubmit could store a
// link to "/" + instagram under a preview that showed the chosen show. The
// pattern (and the reason) are the ShowForm / TypedActionForm ones.
//
// After a success only the NAME is cleared — by a render-phase adjustment
// keyed on the result object, never form.reset() (that is the bug above)
// and never a setState in an effect. Target, source, medium and campaign
// stay: the next link is usually the same campaign on another platform.
export function LinkForm({
  action,
  shows,
  origin,
}: {
  action: (prev: CreateLinkState, formData: FormData) => Promise<CreateLinkState>;
  /** Every show that is not deleted; drafts are offered but flagged. */
  shows: LinkTargetShow[];
  origin: string;
}) {
  const t = useAdminT();
  const tl = t.links;
  const [state, formAction, pending] = useActionState<CreateLinkState, FormData>(
    action,
    { status: "idle" },
  );

  const [name, setName] = useState("");
  // Mirrors of the fields for the live URL preview. The server action reads
  // the posted form fields itself.
  const [target, setTarget] = useState<string>("home");
  const [customPath, setCustomPath] = useState("");
  const [source, setSource] = useState<string>(SOURCE_PRESETS[0]);
  const [customSource, setCustomSource] = useState("");
  const [medium, setMedium] = useState("social");
  const [campaign, setCampaign] = useState("");

  const [seenState, setSeenState] = useState(state);
  if (state !== seenState) {
    setSeenState(state);
    if (state.status === "ok") setName("");
  }

  const triple = canonicalizeUtmTriple({
    source: source === "custom" ? customSource : source,
    medium,
    campaign,
  });
  const path =
    target === "home"
      ? "/"
      : target === "custom"
        ? canonicalizeTargetPath(customPath)
        : target.startsWith("watch:")
          ? `/watch/${target.slice(6)}`
          : `/shows/${target.slice(5)}`;
  const pathValid = target === "custom" ? isValidTargetPath(path) : true;
  const previewUrl =
    pathValid && path && triple.source && triple.medium && triple.campaign
      ? buildTrackedUrl(origin, path, {
          source: triple.source,
          medium: triple.medium,
          campaign: triple.campaign,
        })
      : null;

  const targetSlug = target.includes(":") ? target.slice(target.indexOf(":") + 1) : null;
  const targetShow = targetSlug ? shows.find((s) => s.slug === targetSlug) : undefined;
  const published = shows.filter((s) => s.status === "published");
  const unpublished = shows.filter((s) => s.status !== "published");
  // A show's player and its page sit next to each other.
  const showOptions = (list: LinkTargetShow[]) =>
    list.flatMap((s) => [
      <option key={`watch:${s.slug}`} value={`watch:${s.slug}`}>
        {tl.targetWatch(s.title)}
      </option>,
      <option key={`show:${s.slug}`} value={`show:${s.slug}`}>
        {tl.targetShow(s.title)}
      </option>,
    ]);

  return (
    <Panel kicker={tl.formKicker} title={tl.formTitle}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          // Read the fields BEFORE the fieldset goes disabled — a disabled
          // control contributes nothing to FormData.
          const formData = new FormData(e.currentTarget);
          startTransition(() => formAction(formData));
        }}
        aria-busy={pending}
      >
        {/* Locked while in flight: a second submit would race the first and
            come back as "duplicate" for the link it just created. */}
        <fieldset disabled={pending} className="min-w-0 space-y-5">
          <div className="grid gap-5 sm:grid-cols-2">
            <Field label={tl.nameLabel} htmlFor="link-name" required hint={tl.nameHint}>
              <Input
                id="link-name"
                name="name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                // required alone accepts a whitespace-only name that the
                // server trims to "" — demand one non-space character here.
                pattern=".*\S.*"
                title={tl.errNameRequired}
                maxLength={120}
                placeholder={tl.namePlaceholder}
                className={input}
              />
            </Field>

            <Field label={tl.targetLabel} htmlFor="link-target" required>
              <select
                id="link-target"
                name="target"
                value={target}
                onChange={(e) => setTarget(e.target.value)}
                className={select}
              >
                <option value="home">{tl.targetHome}</option>
                {published.length > 0 ? (
                  <optgroup label={tl.targetGroupPublished}>{showOptions(published)}</optgroup>
                ) : null}
                {unpublished.length > 0 ? (
                  <optgroup label={tl.targetGroupUnpublished}>
                    {showOptions(unpublished)}
                  </optgroup>
                ) : null}
                <option value="custom">{tl.targetCustom}</option>
              </select>
              {targetShow && targetShow.status !== "published" ? (
                <p className="rounded-lg border border-admin-amber/30 bg-admin-amber/[0.08] px-3 py-2 text-xs text-admin-amber">
                  {tl.targetUnpublishedWarning}
                </p>
              ) : null}
            </Field>
          </div>

          {target === "custom" ? (
            <Field
              label={tl.customPathLabel}
              htmlFor="link-custom-path"
              required
              hint={tl.customPathHint}
            >
              <Input
                id="link-custom-path"
                name="customPath"
                value={customPath}
                onChange={(e) => setCustomPath(e.target.value)}
                placeholder={tl.customPathPlaceholder}
                className={input}
              />
            </Field>
          ) : null}

          <div className="grid gap-5 sm:grid-cols-3">
            <Field label={tl.sourceLabel} htmlFor="link-source" required>
              <select
                id="link-source"
                name="source"
                value={source}
                onChange={(e) => setSource(e.target.value)}
                className={select}
              >
                {SOURCE_PRESETS.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
                <option value="custom">{tl.sourceCustom}</option>
              </select>
              {source === "custom" ? (
                <Input
                  name="customSource"
                  aria-label={tl.sourceLabel}
                  value={customSource}
                  onChange={(e) => setCustomSource(e.target.value)}
                  placeholder={tl.sourceCustomPlaceholder}
                  className={`mt-1.5 ${input}`}
                />
              ) : null}
            </Field>

            <Field
              label={tl.mediumLabel}
              htmlFor="link-medium"
              required
              hint={tl.mediumHint}
            >
              <Input
                id="link-medium"
                name="medium"
                value={medium}
                onChange={(e) => setMedium(e.target.value)}
                className={input}
              />
            </Field>

            <Field
              label={tl.campaignLabel}
              htmlFor="link-campaign"
              required
              hint={tl.campaignHint}
            >
              <Input
                id="link-campaign"
                name="campaign"
                value={campaign}
                onChange={(e) => setCampaign(e.target.value)}
                placeholder={tl.campaignPlaceholder}
                className={input}
              />
            </Field>
          </div>

          {/* Live preview of the canonical URL — exactly what gets stored. */}
          <div className="rounded-xl border border-white/[0.08] bg-white/[0.03] px-4 py-3">
            <p className="text-xs font-semibold uppercase tracking-[0.08em] text-cream/60">
              {tl.previewLabel}
            </p>
            <div className="mt-1 flex flex-wrap items-center gap-3">
              <code className="break-all font-mono text-xs text-gold">
                {previewUrl ?? "—"}
              </code>
              {previewUrl ? (
                <CopyButton value={previewUrl} name={tl.previewCopyName} />
              ) : null}
            </div>
            <p className="mt-2 text-xs leading-relaxed text-cream/60">{tl.aliasNote}</p>
          </div>

          {state.status === "error" ? (
            <p
              role="alert"
              className="rounded-lg border border-admin-red/30 bg-admin-red/[0.08] px-3 py-2 text-sm text-admin-red"
            >
              {tl[ERROR_KEY[state.code]] as string}
            </p>
          ) : null}
          {state.status === "ok" && !pending ? (
            <p
              role="status"
              className="rounded-lg border border-admin-green/30 bg-admin-green/[0.08] px-3 py-2 text-sm text-admin-green"
            >
              {tl.createdOk}
            </p>
          ) : null}

          <FormSubmitButton pending={pending} pendingLabel={tl.submitPending} icon="plus">
            {tl.submit}
          </FormSubmitButton>
        </fieldset>
      </form>
    </Panel>
  );
}

const input = "h-10 bg-white/[0.04] text-sm text-cream";

const select =
  "h-10 w-full rounded-lg border border-white/10 bg-white/[0.04] px-2.5 text-sm font-medium text-cream outline-none transition-colors hover:border-white/20 focus-visible:border-gold/70 focus-visible:ring-2 focus-visible:ring-gold/40 [&_optgroup]:bg-espresso-2 [&_optgroup]:text-cream/70 [&_option]:bg-espresso-2 [&_option]:text-cream";
