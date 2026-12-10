import Link from "next/link";
import { cva, type VariantProps } from "class-variance-authority";
import { Icon } from "@/components/site/icon";
import { Label } from "@/components/ui/label";
import { resolutionLabelKey, type ReplacementState } from "@/lib/admin-episodes";
import { cn } from "@/lib/utils";

// Shared admin presentation primitives — the ONE place the panel's buttons,
// panels, fields, badges and page headers are drawn, so every admin surface
// reads as one tool instead of a stack of differently styled forms.
//
// This module is UNIVERSAL on purpose (#512): no dictionary read, no
// `server-only`, no hooks — a server page and a "use client" form import the
// same Panel and the same Field. Anything that needs copy takes it as a prop;
// the two readers that fetch their own labels on the server live in
// ./ui-server.tsx. Before the split the client forms each carried a private
// copy of Panel / Field / Spinner and the copies had drifted apart.

// ─── Buttons ────────────────────────────────────────────────────────────
// One scale for <button> and <Link> alike: `className={adminButton({...})}`.
// primary = the gold pill (one per view: the thing the page is for),
// secondary = outlined neutral, ghost = text-only, danger = destructive.
export const adminButton = cva(
  "inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap transition-[filter,background-color,border-color,color,transform] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/70 focus-visible:ring-offset-2 focus-visible:ring-offset-background active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60 aria-disabled:pointer-events-none aria-disabled:opacity-60",
  {
    variants: {
      variant: {
        primary:
          "rounded-full bg-gold-cta font-bold text-gold-deep shadow-cta hover:brightness-110",
        secondary:
          "rounded-lg border border-white/15 font-semibold text-cream/85 hover:border-white/25 hover:bg-white/[0.06] hover:text-cream",
        ghost:
          "rounded-lg font-semibold text-cream/70 hover:bg-white/[0.06] hover:text-cream",
        danger:
          "rounded-lg border border-admin-red/35 bg-admin-red/10 font-semibold text-admin-red hover:bg-admin-red/20",
      },
      size: {
        sm: "h-8 px-3 text-xs",
        md: "h-10 px-4 text-sm",
      },
    },
    compoundVariants: [{ variant: "primary", size: "md", class: "px-5" }],
    defaultVariants: { variant: "secondary", size: "md" },
  },
);

export type AdminButtonVariants = VariantProps<typeof adminButton>;

// ─── Page header ────────────────────────────────────────────────────────
export type Crumb = { label: string; href?: string };

/** Breadcrumb trail + title row. `crumbs` are the ANCESTORS, outermost
 *  first (Shows → the show → the season); the page's own title is the h1,
 *  not a crumb. A crumb without `href` is plain text. */
export function AdminPageHeader({
  crumbs,
  crumbsLabel,
  kicker,
  title,
  pills,
  actions,
  subtitle,
}: {
  crumbs?: Crumb[];
  /** Accessible name of the breadcrumb landmark (from the dictionary). */
  crumbsLabel?: string;
  kicker?: string;
  title: string;
  pills?: React.ReactNode;
  actions?: React.ReactNode;
  subtitle?: React.ReactNode;
}) {
  return (
    <header>
      {crumbs && crumbs.length > 0 ? (
        <nav aria-label={crumbsLabel} className="mb-3">
          <ol className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm text-cream/60">
            {crumbs.map((crumb, i) => (
              <li key={`${i}-${crumb.label}`} className="flex items-center gap-1.5">
                {crumb.href ? (
                  // -m/p pair: a 32px tap target on a phone without
                  // moving the trail's text by a pixel.
                  <Link
                    href={crumb.href}
                    className="-mx-1 -my-1.5 rounded-md px-1 py-1.5 transition-colors hover:text-cream focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/70"
                  >
                    {crumb.label}
                  </Link>
                ) : (
                  <span>{crumb.label}</span>
                )}
                <span aria-hidden className="text-cream/30">
                  /
                </span>
              </li>
            ))}
          </ol>
        </nav>
      ) : null}
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="min-w-0">
          {kicker ? (
            <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-gold">
              {kicker}
            </p>
          ) : null}
          <div className="mt-1 flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-extrabold tracking-tight text-cream sm:text-3xl">
              {title}
            </h1>
            {pills}
          </div>
          {subtitle ? (
            <div className="mt-1.5 max-w-2xl text-sm text-cream/65">
              {subtitle}
            </div>
          ) : null}
        </div>
        {actions ? (
          <div className="flex flex-wrap items-center gap-2">{actions}</div>
        ) : null}
      </div>
    </header>
  );
}

// ─── Panel ──────────────────────────────────────────────────────────────
export function Panel({
  id,
  kicker,
  title,
  hint,
  right,
  bodyClassName,
  children,
}: {
  /** Anchor target for in-page section links. */
  id?: string;
  kicker?: string;
  title: string;
  hint?: string;
  right?: React.ReactNode;
  /** Layout of the body, e.g. "space-y-5" for a stack of fields. */
  bodyClassName?: string;
  children: React.ReactNode;
}) {
  return (
    <section
      id={id}
      className="scroll-mt-28 rounded-2xl border border-white/[0.08] bg-white/[0.02] p-5 sm:p-6"
    >
      <div className="mb-5 flex items-start justify-between gap-3">
        <div className="min-w-0">
          {kicker ? (
            <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-gold">
              {kicker}
            </p>
          ) : null}
          <h2
            className={cn(
              "text-base font-bold tracking-tight text-cream",
              kicker && "mt-1",
            )}
          >
            {title}
          </h2>
          {hint ? <p className="mt-1 text-xs text-cream/60">{hint}</p> : null}
        </div>
        {right}
      </div>
      {bodyClassName ? <div className={bodyClassName}>{children}</div> : children}
    </section>
  );
}

/** The red-edged block for destructive actions. `label` is the kicker
 *  ("Danger zone"); server pages get it from ./ui-server's DangerPanel. */
export function DangerPanelView({
  label,
  description,
  children,
}: {
  label: string;
  description: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-2xl border border-admin-red/25 bg-admin-red/[0.05] p-5 sm:p-6">
      <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-admin-red">
        {label}
      </p>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <div className="max-w-xl text-sm text-cream/70">{description}</div>
        {children}
      </div>
    </section>
  );
}

// ─── Field ──────────────────────────────────────────────────────────────
export function Field({
  label,
  htmlFor,
  required,
  hint,
  error,
  children,
}: {
  label: string;
  htmlFor?: string;
  required?: boolean;
  hint?: React.ReactNode;
  /** Inline error for THIS field; replaces the hint while present. */
  error?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={htmlFor} className="text-cream/85">
        {label}
        {required ? (
          <span aria-hidden className="text-admin-red">
            *
          </span>
        ) : null}
      </Label>
      {children}
      {error ? (
        <p role="alert" className="text-xs text-admin-red">
          {error}
        </p>
      ) : hint ? (
        <p className="text-xs text-cream/55">{hint}</p>
      ) : null}
    </div>
  );
}

// ─── Badges ─────────────────────────────────────────────────────────────
export type BadgeTone = "green" | "red" | "amber" | "gold" | "neutral";

const BADGE_TONES: Record<BadgeTone, string> = {
  green: "bg-admin-green/15 text-admin-green",
  red: "bg-admin-red/15 text-admin-red",
  amber: "bg-admin-amber/15 text-admin-amber",
  gold: "bg-gold/15 text-gold",
  neutral: "bg-white/10 text-cream/70",
};

export function Badge({
  tone,
  children,
  className,
}: {
  tone: BadgeTone;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-[0.06em]",
        BADGE_TONES[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

/** Where an episode's video stands. Derived by `episodeVideoState`. */
export type EpisodeVideoState = "none" | "processing" | "ready" | "errored";

export type EpisodeStatusLabels = Record<EpisodeVideoState, string>;

/** Episode video status. Each state pairs colour with a shape — a dot, a
 *  spinning ring, a check, a cross — so it stays legible without colour
 *  (colour-blind safe). */
export function EpisodeStatusBadgeView({
  state,
  labels,
}: {
  state: EpisodeVideoState;
  labels: EpisodeStatusLabels;
}) {
  if (state === "ready") {
    return (
      <Badge tone="green">
        <Icon name="check" size={11} />
        {labels.ready}
      </Badge>
    );
  }
  if (state === "errored") {
    return (
      <Badge tone="red">
        <Icon name="close" size={11} />
        {labels.errored}
      </Badge>
    );
  }
  if (state === "processing") {
    return (
      <Badge tone="amber">
        <Spinner className="size-3" />
        {labels.processing}
      </Badge>
    );
  }
  return (
    <Badge tone="neutral">
      <span className="inline-block size-1.5 rounded-full bg-cream/45" />
      {labels.none}
    </Badge>
  );
}

/** A replacement of a live video in flight (#542) — `replacementState` in
 *  lib/admin-episodes.ts. "none" draws nothing. */
export type EpisodeReplacementLabels = Record<
  Exclude<ReplacementState, "none">,
  string
>;

/** The pending new version of a playable episode: started (neutral dot),
 *  processing (amber spinner), failed (red cross). The live video is
 *  unaffected in every one of them. */
export function EpisodeReplacementBadgeView({
  state,
  labels,
}: {
  state: ReplacementState;
  labels: EpisodeReplacementLabels;
}) {
  if (state === "processing") {
    return (
      <Badge tone="amber">
        <Spinner className="size-3" />
        {labels.processing}
      </Badge>
    );
  }
  if (state === "failed") {
    return (
      <Badge tone="red">
        <Icon name="close" size={11} />
        {labels.failed}
      </Badge>
    );
  }
  if (state === "uploading") {
    return (
      <Badge tone="neutral">
        <span className="inline-block size-1.5 rounded-full bg-cream/45" />
        {labels.uploading}
      </Badge>
    );
  }
  return null;
}

/** The quality the site serves an episode at: 4K in gold, the rest
 *  neutral, "not recorded" for an asset readied before the column existed
 *  (`resolutionLabelKey`). The tier names read the same in every language;
 *  only "not recorded" is copy. */
export function QualityBadgeView({
  tier,
  labels,
}: {
  tier: string | null;
  labels: { unknown: string };
}) {
  const key = resolutionLabelKey(tier);
  if (key === "4k") return <Badge tone="gold">4K</Badge>;
  return (
    <Badge tone="neutral">{key === "unknown" ? labels.unknown : key}</Badge>
  );
}

// ─── Small pieces ───────────────────────────────────────────────────────
export function Spinner({ className }: { className?: string }) {
  return (
    <svg
      className={cn("size-4 animate-spin", className)}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden
    >
      <circle
        cx="12"
        cy="12"
        r="10"
        stroke="currentColor"
        strokeOpacity="0.3"
        strokeWidth="3"
      />
      <path
        d="M22 12a10 10 0 0 0-10-10"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** The dashed "nothing here yet" block: says what is missing and, when
 *  there is one, offers the action that fills it. */
export function EmptyState({
  title,
  hint,
  action,
}: {
  title: string;
  hint?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-white/12 px-6 py-10 text-center">
      <p className="text-sm font-semibold text-cream/85">{title}</p>
      {hint ? <p className="max-w-md text-sm text-cream/60">{hint}</p> : null}
      {action}
    </div>
  );
}

/** The one rule for what an episode's video badge says. A row with no Mux
 *  asset has never had a video attached ("none") whatever its `status`
 *  column says — the column DEFAULTS to `processing`, so on its own it
 *  cannot tell "nothing uploaded" from "transcoding". */
export function episodeVideoState(
  status: "processing" | "ready" | "errored",
  hasAsset: boolean,
): EpisodeVideoState {
  return hasAsset ? status : "none";
}
