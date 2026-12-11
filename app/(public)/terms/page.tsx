// DRAFT pending legal-counsel review. Trading party + contact details
// filled 2026-05-27; entity updated 2026-08-16; §5 price rewritten 2026-09-09 (#208) — visible "Last updated" set to that edition in #214 (DEEP ORDINARY LTD, England
// & Wales). The Stripe Checkout consent_collection.terms_of_service flow
// (digital-content waiver, §6) is wired in app/subscribe/actions.ts. English
// only since #445 (2026-10-12): the Spanish version was withdrawn with the
// site's Spanish — it is in git history. Withdrawing a translation is not a
// new edition: the English text did not change by a word, so "Last updated"
// stays at the 2026-09-09 edition and keeps matching lib/wallet-checkout.ts
// TOS_VERSION (#214).
// 2026-10-18 edition (#462): §4 "Free preview" → "Episode access" — the
// 60-second preview is gone; per-episode access (free / account /
// membership) and the anti-abuse limit on anonymous viewing records, no
// numbers — and the free-mode notice no longer names a preview. Written by
// the main session on the owner's order (PR #463 thread, 18.10), counsel
// review pending (#168). TOS_VERSION moved with "Last updated".
// 2026-12-11 edition (#537, #555): §5 "Subscription, price and renewal" →
// "Plans, price and renewal" — the three plans and their prices, "not every
// plan is offered at all times", the paragraph for members from before this
// edition, plan switching in the portal, and the video greetings of Premium
// and Superfan (owner decisions 11.12: on sale before any 4K master, greetings
// delivered by hand by email; their facts live in lib/tier-greetings.ts).
// Written 09.12 as the tiers edition, published with the launch on 11.12 —
// one edition, dated by its publication. TOS_VERSION moved with "Last updated".
// §5 tiers edition (#537) — counsel: Superfan 'not a donation', portal-upgrade
// withdrawal waiver, prices inside the app embed.
import type { Metadata } from "next";
import Link from "next/link";
import { LegalLink } from "@/components/site/legal-link";
import { isAppEmbed, legalPageRobots } from "@/lib/app-embed-server";
import { paymentsEnabled } from "@/lib/free-mode";
import { getDict } from "@/lib/i18n/server";
import { canonicalUrl } from "@/lib/seo";
import { GREETINGS } from "@/lib/tier-greetings";
import { TOS_VERSION } from "@/lib/wallet-checkout";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getDict();
  return {
    title: t.legal.termsTitle,
    description: t.legal.termsDescription,
    alternates: { canonical: canonicalUrl("/terms") },
    robots: await legalPageRobots(),
  };
}

// The edition on screen IS the one the wallet checkbox records (#214): one
// date, TOS_VERSION, printed here in the page's long form.
const LAST_UPDATED = new Date(`${TOS_VERSION}T00:00:00Z`).toLocaleDateString(
  "en-US",
  { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" },
);

// The edition that introduced the three plans (#537): §5's cut-off for
// members who joined before it and so stay on Premium at $25. A fixed date
// in the past — it must NEVER move with LAST_UPDATED, or a later edit of
// the Terms would silently re-date the sentence and make it false for
// everyone who bought another plan in between.
const TIERS_EDITION_DATE = "December 11, 2026";

export default async function TermsPage() {
  const { t } = await getDict();
  const embed = await isAppEmbed();
  // Free pivot: with payments off, §5-6 (pricing / billing / withdrawal)
  // describe a purchase flow that doesn't currently exist. The legal wording below stays untouched (counsel-pending, and it
  // still governs memberships bought before the pivot) — this notice frames
  // it so the indexed page doesn't sell "$1 today" as a current fact.
  const paymentsOn = paymentsEnabled();
  return (
    <main
      className={
        embed
          ? "bg-background pt-10 pb-16"
          : "bg-background pt-28 pb-24 sm:pt-32"
      }
    >
      <article className="mx-auto max-w-3xl px-6 sm:px-8">
        <header className="mb-10 space-y-3">
          <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-gold">
            matio
          </p>
          <h1 className="text-3xl font-extrabold tracking-tight text-cream sm:text-4xl">
            {t.legal.termsTitle}
          </h1>
          <p className="font-mono text-[11px] text-cream/45">
            {t.legal.lastUpdated(LAST_UPDATED)}
          </p>
        </header>
        {!paymentsOn && (
          <div className="mb-10 rounded-lg border border-white/[0.12] bg-white/[0.04] p-4 text-sm leading-relaxed text-white/75">
            <strong>Notice:</strong> payments are currently disabled on
            matio — all content is free to watch and no new subscriptions
            or trials can be purchased. The pricing and billing sections
            below apply only while payments are enabled and to
            memberships purchased before this change; existing memberships
            can still be managed and cancelled via the Stripe Customer
            Portal.
          </div>
        )}
        <TermsEn />
        {/* No way «home» in the app's embed (#310): home is the full site. */}
        {!embed && (
          <div className="mt-12 border-t border-white/[0.06] pt-6">
            <Link
              href="/"
              className="text-sm font-semibold text-cream/70 transition-colors hover:text-cream"
            >
              ← {t.legal.backHome}
            </Link>
          </div>
        )}
      </article>
    </main>
  );
}

function TermsEn() {
  return (
    <div className="prose-legal space-y-8 text-[15px] leading-relaxed text-white/75">
      <Section id="acceptance" title="1. Acceptance of these terms">
        <p>
          These Terms of Service (the &ldquo;Terms&rdquo;) form a binding agreement
          between you and DEEP ORDINARY LTD (&ldquo;matio&rdquo;, &ldquo;we&rdquo;,
          &ldquo;us&rdquo;), registered in England and Wales (company
          no.&nbsp;17381666), registered office: 66 Paul Street, London
          EC2A&nbsp;4NA, United Kingdom. By creating an account
          or paying for a subscription, you confirm you have read, understood and
          accept these Terms. If you do not accept them, do not use the service.
        </p>
        <p>
          You must be at least 16 years old to create an account. If you are
          younger, a parent or legal guardian must agree on your behalf.
        </p>
      </Section>

      <Section id="service" title="2. The service">
        <p>
          matio is a subscription video streaming service offering original
          short-form content (&ldquo;Content&rdquo;) at <strong>matio.tv</strong> and
          successor domains. Access is provided over the public internet on
          supported browsers and devices. We may add, change or remove Content
          at any time at our editorial discretion.
        </p>
      </Section>

      <Section id="account" title="3. Your account">
        <p>
          We use Clerk to handle sign-up and sign-in. You are responsible for
          keeping your sign-in credentials confidential and for everything that
          happens under your account. Notify us immediately if you suspect
          unauthorised use.
        </p>
      </Section>

      <Section id="episode-access" title="4. Episode access">
        <p>
          When you open an episode, matio shows what you need to watch it.
          Some episodes may be free: they play without an account. Others need
          a free matio account, or a paid membership (section 5). Apart from
          the short, muted teaser that plays on our home page, matio does not
          offer a time-limited preview of episodes that need an account or a
          membership.
        </p>
        <p>
          We may change which episodes are free, which need an account and
          which need a membership at any time, without notice; the access
          shown on an episode when you play it is the one that applies.
          Watching a free episode, or one that comes with a free account, is
          subject to the licence terms and acceptable-use rules in section 7
          for as long as that episode is offered that way.
        </p>
        <p>
          To keep our records of anonymous viewing reliable, we automatically
          limit how many of them can be created from one network. That limit
          never stops a free episode from playing. Our{" "}
          <LegalLink href="/privacy" className="underline underline-offset-2 hover:text-white">Privacy Policy</LegalLink>{" "}
          explains what those records hold.
        </p>
      </Section>

      <Section id="subscription" title="5. Plans, price and renewal">
        <p>
          A matio membership is a monthly subscription to one of the plans
          below. Every plan includes the full catalogue — every show and
          every new episode:
        </p>
        <ul className="ml-5 list-disc space-y-1">
          <li>
            <strong>Standard</strong> — USD $14.99 per month. Video up to
            Full HD (1080p).
          </li>
          <li>
            <strong>Premium</strong> — USD $25 per month. Video up to 4K
            where an episode is available in 4K, one video greeting from{" "}
            {GREETINGS.characters} each calendar month, and personal greetings
            on request (see &ldquo;Video greetings&rdquo; below).
          </li>
          <li>
            <strong>Superfan</strong> — USD $49 per month. Everything in
            Premium, plus one additional video greeting each calendar month
            and priority for your greeting requests. The Superfan price is a
            subscription fee for the service, not a donation.
          </li>
        </ul>
        <p>
          The plans on sale, and their prices, are the ones shown before you
          pay; not every plan is offered at all times. Your plan&rsquo;s price
          is charged when you subscribe and then automatically each month
          until you cancel, plus any VAT, sales tax or other indirect tax that
          applies in your billing country (calculated automatically by Stripe
          Tax at checkout). There is no trial period and no separate
          introductory fee. Picture quality also depends on your device,
          browser and connection.
        </p>
        <p>
          If you became a member before {TIERS_EDITION_DATE}, your membership became
          the Premium plan at USD $25 per month; this version of the Terms
          does not change your plan or your price, and you stay on it unless
          you change plans.
        </p>
        <p>
          <strong>Video greetings.</strong> {GREETINGS.characters} are
          fictional characters from matio&rsquo;s shows, played by
          AI-assisted virtual actors; a greeting is a short video of the
          characters speaking in character, not a message from a real person.
          On the Premium and Superfan plans we send you, for each calendar
          month in which your plan is active, the greetings your plan
          includes. Greetings are sent by email to the email address of your
          matio account; they are not part of the video catalogue and do not
          appear on the website or in the app. You may ask for a personal
          greeting by emailing {GREETINGS.requestEmail} from that address. We
          fulfil requests in the order we receive them, Superfan requests
          first, normally within {GREETINGS.fulfilWithinDays} days. We may
          decline a request — for example if it is unlawful or offensive,
          asks the characters to impersonate a real person, or is for
          commercial use. If you would rather not receive greetings, reply to
          one and we will stop sending them; your plan and price stay the
          same.
        </p>
        <p>
          Where switching plans is offered, you can change your plan from the
          Stripe Customer Portal. The portal shows the new plan, its price,
          when the change takes effect and any amount charged or credited
          before you confirm, and that is what applies.
        </p>
        <p>
          You can cancel at any time from the Stripe Customer Portal — accessible
          from the &ldquo;Manage subscription&rdquo; menu — and your cancellation
          takes effect at the end of the current paid period. We do not refund
          partial months. If a payment fails we retry it, and access may be
          paused or cancelled if the issue is not resolved.
        </p>
        <p>
          We may change the prices, the plans or what they include. We will
          give you at least 30 days&rsquo; advance notice by email, and any
          change applies from the next renewal — you can cancel before then
          if you do not accept the new terms.
        </p>
      </Section>

      <Section id="withdrawal" title="6. Digital content — right of withdrawal">
        <p>
          The matio service is digital content supplied immediately upon
          subscription. By subscribing, <strong>you expressly request that we
          begin supply immediately and you acknowledge that you lose your
          14-day statutory right of withdrawal once playback begins</strong>{" "}
          (Article 16(m) of EU Directive 2011/83/EU and equivalent UK
          regulations). If you are an EU or UK consumer, you must tick the
          consent box at checkout to confirm this; without that consent, the
          subscription cannot start.
        </p>
      </Section>

      <Section id="licence" title="7. Licence and acceptable use">
        <p>
          As long as your subscription is active, we grant you a personal,
          non-transferable, non-exclusive, revocable licence to stream Content
          on your devices for private, non-commercial use.
        </p>
        <p>You agree not to:</p>
        <ul className="ml-5 list-disc space-y-1">
          <li>download, copy, screen-record, transcode, scrape or distribute Content;</li>
          <li>defeat or attempt to defeat any access control, watermark, token or technical protection;</li>
          <li>share your account, password or session with anyone;</li>
          <li>use the service to operate any commercial broadcast or public performance;</li>
          <li>use bots, automated tools or load-testing against the service.</li>
        </ul>
        <p>
          We may suspend or terminate access if we reasonably believe you have
          breached these Terms.
        </p>
      </Section>

      <Section id="content-ip" title="8. Intellectual property">
        <p>
          All Content, software, design, trademarks and other material on the
          service are owned by matio or our licensors and protected by copyright
          and other intellectual-property laws. Nothing in these Terms transfers
          any of those rights to you.
        </p>
      </Section>

      <Section id="payments" title="9. Payments and Stripe">
        <p>
          Payments are processed by Stripe Payments Europe Ltd and its
          affiliates. By subscribing you also accept Stripe&rsquo;s applicable
          payer terms. We do not see or store your full payment-card details.
        </p>
      </Section>

      <Section id="warranty" title="10. Disclaimer of warranties">
        <p>
          The service is provided <em>as is</em> and <em>as available</em>. To
          the maximum extent permitted by law, we disclaim implied warranties of
          merchantability, fitness for a particular purpose and non-infringement.
          We do not promise uninterrupted availability, that any specific
          Content will remain available, or that the service will be free of
          defects or errors. Nothing in these Terms limits any rights you have
          as a consumer that cannot be limited or excluded by applicable law.
        </p>
      </Section>

      <Section id="liability" title="11. Limitation of liability">
        <p>
          To the maximum extent permitted by law, our total aggregate liability
          arising out of or related to these Terms or the service is limited to
          the greater of (a) the amount you paid us in the 12 months before the
          event that gave rise to the claim, or (b) USD $100. We are not liable
          for indirect, incidental, consequential or punitive damages, loss of
          profits, loss of data, or loss of business opportunity. None of this
          excludes liability for death, personal injury caused by negligence,
          fraud, or any other liability that cannot be excluded under
          applicable law.
        </p>
      </Section>

      <Section id="termination" title="12. Termination">
        <p>
          You can stop using the service at any time. We may suspend or
          terminate your access if you breach these Terms, or for legal,
          regulatory or operational reasons. On termination, sections 7
          (Licence), 8 (IP), 10 (Disclaimer), 11 (Liability), 13 (Governing law)
          and any others that should reasonably survive will continue to apply.
        </p>
      </Section>

      <Section id="law" title="13. Governing law and disputes">
        <p>
          These Terms are governed by the laws of England and Wales. The courts of
          England and Wales have exclusive jurisdiction over disputes, except that
          consumers may rely on mandatory protections of the law of their
          habitual residence. You can also use the European Commission&rsquo;s
          online dispute-resolution platform at{" "}
          <a
            href="https://ec.europa.eu/consumers/odr"
            className="underline underline-offset-2 hover:text-white"
          >
            ec.europa.eu/consumers/odr
          </a>
          .
        </p>
      </Section>

      <Section id="changes" title="14. Changes to these terms">
        <p>
          We may update these Terms. If a change is material we will give
          reasonable notice (typically by email and a banner on the service).
          Continued use after a change takes effect counts as acceptance.
        </p>
      </Section>

      <Section id="contact" title="15. Contact">
        <p>
          Questions about these Terms or the service: <strong>maksym@matio.tv</strong>.
          See also the <LegalLink href="/privacy" className="underline underline-offset-2 hover:text-white">Privacy Policy</LegalLink>{" "}
          and{" "}
          <LegalLink href="/cookies" className="underline underline-offset-2 hover:text-white">Cookie Policy</LegalLink>.
        </p>
      </Section>
    </div>
  );
}

function Section({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section id={id} className="space-y-3 scroll-mt-24">
      <h2 className="text-xl font-extrabold tracking-tight text-white sm:text-2xl">
        {title}
      </h2>
      <div className="space-y-3">{children}</div>
    </section>
  );
}
