"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  CheckoutElementsProvider,
  ExpressCheckoutElement,
  useCheckoutElements,
} from "@stripe/react-stripe-js/checkout";
import { createWalletCheckoutSession } from "@/app/checkout/actions";
import { reportWalletCheckoutStarted } from "@/app/subscribe/actions";
import type { CheckoutTargetInput } from "@/lib/checkout-session";
import { useT } from "@/lib/i18n/client";
import { capturePostHog } from "@/lib/posthog-events";
import { getStripeBrowser } from "@/lib/stripe-browser";
import type { SubscriptionTier } from "@/lib/subscription-tiers";

// Apple Pay / Google Pay, rendered INSIDE the paywall overlay so a viewer who
// hits the wall can pay without leaving the player (issue #210).
//
// The surface is Stripe's ExpressCheckoutElement driven by a `ui_mode:
// 'elements'` Checkout Session — the SAME Checkout Session object /checkout
// creates, so price, tax, the whole subscription metadata channel and every
// downstream webhook/mirror path are unchanged. Only the ToS consent moves
// here, because Stripe will not render it on this ui_mode (see
// lib/checkout-session-params.ts).
//
// WHY THE CONSENT CHECKBOX COMES FIRST. A Checkout Session must already exist
// before the Element can mount, and the consent record (Terms + the withdrawal
// waiver) has to be on that session's metadata — so the box cannot be collected after the fact. Gating
// the session on it turns out to be the right thing twice over: a pre-ticked
// consent box is invalid under EU law anyway, and ticking it is a genuine
// INTENT signal, so we are not minting a Stripe session on every wall
// impression the way an eagerly-mounted element would.

type Props = {
  showSlug: string;
  episodeId?: string;
  resumeSeconds?: number;
  /** Runtime-read server-side and passed down — never a build-inlined value. */
  publishableKey: string | null;
  /** The one plan on sale (#537) — the wallet sells the price the wall names. Omitted = the default plan. */
  tier?: SubscriptionTier;
};

export function WalletExpressCheckout(props: Props) {
  const t = useT();
  // One box, two halves (#214): Terms acceptance AND the withdrawal waiver.
  // Both legal pages open in a new tab — following a link in place would
  // unmount the paywall and lose the buyer's spot in the player.
  const consent = t.subscribe.walletConsent;
  const legalLink =
    "font-bold text-gold underline underline-offset-2 hover:text-gold-hi";
  const [accepted, setAccepted] = useState(false);
  const [clientSecret, setClientSecret] = useState<string | null>(null);
  const [returnUrl, setReturnUrl] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  // The tier the server actually priced the session at — echoed into the
  // confirm-time intent signal so it reports what is being bought.
  const [sessionTier, setSessionTier] = useState<SubscriptionTier | undefined>(
    undefined,
  );
  // `null` = not asked yet, `false` = the server says this buyer has no wallet
  // surface (flag off, webview, anonymous, no publishable key). Never an error
  // banner: the paywall's own card CTA is the answer, and it is already there.
  const [available, setAvailable] = useState<boolean | null>(null);
  // A confirm that came back with an error. Since #217 the likeliest one is
  // "this session is no longer open": a buyer who ticked the box here and then
  // started a checkout elsewhere (a /checkout tab, this wall in another tab)
  // had THIS session expired by that newer one — and a 3DS challenge in flight
  // on it fails the same way, which is the intended outcome. The slot hides
  // and one human line says so; the card CTA above is the way forward. No
  // re-arm: re-creating a session from a failed confirm would in turn expire
  // the newer checkout the buyer is presumably paying in.
  const [confirmFailed, setConfirmFailed] = useState(false);
  const startedRef = useRef(false);

  const { showSlug, episodeId, resumeSeconds, publishableKey, tier } = props;

  // What reaches the server is this client's word that the box is ticked — a
  // crafted request can say the same, and no checkbox proves a human ticked it.
  // The server refuses a client that says it is NOT ticked; that is all it can do.
  const start = useCallback(async (consentAccepted: boolean) => {
    if (startedRef.current) return;
    startedRef.current = true;
    const input: CheckoutTargetInput = {
      show: showSlug,
      ep: episodeId ?? null,
      resume: resumeSeconds ? String(resumeSeconds) : null,
      ...(tier ? { tier } : {}),
    };
    try {
      const res = await createWalletCheckoutSession(input, consentAccepted);
      if (res.kind !== "wallet") {
        setAvailable(false);
        return;
      }
      // Confirm Stripe.js actually loaded with a usable key before we promise a
      // button — the server decides from a runtime env read, the client key is
      // build-inlined, and a divergence would leave a dead slot.
      const stripe = await getStripeBrowser(publishableKey);
      if (!stripe) {
        setAvailable(false);
        return;
      }
      setClientSecret(res.clientSecret);
      setSessionId(res.sessionId);
      setSessionTier(res.tier);
      setReturnUrl(res.returnUrl);
      setAvailable(true);
    } catch {
      setAvailable(false);
    }
  }, [showSlug, episodeId, resumeSeconds, publishableKey, tier]);

  // Stable identity: WalletButton reports failure from an effect keyed on this
  // callback, and a fresh closure every render would re-run it in a loop.
  const markUnavailable = useCallback(() => setAvailable(false), []);
  const markConfirmFailed = useCallback(() => {
    setConfirmFailed(true);
    setAvailable(false);
  }, []);

  const onAccept = (next: boolean) => {
    setAccepted(next);
    if (next) void start(next);
  };

  return (
    <div className="mt-4">
      <label className="mx-auto flex max-w-md cursor-pointer items-start gap-2.5 text-left">
        <input
          type="checkbox"
          checked={accepted}
          onChange={(e) => onAccept(e.target.checked)}
          className="mt-0.5 size-4 shrink-0 accent-gold"
        />
        <span className="text-[11px] leading-snug font-medium text-cream/60">
          {consent.beforeTerms}
          <a
            href="/terms"
            target="_blank"
            rel="noopener noreferrer"
            className={legalLink}
          >
            {consent.terms}
          </a>
          {consent.afterTerms}
        </span>
      </label>
      {/* A notice, not a term: the legal basis for a paid membership is the
          contract, so the Privacy Policy is linked for information and never
          folded into the "I agree" above. Indented to sit under the label. */}
      <p className="mx-auto mt-1.5 max-w-md pl-6.5 text-left text-[10px] font-medium text-cream/45">
        {consent.privacyBefore}
        <a
          href="/privacy"
          target="_blank"
          rel="noopener noreferrer"
          className={legalLink}
        >
          {consent.privacy}
        </a>
        {consent.privacyAfter}
      </p>

      {accepted && available === null ? (
        <p className="mt-3 text-[11px] font-medium text-cream/45">
          {t.checkout.loading}
        </p>
      ) : null}

      {accepted && available !== false && clientSecret && returnUrl && sessionId ? (
        <div className="mx-auto mt-3 max-w-md">
          <CheckoutElementsProvider
            stripe={getStripeBrowser(publishableKey)}
            options={{ clientSecret }}
          >
            <WalletButton
              returnUrl={returnUrl}
              sessionId={sessionId}
              sessionTier={sessionTier}
              showSlug={showSlug}
              onUnavailable={markUnavailable}
              onConfirmFailed={markConfirmFailed}
            />
          </CheckoutElementsProvider>
        </div>
      ) : null}

      {confirmFailed ? (
        <p className="mt-3 text-[11px] font-medium text-cream/70">
          {t.checkout.walletFailed}
        </p>
      ) : null}
    </div>
  );
}

// The button itself. Split out because it must live under the provider to call
// useCheckoutElements().
function WalletButton({
  returnUrl,
  sessionId,
  sessionTier,
  showSlug,
  onUnavailable,
  onConfirmFailed,
}: {
  returnUrl: string;
  sessionId: string;
  sessionTier?: SubscriptionTier;
  showSlug: string;
  onUnavailable: () => void;
  onConfirmFailed: () => void;
}) {
  const router = useRouter();
  const checkout = useCheckoutElements();
  // A wallet confirm can resolve inline (no SCA), so `cancel` may arrive AFTER
  // a successful confirm — Stripe documents exactly that ordering. This ref is
  // what stops us treating it as "the buyer backed out" once a payment has
  // gone through.
  const confirmedRef = useRef(false);

  const onConfirm = async (
    event: Parameters<
      NonNullable<React.ComponentProps<typeof ExpressCheckoutElement>["onConfirm"]>
    >[0],
  ) => {
    if (checkout.type !== "success") return;
    confirmedRef.current = true;

    // The checkout-intent signals fire HERE, not when the session was created:
    // this is the moment a buyer actually intended to pay, which is what
    // `checkout_started` has always meant in the saved PostHog funnels. Keyed
    // on the session id so Meta dedups against any replay. Never awaited into
    // the payment path beyond its own bounded clients.
    void reportWalletCheckoutStarted(sessionId, sessionTier).catch(() => {});
    capturePostHog("wallet_checkout_confirmed", { show_slug: showSlug });

    const result = await checkout.checkout.confirm({
      expressCheckoutConfirmEvent: event,
      returnUrl,
      // Explicit, not Stripe's default: `if_required` resolves an unchallenged
      // wallet payment in place, which is what the router.push below is for. A
      // 3DS step-up still redirects to returnUrl — the same destination.
      redirect: "if_required",
    });

    if (result.type === "error") {
      // The slot goes away (the parent unmounts this button) and the card CTA
      // stands — the owner's call for #217: an expired session, a declined
      // wallet or a dropped 3DS all end the same way, without a second
      // session being minted underneath the buyer's other checkout.
      confirmedRef.current = false;
      onConfirmFailed();
      return;
    }

    // Success WITHOUT a redirect: an unauthenticated wallet payment resolves
    // inline and the buyer is still standing in the player. Navigate to the
    // same return URL a redirect would have used, so the existing verified
    // `cs=` leg runs — session re-read at Stripe, bound to this user's
    // customer, then the inline idempotent mirrorSubscription that closes the
    // redirect-before-webhook race. We deliberately do NOT paint subscriber
    // state from this success boolean: client-asserted subscription status is
    // exactly what the project forbids.
    router.push(returnUrl);
  };

  // The session failed to load — say nothing and let the card CTA stand.
  // Reported from an effect, not from render: calling the parent's setter
  // while this component renders updates another component mid-render, which
  // React rejects outright.
  const failed = checkout.type === "error";
  useEffect(() => {
    if (failed) onUnavailable();
  }, [failed, onUnavailable]);
  if (failed) return null;

  return (
    <>
      <ExpressCheckoutElement
        // Stripe types this options object with all six keys required, and
        // these six are the ONLY knobs the element has — its rendering is
        // Apple's and Google's, by their brand rules, which is also why
        // tools/qa/no-magic-styles.sh has nothing to check inside it.
        // `subscribe` is the correct button verb for a membership; the wallets
        // are what we sell here, so nothing is reordered or filtered out.
        options={{
          buttonType: { applePay: "subscribe", googlePay: "subscribe" },
          buttonTheme: { applePay: "white", googlePay: "white" },
          buttonHeight: 48,
          layout: { maxColumns: 1, maxRows: 2, overflow: "auto" },
          paymentMethodOrder: ["apple_pay", "google_pay"],
          paymentMethods: { applePay: "auto", googlePay: "auto", link: "never" },
        }}
        onConfirm={onConfirm}
        // A cancel before any confirm is the buyer closing the sheet — the
        // button simply stays; after a confirm it is Stripe's documented
        // late `cancel` and equally nothing to act on.
        onCancel={() => {}}
        onLoadError={onUnavailable}
        onAvailablePaymentMethodsChange={(event) => {
          // The honest availability signal (the deprecated
          // `ready.availablePaymentMethods` is not it). `undefined` means this
          // browser/device offers no wallet at all — no card in Wallet, private
          // browsing, an unsupported browser — in which case the element
          // renders nothing and the card CTA above is the whole offer.
          if (!event.paymentMethods) onUnavailable();
        }}
      />
    </>
  );
}
