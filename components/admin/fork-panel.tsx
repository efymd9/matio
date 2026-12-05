"use client";

import { startTransition, useActionState, useState } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { FormErrorBanner } from "@/components/admin/form-error-banner";
import { FormSubmitButton } from "@/components/admin/form-submit-button";
import { Field, Panel, adminButton } from "@/components/admin/ui";
import { Icon } from "@/components/site/icon";
import { useAdminT } from "@/lib/i18n/admin-client";
import type { AdminFormState } from "@/app/admin/actions";
import {
  BRANCH_NUMBER_FLOOR,
  FORK_FORM_FIELDS,
  FORK_WINDOW_MAX_SECONDS,
  FORK_WINDOW_MIN_SECONDS,
  MAX_CHOICES,
  branchDescendantIds,
  type EpisodeStatus,
} from "@/lib/branching";

// The "Branching" panel of the admin episode page (#143): the branch-of
// parent select, the fork prompt (es/en), the timer, up to three options
// and a live preview of what the viewer will see. One form → ONE server
// action (upsertEpisodeChoices, bound by the page and handed in as
// `action`) with typed error codes rendered inline by FormErrorBanner.
// Everything is controlled state because the preview re-renders on every
// keystroke.
//
// Nothing here writes before Save (#512). «Убрать» used to delete a SAVED
// option on the spot through a second action that judged the fork by what
// was in the database, not by what was on screen — swapping one option for
// another was refused with "remove the question" — and, the save minting
// new choice ids every time, it went on to remove rows by ids that no
// longer existed: the option vanished from the panel and stayed in the
// database. Removing is local now, like every other edit, and the panel
// says when it holds changes that are not saved.

export type ForkPanelOption = {
  id: string;
  number: number;
  title: string;
  status: EpisodeStatus;
  branchOfEpisodeId: string | null;
};

export type ForkPanelChoice = {
  toEpisodeId: string;
  labelEn: string;
  labelEs: string;
  isDefault: boolean;
};

export type ForkPanelValues = {
  branchOfEpisodeId: string | null;
  forkPromptEn: string;
  forkPromptEs: string;
  forkWindowSeconds: number;
  choices: ForkPanelChoice[];
};

type Row = {
  key: number;
  toEpisodeId: string;
  labelEn: string;
  labelEs: string;
};

type SelectOption = { value: string; label: string; disabled?: boolean };

// Base UI's Select needs a real value for "nothing" — the hidden inputs
// translate it back to the empty string the action reads as null.
const NONE = "__none";

export function ForkPanel({
  episodeId,
  action,
  values,
  options,
}: {
  episodeId: string;
  /** upsertEpisodeChoices, bound to (episode, season, show) by the page. */
  action: (prev: AdminFormState, formData: FormData) => Promise<AdminFormState>;
  values: ForkPanelValues;
  // Every OTHER episode of the show (never self) — candidates for the
  // parent and for the options; the action re-validates.
  options: ForkPanelOption[];
}) {
  const t = useAdminT();
  const f = FORK_FORM_FIELDS;
  const [state, formAction, pending] = useActionState<AdminFormState, FormData>(
    action,
    { status: "idle" },
  );

  // Almost no episode branches: one that is neither a branch nor a fork
  // gets a single line and a button instead of the whole editor.
  const [open, setOpen] = useState(
    values.branchOfEpisodeId !== null ||
      values.forkPromptEn !== "" ||
      values.forkPromptEs !== "" ||
      values.choices.length > 0,
  );
  // Edited since the last save (or since the page loaded). «Сохранено»
  // next to edits it does not cover would be a lie about them.
  const [dirty, setDirty] = useState(false);

  const [branchOf, setBranchOf] = useState(values.branchOfEpisodeId ?? NONE);
  const [promptEn, setPromptEn] = useState(values.forkPromptEn);
  const [promptEs, setPromptEs] = useState(values.forkPromptEs);
  const [windowSeconds, setWindowSeconds] = useState(
    String(values.forkWindowSeconds),
  );
  const [rows, setRows] = useState<Row[]>(() =>
    values.choices.map((c, i) => ({
      key: i,
      toEpisodeId: c.toEpisodeId,
      labelEn: c.labelEn,
      labelEs: c.labelEs,
    })),
  );
  const [nextKey, setNextKey] = useState(values.choices.length);
  const [defaultKey, setDefaultKey] = useState<number>(() => {
    const i = values.choices.findIndex((c) => c.isDefault);
    return i >= 0 ? i : 0;
  });
  const [previewLocale, setPreviewLocale] = useState<"en" | "es">("en");

  const optionById = new Map(options.map((o) => [o.id, o]));
  const targetTitle = (id: string) => {
    const o = optionById.get(id);
    return o ? `E${o.number} · ${o.title}` : "";
  };

  // Mirrors parseForkForm: a row with nothing typed is not an option.
  const isKept = (r: Row) => !!(r.toEpisodeId || r.labelEn || r.labelEs);
  const kept = rows.filter(isKept);

  // The parent list. This episode's own branches — and theirs — are left
  // out: one of them as the parent would make two episodes each other's
  // branch, and both would vanish from the site (the action refuses it too,
  // lib/branching.ts). The saved parent stays whatever it is, so the closed
  // trigger can always name it.
  const descendants = branchDescendantIds(episodeId, options);
  const parentItems: SelectOption[] = [
    { value: NONE, label: t.fork.branchOfNone },
    ...options
      .filter((o) => !descendants.has(o.id) || o.id === branchOf)
      .map((o) => ({ value: o.id, label: `E${o.number} · ${o.title}` })),
  ];

  // Where an option may lead — the server's rules, shown BEFORE Save instead
  // of as an error after it. One option: any ready episode (a silent
  // transition). Two or three: only ready branches of THIS episode, each
  // used once. What is not allowed stays in the list, disabled, with the
  // reason in its label; the row's own value is never disabled, so a saved
  // choice that has since become invalid can still be seen and replaced.
  const targetItems = (row: Row): SelectOption[] => {
    const others = rows.filter((r) => r.key !== row.key);
    const asFork = others.some(isKept);
    const taken = new Set(others.map((r) => r.toEpisodeId).filter(Boolean));
    return [
      { value: NONE, label: t.fork.targetNone },
      ...options.map((o) => {
        const isBranchOfThis = o.branchOfEpisodeId === episodeId;
        const reasons: string[] = [];
        if (o.status !== "ready") reasons.push(t.fork.targetNotReady);
        if (asFork && !isBranchOfThis) reasons.push(t.fork.targetNotBranchOfThis);
        if (taken.has(o.id)) reasons.push(t.fork.targetTaken);
        const notes = isBranchOfThis
          ? [t.fork.targetBranchOfThis, ...reasons]
          : reasons;
        return {
          value: o.id,
          label: [`E${o.number} · ${o.title}`, ...notes].join(" · "),
          disabled: reasons.length > 0 && o.id !== row.toEpisodeId,
        };
      }),
    ];
  };

  const updateRow = (key: number, patch: Partial<Row>) => {
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
    setDirty(true);
  };

  const addRow = () => {
    // The first option of an empty set is the default one — otherwise no
    // radio would be checked.
    if (rows.length === 0) setDefaultKey(nextKey);
    setRows((rs) => [
      ...rs,
      { key: nextKey, toEpisodeId: "", labelEn: "", labelEs: "" },
    ]);
    setNextKey((k) => k + 1);
    setDirty(true);
  };

  const removeRow = (row: Row) => {
    const remaining = rows.filter((r) => r.key !== row.key);
    setRows(remaining);
    // The default goes with its row: hand it to the first one left, as the
    // server would — but visibly, so the preview shows what will be saved.
    if (defaultKey === row.key && remaining.length > 0) {
      setDefaultKey(remaining[0].key);
    }
    setDirty(true);
  };

  const prompt = previewLocale === "en" ? promptEn : promptEs;
  const timer = Number(windowSeconds);

  if (!open) {
    return (
      <Panel
        kicker={t.fork.panelKicker}
        title={t.fork.panelTitle}
        hint={t.fork.panelHint}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-cream/70">{t.fork.collapsedHint}</p>
          <button
            type="button"
            onClick={() => setOpen(true)}
            className={adminButton({ variant: "secondary" })}
          >
            {t.fork.openPanel}
          </button>
        </div>
      </Panel>
    );
  }

  return (
    <Panel
      kicker={t.fork.panelKicker}
      title={t.fork.panelTitle}
      hint={t.fork.panelHint}
    >
      <form
        // Manual dispatch (same reason as ShowForm): React 19 resets a
        // <form action> on completion, validation errors included, and the
        // owner's half-typed fork must survive an error return.
        onSubmit={(e) => {
          e.preventDefault();
          const formData = new FormData(e.currentTarget);
          setDirty(false);
          startTransition(() => formAction(formData));
        }}
        className="space-y-6"
      >
        {/* Branch-of parent — hidden-input select idiom (access-select). */}
        <Field
          label={t.fork.branchOfLabel}
          hint={t.fork.branchOfHint(BRANCH_NUMBER_FLOOR)}
        >
          <input
            type="hidden"
            name={f.branchOf}
            value={branchOf === NONE ? "" : branchOf}
          />
          {/* `items`: without it the closed trigger prints the raw value —
              "__none" or the parent's UUID (#512). */}
          <Select
            items={parentItems}
            value={branchOf}
            onValueChange={(v) => {
              setBranchOf(v as string);
              setDirty(true);
            }}
          >
            <SelectTrigger
              className="w-full max-w-md"
              aria-label={t.fork.branchOfLabel}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {parentItems.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {/* A listed episode turning into a branch leaves the site's
              episode list the moment this is saved — say so first. */}
          {values.branchOfEpisodeId === null && branchOf !== NONE ? (
            <p
              role="note"
              className="rounded-lg border border-admin-amber/30 bg-admin-amber/[0.07] px-3 py-2 text-sm leading-relaxed text-cream/85"
            >
              {t.fork.becomesBranchWarning}
            </p>
          ) : null}
        </Field>

        {/* Fork */}
        <div className="rounded-xl border border-white/[0.08] bg-black/20 p-4">
          <p className="text-sm font-semibold text-cream">{t.fork.forkTitle}</p>
          <p className="mt-1 text-xs leading-relaxed text-cream/60">
            {t.fork.forkHint}
          </p>

          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <Field label={t.fork.promptEn} htmlFor="forkPromptEn">
              <Input
                id="forkPromptEn"
                name={f.promptEn}
                value={promptEn}
                onChange={(e) => {
                  setPromptEn(e.target.value);
                  setDirty(true);
                }}
                placeholder={t.fork.promptPlaceholderEn}
              />
            </Field>
            <Field label={t.fork.promptEs} htmlFor="forkPromptEs">
              <Input
                id="forkPromptEs"
                name={f.promptEs}
                value={promptEs}
                onChange={(e) => {
                  setPromptEs(e.target.value);
                  setDirty(true);
                }}
                placeholder={t.fork.promptPlaceholderEs}
              />
            </Field>
          </div>

          <div className="mt-4 max-w-xs">
            <Field
              label={t.fork.windowLabel}
              htmlFor="forkWindowSeconds"
              hint={t.fork.windowHint(
                FORK_WINDOW_MIN_SECONDS,
                FORK_WINDOW_MAX_SECONDS,
              )}
            >
              <Input
                id="forkWindowSeconds"
                name={f.window}
                type="number"
                min={FORK_WINDOW_MIN_SECONDS}
                max={FORK_WINDOW_MAX_SECONDS}
                step={1}
                value={windowSeconds}
                onChange={(e) => {
                  setWindowSeconds(e.target.value);
                  setDirty(true);
                }}
                className="w-28 text-center"
              />
            </Field>
          </div>

          {/* Options */}
          <div className="mt-5 space-y-3">
            <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-cream/65">
              {t.fork.choicesTitle}
            </p>
            {rows.map((row, i) => {
              const items = targetItems(row);
              return (
                <div
                  key={row.key}
                  data-testid="fork-choice-row"
                  className="space-y-3 rounded-lg border border-white/10 bg-white/[0.03] p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-cream/80">
                      {t.fork.choiceN(i + 1)}
                    </span>
                    <label className="flex min-h-8 cursor-pointer items-center gap-2 text-xs text-cream/70">
                      <input
                        type="radio"
                        name={f.defaultChoice}
                        // The 0-based DOM index — what parseForkForm maps
                        // back onto the kept rows.
                        value={i}
                        checked={defaultKey === row.key}
                        onChange={() => {
                          setDefaultKey(row.key);
                          setDirty(true);
                        }}
                        className="size-4 accent-gold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/70"
                      />
                      {t.fork.defaultChoice}
                    </label>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Input
                      name={f.choiceLabelEn}
                      value={row.labelEn}
                      onChange={(e) =>
                        updateRow(row.key, { labelEn: e.target.value })
                      }
                      placeholder={t.fork.labelEn}
                      aria-label={`${t.fork.choiceN(i + 1)} · ${t.fork.labelEn}`}
                    />
                    <Input
                      name={f.choiceLabelEs}
                      value={row.labelEs}
                      onChange={(e) =>
                        updateRow(row.key, { labelEs: e.target.value })
                      }
                      placeholder={t.fork.labelEs}
                      aria-label={`${t.fork.choiceN(i + 1)} · ${t.fork.labelEs}`}
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="hidden"
                      name={f.choiceTarget}
                      value={row.toEpisodeId}
                    />
                    <Select
                      items={items}
                      value={row.toEpisodeId || NONE}
                      onValueChange={(v) =>
                        updateRow(row.key, {
                          toEpisodeId: v === NONE ? "" : (v as string),
                        })
                      }
                    >
                      <SelectTrigger
                        className="min-w-0 flex-1"
                        aria-label={`${t.fork.choiceN(i + 1)} · ${t.fork.target}`}
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {items.map((item) => (
                          <SelectItem
                            key={item.value}
                            value={item.value}
                            disabled={item.disabled}
                          >
                            {item.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <button
                      type="button"
                      onClick={() => removeRow(row)}
                      aria-label={t.fork.removeChoiceAria(i + 1)}
                      className={adminButton({ variant: "secondary", size: "sm" })}
                    >
                      {t.fork.removeChoice}
                    </button>
                  </div>
                </div>
              );
            })}
            {rows.length < MAX_CHOICES ? (
              <button
                type="button"
                onClick={addRow}
                className={adminButton({ variant: "secondary", size: "sm" })}
              >
                <Icon name="plus" size={14} />
                {t.fork.addChoice}
              </button>
            ) : null}
          </div>
        </div>

        {/* Live preview */}
        <div
          data-testid="fork-preview"
          className="rounded-xl border border-gold/20 bg-black/40 p-4"
        >
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-gold">
              {t.fork.previewTitle}
            </p>
            <div
              role="group"
              aria-label={t.fork.previewLocaleAria}
              className="flex gap-1"
            >
              {(["en", "es"] as const).map((loc) => (
                <button
                  key={loc}
                  type="button"
                  aria-pressed={previewLocale === loc}
                  onClick={() => setPreviewLocale(loc)}
                  className={`h-8 min-w-9 rounded-md px-2 text-xs font-bold uppercase transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/70 ${
                    previewLocale === loc
                      ? "bg-gold/20 text-gold"
                      : "text-cream/65 hover:text-cream"
                  }`}
                >
                  {loc}
                </button>
              ))}
            </div>
          </div>
          <div className="mt-3">
            {kept.length >= 2 ? (
              <div className="space-y-3">
                <div className="flex items-baseline justify-between gap-3">
                  <p className="font-display text-lg uppercase tracking-[0.02em] text-cream">
                    {prompt || t.fork.previewEmptyPrompt}
                  </p>
                  <span className="shrink-0 rounded-full border border-gold/40 px-2 py-0.5 font-mono text-[11px] text-gold">
                    {t.fork.previewTimer(Number.isFinite(timer) ? timer : 0)}
                  </span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {kept.map((row) => {
                    const label =
                      previewLocale === "en" ? row.labelEn : row.labelEs;
                    const isDefault = defaultKey === row.key;
                    return (
                      <span
                        key={row.key}
                        data-default={isDefault ? "true" : undefined}
                        className={
                          isDefault
                            ? "rounded-full bg-gold-cta px-4 py-2 text-sm font-extrabold text-gold-deep"
                            : "rounded-full border border-cream/30 px-4 py-2 text-sm font-bold text-cream"
                        }
                      >
                        {label || t.fork.previewEmptyLabel}
                      </span>
                    );
                  })}
                </div>
              </div>
            ) : kept.length === 1 ? (
              <p className="text-sm text-cream/75">
                {t.fork.previewAuto(targetTitle(kept[0].toEpisodeId))}
              </p>
            ) : (
              <p className="text-sm text-cream/75">
                {branchOf === NONE ? t.fork.previewLinear : t.fork.previewEnding}
              </p>
            )}
          </div>
        </div>

        <FormErrorBanner state={state} />

        <div className="flex flex-wrap items-center justify-end gap-3">
          {dirty && !pending ? (
            <span className="text-xs font-medium text-admin-amber">
              {t.fork.unsaved}
            </span>
          ) : null}
          {state.status === "ok" && !dirty && !pending ? (
            <span role="status" className="text-xs font-medium text-admin-green">
              {t.fork.saved}
            </span>
          ) : null}
          <FormSubmitButton
            icon="check"
            pending={pending}
            pendingLabel={t.fork.savePending}
          >
            {t.fork.save}
          </FormSubmitButton>
        </div>
      </form>
    </Panel>
  );
}
