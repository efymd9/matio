"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { Show, SignInButton, SignUpButton } from "@clerk/nextjs";
import dynamic from "next/dynamic";
import {
  readTierLayout,
  TIER_PRIMARY_CTA,
  TierChooser,
} from "@/components/site/tier-chooser";
import { OpenInBrowserHint } from "@/components/watch/open-in-browser-hint";
import { TONE_GRADIENT, WALL_SCRIM } from "@/lib/design";
import { useT } from "@/lib/i18n/client";
import { tiersEn } from "@/lib/i18n/tiers-dictionaries";
import { capturePostHog, onPostHogReady } from "@/lib/posthog-events";
import {
  buildCheckoutHref,
  defaultOfferedTier,
  formatTierPrice,
  type TierOffer,
} from "@/lib/tier-offer";

// Stripe.js is ~200KB and only ever needed by a signed-in viewer who is
// actually looking at the wall with a key configured — keep it out of the
// player's bundle the same way the Paywall itself is kept out.
const WalletExpressCheckout = dynamic(
  () =>
    import("./wallet-express-checkout").then((m) => m.WalletExpressCheckout),
  { ssr: false },
);

// Trial-end prompt. The conversion path is:
//   trial ends → "Sign up to keep watching" → Clerk sign-up modal
//   → /subscribe (plan picker + Stripe Checkout) → /watch
//
// We deliberately don't ask the user to pick a plan here. Pushing two
// decisions ("which plan?" + "make an account") at the same in-player
// moment was decision overload; plan selection belongs to /subscribe,
// which is exactly where Clerk drops the user after signup.
//
// Signed-in non-subscribers skip the signup step and go straight to
// /checkout (#462 — the paywall's most common viewer since an anonymous one
// is asked for an account first). The watch page already did what /subscribe
// would have (Clerk mirror, trial linking, attribution stamp).
export function Paywall({
  showSlug,
  resumeSeconds,
  episodeLabel,
  showTitle,
  variant = "trial",
  nothingFree = false,
  episodeId,
  payFirst = false,
  walletPublishableKey = null,
  tierOffer,
}: {
  showSlug: string;
  resumeSeconds?: number;
  episodeLabel?: string;
  showTitle?: string;
  // "trial" — legacy 60s preview ended (default; existing call sites
  // unchanged). "tier" — episode-gated show, member tier exhausted or a
  // subscriber-only episode was requested.
  variant?: "trial" | "tier";
  // "tier" only: nothing on the show before this episode was open to an
  // account (#462 — e.g. every episode `subscriber`). "Free episodes
  // complete" would then be untrue, so the badge goes and the kicker asks
  // for the membership instead of "Continue watching".
  nothingFree?: boolean;
  // Episode to return to after checkout — carried through /subscribe into
  // the Stripe success_url so the new subscriber resumes where the wall
  // interrupted them. Without it, ?resume= seeks episode 1 of the show to
  // another episode's playhead.
  episodeId?: string;
  // PAY_FIRST_CHECKOUT flag, read server-side on the watch page. When set,
  // the signed-out primary CTA posts straight to guest Stripe Checkout
  // (account created after payment) instead of opening Clerk sign-up.
  // Signed-in non-subscribers keep the /subscribe path either way.
  payFirst?: boolean;
  // Stripe publishable key (runtime-read server-side). When present, a
  // signed-in viewer gets the in-place Apple Pay / Google Pay button (#210)
  // ABOVE the existing CTA, so the wall itself can take the payment. The
  // server still decides whether a session may be created at all — the flag,
  // the webview check and the duplicate guards all live there — so a key here
  // is permission to try, not permission to pay.
  walletPublishableKey?: string | null;
  // The membership tiers on sale (#537), built server-side on the watch
  // page — for a signed-in non-subscriber only. More than one on a "tier"
  // wall = the plan chooser replaces the sheet; exactly one = the sheet as
  // before, with that plan's price on its button (#470). Absent = the sheet
  // exactly as it was, no price.
  tierOffer?: TierOffer;
}) {
  const t = useT();
  const rootRef = useRef<HTMLDivElement>(null);
  const offered = tierOffer?.tiers ?? [];
  const multi = variant === "tier" && offered.length > 1;
  const single = defaultOfferedTier(offered);
  const priceLabel = single ? formatTierPrice(single.priceCents) : null;
  // A string, not the array: the effect below must not re-fire (and
  // re-report the impression) because a parent re-render built a new array.
  const offeredKeys = offered.map((o) => o.key).join(",");

  useEffect(() => {
    // No Meta event here since 2026-07-19: Lead was remapped to "finished
    // the first episode of a show" (fired by the player's ended handler,
    // still once per browser via the shared matio:fb:lead flag). Paywall
    // impressions live in PostHog only.
    //
    // `layout` is what is on screen: the chooser switches rows ↔ cards by a
    // container query, so it is read from the DOM when PostHog is ready —
    // by then the wall has been laid out.
    return onPostHogReady(() => {
      capturePostHog("paywall_shown", {
        show_slug: showSlug,
        wall: variant === "tier" ? "subscription" : "trial_end",
        offered_tiers: offeredKeys ? offeredKeys.split(",") : [],
        layout: multi ? readTierLayout(rootRef.current) : "single",
      });
    });
  }, [showSlug, variant, offeredKeys, multi]);

  const params = new URLSearchParams({ show: showSlug });
  if (episodeId) params.set("ep", episodeId);
  if (resumeSeconds && resumeSeconds > 0) {
    params.set("resume", String(resumeSeconds));
  }
  const subscribeHref = `/subscribe?${params.toString()}`;
  // The in-site /checkout page (embedded Stripe form) creates the session on
  // mount — createCheckoutSession dispatches to the signed-in or the guest
  // builder. Signed-in viewers and pay-first guests go there directly; same
  // watch-flow params so they resume here.
  const checkoutHref = `/checkout?${params.toString()}`;
  // The signed-in button's target names the one plan on sale (#537) — the
  // default tier adds no param, so Premium's link is the link above.
  const memberCheckoutHref = buildCheckoutHref({
    show: showSlug,
    ep: episodeId,
    resume: resumeSeconds,
    tier: single?.key,
  });
  const tierNothingFree = variant === "tier" && nothingFree;

  const primaryCta = TIER_PRIMARY_CTA;

  return (
    // The chooser has no video behind it to frame, so with it the wall is
    // the whole player box — no 16:9 letterbox on a tall window.
    <div
      ref={rootRef}
      className={`relative flex h-full max-h-full w-full items-center justify-center overflow-hidden bg-espresso${multi ? "" : " sm:aspect-video sm:h-auto"}`}
    >
      {/* Dim atmospheric backdrop (stand-in for the paused frame) */}
      <div
        className="absolute inset-0"
        aria-hidden
        style={{ backgroundImage: TONE_GRADIENT.a }}
      />
      <div className="duotone-strong pointer-events-none absolute inset-0" aria-hidden />
      <div
        className="pointer-events-none absolute inset-0"
        aria-hidden
        style={{
          backgroundImage: WALL_SCRIM,
        }}
      />
      <div className="glow-floor pointer-events-none absolute inset-0" aria-hidden />

      {multi ? (
        // More than one plan on sale (#537): the chooser IS the wall — no
        // badge, no kicker variants, no wallet (registry: the wallet sells
        // one price and has no plan choice of its own).
        <TierChooser
          surface="paywall"
          layout="auto"
          tiers={offered}
          greetings={tierOffer?.greetings ?? false}
          checkout={{ show: showSlug, ep: episodeId, resume: resumeSeconds }}
          showTitle={showTitle}
          episodeLabel={episodeLabel}
          showSlug={showSlug}
        />
      ) : (
        <>
          {/* "Preview ended" / "Free episodes complete" badge — absent when
              nothing was free (#462). */}
          {tierNothingFree ? null : (
            <div className="absolute left-1/2 top-[24%] -translate-x-1/2 rounded-full bg-burgundy px-3.5 py-1.5 text-[10px] font-extrabold uppercase tracking-[0.2em] text-cream">
              {variant === "tier"
                ? t.paywall.allFreeWatched
                : t.paywall.previewComplete}
            </div>
          )}

          {/* Bottom sheet. Padding honors iOS home-indicator + notch safe-area
              so the CTA never sits beneath the system gesture bar. Floors keep
              the original 1.25rem/2rem cushion on devices with no inset. */}
          <div className="absolute inset-x-0 bottom-0 z-10 max-h-full overflow-y-auto overscroll-contain border-t border-rust/30 bg-espresso-2/95 pt-3 backdrop-blur-2xl pl-[max(env(safe-area-inset-left),1.25rem)] pr-[max(env(safe-area-inset-right),1.25rem)] pb-[max(env(safe-area-inset-bottom),1.25rem)] sm:pt-4 sm:pl-[max(env(safe-area-inset-left),2rem)] sm:pr-[max(env(safe-area-inset-right),2rem)] sm:pb-[max(env(safe-area-inset-bottom),1.75rem)]">
            <div className="mx-auto max-w-2xl text-center">
              <div
                className="mx-auto mb-3 h-1 w-9 rounded-full bg-cream/20"
                aria-hidden
              />

              <span className="inline-flex rounded-full bg-burgundy px-3.5 py-1.5 text-[10px] font-extrabold uppercase tracking-[0.2em] text-cream">
                {tierNothingFree
                  ? t.paywall.becomeMemberKicker
                  : t.paywall.continueWatching}
              </span>
              <h2 className="mt-3 font-display text-xl uppercase leading-tight tracking-[0.01em] text-cream sm:text-2xl">
                {showTitle ?? t.paywall.yourStory}
                {episodeLabel ? (
                  <span className="ml-2 text-cream/55">· {episodeLabel}</span>
                ) : null}
              </h2>
              <p className="mt-2 text-sm font-medium text-cream/72">
                {payFirst
                  ? t.paywall.payFirstBody
                  : variant === "tier"
                    ? t.paywall.subscribeBody
                    : t.paywall.signUpToContinue}
              </p>
              <p className="mt-2 text-xs font-medium text-cream/45">
                {t.paywall.benefits}
              </p>

              {/* In-app browser (FB/IG webview) escape — PROMINENT, above the CTA:
                  auth + Apple/Google Pay are unreliable in webviews, so nudge the
                  user into their real browser before they pay. Renders nothing
                  outside a webview. Pay-first signed-out only (that's the guest
                  checkout path the webview breaks). */}
              {payFirst ? (
                <Show when="signed-out">
                  <OpenInBrowserHint />
                </Show>
              ) : null}

              <div className="mt-5 flex justify-center">
                <Show when="signed-out">
                  {payFirst ? (
                    // Pay-first: straight to the in-site /checkout page (embedded
                    // Stripe form), no Clerk step. The params carry show+episode+
                    // position so the buyer returns to this exact spot after paying.
                    <Link
                      href={checkoutHref}
                      prefetch={false}
                      onClick={() =>
                        capturePostHog("signup_cta_clicked", {
                          auth: "signed_out",
                          flow: "pay_first",
                        })
                      }
                      className={primaryCta}
                    >
                      {t.paywall.payFirstCta}
                    </Link>
                  ) : (
                    <SignUpButton
                      mode="modal"
                      forceRedirectUrl={subscribeHref}
                      signInForceRedirectUrl={subscribeHref}
                    >
                      <button
                        type="button"
                        onClick={() =>
                          capturePostHog("signup_cta_clicked", {
                            auth: "signed_out",
                          })
                        }
                        className={primaryCta}
                      >
                        {t.paywall.signUpCta}
                      </button>
                    </SignUpButton>
                  )}
                </Show>
                <Show when="signed-in">
                  {/* Straight to /checkout (#462), no /subscribe card in between:
                      the watch page this wall lives on has already synced the
                      account, linked its trial rows and stamped attribution.
                      prefetch off (#264): a prefetch is a render nobody asked
                      for. Still a Link: the click keeps client navigation. */}
                  <Link
                    href={memberCheckoutHref}
                    prefetch={false}
                    onClick={() =>
                      capturePostHog("signup_cta_clicked", {
                        auth: "signed_in",
                        subscription_tier: single?.key ?? "premium",
                        layout: "single",
                      })
                    }
                    className={primaryCta}
                  >
                    {priceLabel
                      ? tiersEn.single.subscribeCta(priceLabel)
                      : t.paywall.continueSubscribe}
                  </Link>
                </Show>
              </div>

              {/* In-place wallet payment (#210). Signed-in only in v1 — the guest
                  path additionally mints a Clerk account from the wallet's email
                  and is a separate PR. Rendered BELOW the card CTA, which stays
                  visible: Apple's Acceptable Use Guidelines require Apple Pay to
                  sit alongside other payment methods with equal prominence, not
                  to replace them. Renders nothing at all when no key is
                  configured, when the server declines, or when the device has no
                  wallet — the CTA above is always the complete offer on its own. */}
              {walletPublishableKey ? (
                <Show when="signed-in">
                  <WalletExpressCheckout
                    showSlug={showSlug}
                    episodeId={episodeId}
                    resumeSeconds={resumeSeconds}
                    publishableKey={walletPublishableKey}
                    tier={single?.key}
                  />
                </Show>
              ) : null}

              {payFirst ? (
                <Show when="signed-out">
                  <p className="mt-3 flex items-center justify-center gap-1.5 text-[10px] font-medium text-cream/45">
                    <svg
                      width="11"
                      height="11"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden
                    >
                      <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                    </svg>
                    {t.subscribe.secureCheckout}
                  </p>
                </Show>
              ) : null}

              <Show when="signed-out">
                <p className="mt-3 text-[11px] text-cream/55">
                  {t.paywall.alreadyMember}{" "}
                  <SignInButton
                    mode="modal"
                    forceRedirectUrl={subscribeHref}
                    signUpForceRedirectUrl={subscribeHref}
                  >
                    <button
                      type="button"
                      className="font-bold text-gold underline underline-offset-2 transition-colors hover:text-gold-hi"
                    >
                      {t.paywall.signInLink}
                    </button>
                  </SignInButton>
                </p>
              </Show>

              <p className="mt-2 text-center text-[10px] text-cream/40">
                {variant === "tier" && priceLabel
                  ? tiersEn.single.chargedTodayFromAccount
                  : t.paywall.cancelAnytimeFromAccount}
              </p>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
