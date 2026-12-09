import Link from "next/link";
import { redirect } from "next/navigation";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { subscriptions, type Subscription } from "@/db/schema";
import { MatioLogo } from "@/components/site/matio-logo";
import { Icon } from "@/components/site/icon";
import { CompleteRegistrationPixel } from "@/components/site/complete-registration-pixel";
import {
  SubscriptionStatusCard,
  subscriptionStatusLine,
} from "@/components/site/subscription-status-card";
import { TierChooser } from "@/components/site/tier-chooser";
import { getOrSyncCurrentUser } from "@/lib/admin";
import { applyUserAttribution, readAttributionCookies } from "@/lib/attribution";
import { canChangePlan } from "@/lib/billing-portal-config";
import { getTierOffer } from "@/lib/checkout-session";
import { paymentsEnabled } from "@/lib/free-mode";
import { getDict } from "@/lib/i18n/server";
import type { Dict } from "@/lib/i18n/dictionaries";
import { tiersEn } from "@/lib/i18n/tiers-dictionaries";
import { liveAccessCondition } from "@/lib/subscription-access";
import {
  DEFAULT_TIER,
  resolveCheckoutTier,
  TIER_SPECS,
} from "@/lib/subscription-tiers";
import {
  buildCheckoutHref,
  defaultOfferedTier,
  formatTierPrice,
  type TierOffer,
} from "@/lib/tier-offer";
import { linkTrialSessionsToCurrentUser } from "@/lib/trial";

export default async function SubscribePage({
  searchParams,
}: {
  searchParams: Promise<{
    show?: string;
    resume?: string;
    ep?: string;
    tier?: string;
  }>;
}) {
  // Payments off → nothing to sell. Bounce BEFORE the user-sync /
  // trial-linking / attribution side effects below so free-mode visits
  // write nothing. proxy.ts skips its Clerk sign-up bounce for this route
  // under the same flag, so anonymous visitors land here and go home.
  if (!paymentsEnabled()) redirect("/");

  // Sync the user mirror before anything that touches FKs against users.id.
  // On a fresh signup the Clerk user.created webhook can lag behind the
  // user landing here, leaving trial_sessions.user_id with nothing to point
  // at — linkTrialSessionsToCurrentUser would FK-crash without this step.
  const user = await getOrSyncCurrentUser();
  // Proxy gates /subscribe to require auth, so user should always be set
  // here — defensive bounce in case Clerk session goes missing mid-request.
  if (!user) redirect("/");
  const userId = user.id;

  await linkTrialSessionsToCurrentUser();
  // Stamp the user's UTM cookies onto their users row. /subscribe is
  // the conversion-funnel checkpoint everyone passes through, so this
  // catches paywall-driven signups, header-driven signups followed by
  // a subscribe attempt, and returning users hitting the page via a
  // remarketing link.
  await applyUserAttribution(userId);

  const { t } = await getDict();

  // The tiers on sale (#537). One tier (production until the tier launch):
  // the page is today's membership card with the price from the tier table.
  // More than one: the plan chooser, and a member sees their plan's name.
  const offer = getTierOffer();
  const multi = offer.tiers.length > 1;

  // "Already subscribed" = a row that still grants access (#515 №108): a
  // stale row whose period is over shows the membership card instead, so its
  // owner can buy again (the checkout's own guards still ask Stripe).
  const [existing] = await db
    .select()
    .from(subscriptions)
    .where(and(eq(subscriptions.userId, userId), liveAccessCondition()))
    .orderBy(desc(subscriptions.updatedAt))
    .limit(1);

  if (existing) {
    return <AlreadySubscribed sub={existing} t={t} offer={offer} />;
  }

  const { show, resume, ep, tier } = await searchParams;

  // Carry the watch-flow params into /checkout, where the embedded Stripe
  // form renders in-site (createCheckoutSession → createAuthCheckoutSession).
  // A tier the buyer chose elsewhere rides on (#537) — only an offered tier
  // other than the default, so with one tier on sale the link names no tier
  // and a garbled value is simply dropped.
  const resumeSeconds = resume ? Number(resume) : null;
  const checkout = {
    show: show ?? null,
    ep: ep ?? null,
    resume: Number.isFinite(resumeSeconds) ? resumeSeconds : null,
  };
  const initialTier = resolveCheckoutTier(tier, process.env);
  const singleTier = defaultOfferedTier(offer.tiers);
  const checkoutHref = buildCheckoutHref({
    ...checkout,
    tier: singleTier?.key ?? DEFAULT_TIER,
  });
  const singlePrice = formatTierPrice(
    singleTier?.priceCents ?? TIER_SPECS[DEFAULT_TIER].priceCents,
  );

  // First-touch UTM for signup_completed. The event fires on this UTM-less URL
  // (Clerk redirected here post-signup), so posthog-js can't auto-attach the
  // campaign — we hand it the server-resolved attribution_first cookie.
  const { first: firstTouch } = await readAttributionCookies();
  const signupUtm: Record<string, string> = {};
  if (firstTouch.source) signupUtm.utm_source = firstTouch.source;
  if (firstTouch.medium) signupUtm.utm_medium = firstTouch.medium;
  if (firstTouch.campaign) signupUtm.utm_campaign = firstTouch.campaign;

  return (
    <div
      className={`relative min-h-screen overflow-hidden bg-background pb-16 ${multi ? "pt-16" : "pt-28 sm:pt-32"}`}
    >
      {/* Meta Pixel CompleteRegistration — fires once per user (new signups
          land here right after Clerk sign-up). Renders nothing. */}
      <CompleteRegistrationPixel userId={userId} utm={signupUtm} paymentsEnabled />
      {/* Soft radial accent behind the content */}
      <div
        className="pointer-events-none absolute inset-0 opacity-40"
        aria-hidden
        style={{
          backgroundImage:
            "radial-gradient(circle at 50% 0%, rgba(230,179,102,0.18), transparent 55%)",
        }}
      />

      <div
        className={`relative mx-auto max-w-md px-6 sm:px-8 ${multi ? "tablet:max-w-5xl" : ""}`}
      >
        <div className="space-y-4 text-center">
          <div className="flex justify-center">
            <MatioLogo size={20} />
          </div>
          <p className="text-[11px] font-bold uppercase tracking-[0.4em] text-gold">
            {t.subscribe.membershipKicker}
          </p>
          <h1 className="text-4xl font-extrabold leading-[0.95] tracking-tight text-cream sm:text-5xl">
            {t.subscribe.membershipHeadline}
            <br />
            <span className="text-cream/55">
              {multi
                ? `${tiersEn.chooser.kicker}.`
                : t.subscribe.watchEverything}
            </span>
          </h1>
          {multi ? null : (
            <p className="text-sm text-cream/55">
              {t.subscribe.cancelAnytimeAll}
            </p>
          )}
        </div>

        {multi ? (
          <div className="mt-10">
            <TierChooser
              surface="subscribe"
              layout="auto"
              tiers={offer.tiers}
              greetings={offer.greetings}
              initialTier={initialTier}
              checkout={checkout}
            />
          </div>
        ) : (
          <div className="mt-10 space-y-6">
            <MembershipCard
              title={t.subscribe.monthly}
              price={singlePrice}
              interval={t.subscribe.monthlyInterval}
              sub={t.subscribe.monthlySub}
            />

            {/* Navigates to the in-site /checkout page (embedded Stripe form),
                not a redirect to checkout.stripe.com. */}
            <Link
              href={checkoutHref}
              prefetch={false}
              className="group relative inline-flex h-12 w-full items-center justify-center gap-2 overflow-hidden rounded-full bg-gold-cta text-sm font-bold text-gold-deep shadow-[0_16px_40px_-14px_rgba(230,179,102,0.5)] transition-[transform,filter,box-shadow] duration-150 ease-out hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/70 focus-visible:ring-offset-2 focus-visible:ring-offset-background active:scale-[0.98]"
            >
              <Icon name="play" size={14} color="#241205" />
              <span>{t.subscribe.continueSubscribe}</span>
            </Link>
          </div>
        )}

        {/* Trust row */}
        <div className="mt-6 flex flex-wrap items-center justify-center gap-x-6 gap-y-3 text-[11px] text-cream/45">
          <span className="flex items-center gap-1.5">
            <Icon name="lock" size={12} />
            {t.subscribe.secureCheckout}
          </span>
          <span className="flex items-center gap-1.5">
            <Icon name="check" size={12} color="#7fd87a" />
            {t.subscribe.cancelInOneClick}
          </span>
          {/* With plans on sale the quality is a per-plan fact, on the plans. */}
          {multi ? null : (
            <span className="flex items-center gap-1.5">
              <Icon name="check" size={12} color="#7fd87a" />
              {t.subscribe.fourKWhenAvailable}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

function AlreadySubscribed({
  sub,
  t,
  offer,
}: {
  sub: Subscription;
  t: Dict;
  offer: TierOffer;
}) {
  const offeredCount = offer.tiers.length;
  // The plan's name means something only while plans are on sale side by
  // side; before that, Stripe still calls the product "Matio Membership".
  const planName = offeredCount > 1 ? tiersEn.names[sub.tier] : null;
  return (
    <div className="relative min-h-screen overflow-hidden bg-background pb-16 pt-28 sm:pt-32">
      <div
        className="pointer-events-none absolute inset-0 opacity-40"
        aria-hidden
        style={{
          backgroundImage:
            "radial-gradient(circle at 50% 0%, rgba(230,179,102,0.16), transparent 55%)",
        }}
      />
      <SubscriptionStatusCard
        planName={planName}
        statusLine={subscriptionStatusLine(sub)}
        changePlanHref={
          canChangePlan(offeredCount, sub)
            ? "/api/billing-portal?flow=plan"
            : null
        }
        labels={{
          kicker: t.subscribe.alreadyMemberKicker,
          title: t.subscribe.youreSubscribed,
          manage: t.subscribe.manageSubscription,
          changePlan: tiersEn.status.changePlan,
          back: t.subscribe.backToBrowse,
        }}
      />
    </div>
  );
}

// Single-plan membership card. No radio, no selection state — the form
// submits the only plan we sell. Kept the framed card visual so the
// price is visually anchored above the CTA rather than floating loose.
function MembershipCard({
  title,
  price,
  interval,
  sub,
}: {
  title: string;
  price: string;
  interval: string;
  sub?: string;
}) {
  return (
    <div className="relative overflow-hidden rounded-2xl border-[1.5px] border-gold bg-gradient-to-br from-gold/[0.13] to-white/[0.04] p-5 shadow-[0_12px_40px_-20px_rgba(230,179,102,0.45)] sm:p-6">
      <p className="text-xs font-semibold uppercase tracking-[0.15em] text-cream/55">
        {title}
      </p>
      <div className="mt-4 flex items-baseline gap-1.5">
        <span className="text-3xl font-extrabold tracking-tight text-cream">
          {price}
        </span>
        <span className="text-sm text-cream/55"> / {interval}</span>
      </div>
      {sub && <p className="mt-1 text-xs text-cream/55">{sub}</p>}
    </div>
  );
}
