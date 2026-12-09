import Link from "next/link";
import { tiersEn } from "@/lib/i18n/tiers-dictionaries";

// What /subscribe shows a member whose subscription still grants access
// (#537): the status of the subscription in one line, "Manage subscription"
// and — only when a plan change is possible — "Change plan". No price: the
// portal is where a member sees what they pay. Server-renderable, no hooks;
// the page decides every string and every link and hands them in.

/** The billing date as the status line prints it — UTC, "December 9, 2026". */
export function formatBillingDate(d: Date): string {
  return d.toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
}

/**
 * The one status line. Neutral on purpose ("next billing date", not
 * "renews"): a downgrade scheduled in the portal or a cancellation date set
 * in the Stripe Dashboard is not in the row, so the line must not promise
 * what the next invoice will be.
 */
export function subscriptionStatusLine(
  sub: { status: string; cancelAtPeriodEnd: boolean; currentPeriodEnd: Date },
  dateFmt: (d: Date) => string = formatBillingDate,
): string {
  if (sub.cancelAtPeriodEnd) {
    return tiersEn.status.cancellationScheduled(dateFmt(sub.currentPeriodEnd));
  }
  if (sub.status === "past_due") return tiersEn.status.pastDue;
  return tiersEn.status.activeNextBilling(dateFmt(sub.currentPeriodEnd));
}

export type SubscriptionStatusCardProps = {
  /** The plan's name — only while more than one plan is on sale; else null. */
  planName: string | null;
  statusLine: string;
  /** `/api/billing-portal?flow=plan` when a plan change is possible; else null. */
  changePlanHref: string | null;
  labels: {
    kicker: string;
    title: string;
    manage: string;
    changePlan: string;
    back: string;
  };
};

export function SubscriptionStatusCard({
  planName,
  statusLine,
  changePlanHref,
  labels,
}: SubscriptionStatusCardProps) {
  return (
    <div className="relative mx-auto max-w-2xl px-6 text-center sm:px-8">
      <p className="text-[11px] font-bold uppercase tracking-[0.4em] text-gold">
        {labels.kicker}
      </p>
      <h1 className="mt-3 text-4xl font-extrabold leading-[0.95] tracking-tight text-cream sm:text-5xl">
        {labels.title}
      </h1>
      {planName ? (
        <p className="mt-4 text-base font-semibold text-cream">
          {tiersEn.status.yourPlan(planName)}
        </p>
      ) : null}
      <p
        className={`mx-auto max-w-md text-sm text-cream/65 ${planName ? "mt-1.5" : "mt-4"}`}
      >
        {statusLine}
      </p>
      <div className="mt-7 flex flex-wrap justify-center gap-2.5">
        {/* Plain <a>s, not <Link>: both targets are a route handler that
            creates a Stripe portal session on every GET, and next/link
            would prefetch it the moment the button is on screen (#259). */}
        <a
          href="/api/billing-portal"
          className="inline-flex h-11 items-center rounded-md bg-white px-7 text-sm font-bold text-black transition-colors hover:bg-white/90"
        >
          {labels.manage}
        </a>
        {changePlanHref ? (
          <a
            href={changePlanHref}
            className="inline-flex h-11 items-center rounded-md border border-cream/28 px-7 text-sm font-semibold text-cream transition-colors hover:bg-cream/10"
          >
            {labels.changePlan}
          </a>
        ) : null}
      </div>
      <Link
        href="/"
        className="mt-6 inline-block text-sm text-cream/65 underline-offset-4 transition-colors hover:text-cream hover:underline"
      >
        {labels.back}
      </Link>
    </div>
  );
}
