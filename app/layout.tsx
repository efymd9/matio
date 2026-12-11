import type { Metadata, Viewport } from "next";
import { Anton, Geist, Geist_Mono } from "next/font/google";
import { ClerkProvider } from "@clerk/nextjs";
import { dark } from "@clerk/themes";
import { enUS } from "@clerk/localizations";
import { cookies, headers } from "next/headers";
import { SiteHeader } from "@/components/site/site-header";
import { SiteFooter } from "@/components/site/site-footer";
import { CookieBanner } from "@/components/site/cookie-banner";
import { MetaPixel } from "@/components/site/meta-pixel";
import { PostHogProvider } from "@/components/site/posthog-provider";
import { GoogleAnalytics } from "@/components/site/google-analytics";
import { OpenAIPixel } from "@/components/site/openai-pixel";
import { VisitBeacon } from "@/components/site/visit-beacon";
import { UserMenu } from "@/components/site/user-menu";
import { isAppEmbed } from "@/lib/app-embed-server";
import { AD_PIXELS_HEADER, layoutLoadersFor } from "@/lib/ad-pixels";
import { CONSENT_COOKIE, parseConsent } from "@/lib/cookie-consent";
import { paymentsEnabled } from "@/lib/free-mode";
import { getDict } from "@/lib/i18n/server";
import { canonicalUrl, SITE_URL } from "@/lib/seo";
import {
  jsonLdScript,
  organizationJsonLd,
  websiteJsonLd,
} from "@/lib/structured-data";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

// Anton is the brand display face (titles, section headers) — single
// weight by design; uppercase/tracking applied at call sites.
const anton = Anton({
  variable: "--font-display",
  subsets: ["latin"],
  weight: "400",
});

// metadataBase resolves any relative OG/Twitter image URLs against the
// production origin. Override via NEXT_PUBLIC_APP_URL for preview branches
// so link unfurls in Slack/Twitter from staging URLs still point at the
// right host.
const APP_URL = process.env.NEXT_PUBLIC_APP_URL ?? "https://matio.tv";

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // viewport-fit=cover lets us paint into the iOS notch / home-indicator
  // chin via env(safe-area-inset-*). Without it, those CSS values resolve
  // to 0 and any sticky/fixed UI sits on top of system chrome.
  viewportFit: "cover",
  themeColor: "#0f0a07",
};

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getDict();
  // Payments off → the indexed descriptions must not promise a subscription
  // gate / 60s preview that doesn't exist (Google snippets read this).
  const paymentsOn = paymentsEnabled();
  const description = paymentsOn
    ? t.metadata.siteDescription
    : t.metadata.siteDescriptionFree;
  return {
    metadataBase: new URL(APP_URL),
    title: {
      default: t.metadata.siteTitle,
      template: t.metadata.siteTitleTemplate,
    },
    description,
    applicationName: "matio",
    // Canonical for the home page — the site is English-only since #445, so
    // no hreflang cluster. Absolute apex URL (not metadataBase, which is
    // preview-host-overridable) so the resolving hostnames + ?utm_* variants
    // consolidate onto matio.tv. Each indexed page sets its own canonical;
    // this is the home entry.
    alternates: { canonical: canonicalUrl("/") },
    openGraph: {
      type: "website",
      siteName: "matio",
      url: SITE_URL,
      title: t.metadata.siteTitle,
      description,
      // Social-platform locale hint only — Google ignores og:locale for
      // language detection (it reads visible text). A first-class field so
      // Next emits a valid `property="og:locale"` meta.
      locale: "en_US",
    },
    twitter: {
      card: "summary_large_image",
      title: t.metadata.twitterTitle,
      description: paymentsOn
        ? t.metadata.twitterDescription
        : t.metadata.twitterDescriptionFree,
    },
    robots: {
      index: true,
      follow: true,
      googleBot: {
        index: true,
        follow: true,
        "max-image-preview": "large",
        "max-video-preview": -1,
        "max-snippet": -1,
      },
    },
  };
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const { t } = await getDict();
  // Read consent server-side so the banner doesn't flash in for users who
  // already chose. Layout is already dynamic via Clerk so reading cookies
  // here doesn't cost a static-generation opt-out.
  const consentCookie = (await cookies()).get(CONSENT_COOKIE)?.value;
  const initialConsent = parseConsent(consentCookie);
  // Payments kill-switch, read server-side (the flag isn't NEXT_PUBLIC) and
  // passed down: header/footer hide their Subscribe links when it's off.
  // The billing-portal links stay — legacy subscribers still cancel there.
  const paymentsOn = paymentsEnabled();
  // A legal document in the app's in-app browser (#310, lib/app-embed.ts): the
  // page and nothing else — no header (its Subscribe link is a purchase
  // outside the App Store), footer, banner, tracker loaders or visit beacon.
  const embed = await isAppEmbed();
  // Which loaders this document goes without — proxy.ts stamps the request
  // (lib/ad-pixels.ts). /careers (#376, the owner's option (а)): no Meta
  // Pixel and no GA4 until #341 confirms their automatic form-field
  // collection is off; consent, PostHog and the ChatGPT Ads pixel are
  // untouched. /unsubscribe: none of the four trackers (its URL carries the
  // subscriber's address). The admin panel: none of the four and no banner.
  const loaders = layoutLoadersFor((await headers()).get(AD_PIXELS_HEADER));
  return (
    <ClerkProvider
      // Clerk's hosted UI (sign-in / sign-up modals, UserButton dropdown,
      // form copy + validation) in the site's one language (#445).
      localization={enUS}
      appearance={{
        // Official Clerk-designed dark theme. Handles the navbar / panel
        // split, hover states, and opacity ramps so every surface stays
        // readable. We just layer the brand gold on top via colorPrimary
        // (dark gold-deep text keeps CTAs legible on gold).
        //
        // Was `baseTheme` until 2026-08-21: Clerk renamed the key to `theme`
        // and dropped the old one in 7.7 (second such rename caught by CI on
        // bump #107 — the first was colorTextOnPrimaryBackground). Both names
        // exist in the version pinned here, so the rename lands before the
        // bump rather than inside it.
        theme: dark,
        variables: {
          colorPrimary: "#e6b366",
          // `colorTextOnPrimaryBackground` until 2026-08-21: Clerk deprecated
          // that name in favour of this one and REMOVED it in 7.7, where the
          // old key fails the type check outright (caught by CI on the
          // Dependabot bump #107). Both names exist in the version pinned
          // here, so the rename lands before the bump rather than inside it.
          colorPrimaryForeground: "#241205",
          borderRadius: "0.75rem",
        },
      }}
    >
      <html
        lang={t.htmlLang}
        className={`dark ${geistSans.variable} ${geistMono.variable} ${anton.variable} h-full antialiased`}
      >
        <body className="min-h-full bg-background font-sans text-foreground selection:bg-accent/40">
          {/* Site-wide structured data. Server-rendered into the HTML so
              HTML-only crawlers read it. English, like the whole site
              (#445). */}
          <script
            type="application/ld+json"
            dangerouslySetInnerHTML={{ __html: jsonLdScript(organizationJsonLd()) }}
          />
          <script
            type="application/ld+json"
            dangerouslySetInnerHTML={{ __html: jsonLdScript(websiteJsonLd()) }}
          />
          {embed ? (
            <div id="main-content">{children}</div>
          ) : (
            <>
              <a
                href="#main-content"
                className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-full focus:bg-gold focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-gold-deep focus:shadow-lg"
              >
                Skip to content
              </a>
              <SiteHeader authSlot={<UserMenu paymentsEnabled={paymentsOn} />} />
              <div id="main-content">
                {children}
              </div>
              <SiteFooter paymentsEnabled={paymentsOn} />
              {loaders.cookieBanner ? (
                <CookieBanner initialConsent={initialConsent} />
              ) : null}
              {/* Consent-gated Meta Pixel — only injects fbevents.js after the
                  visitor accepts marketing cookies. Shares the same
                  initialConsent the banner uses so it can fire on first paint
                  for already-consented visitors. */}
              {loaders.metaPixel ? <MetaPixel initialConsent={initialConsent} /> : null}
              {/* Consent-gated PostHog — dynamically loads posthog-js only after
                  the visitor accepts marketing cookies. Same initialConsent as
                  the banner + Meta Pixel for first-paint tracking of returning
                  consented visitors. */}
              {loaders.posthog ? (
                <PostHogProvider initialConsent={initialConsent} />
              ) : null}
              {/* Consent-gated Google Analytics 4 — only injects gtag.js after
                  the visitor accepts marketing cookies. Same initialConsent as
                  the other trackers; blank NEXT_PUBLIC_GA_MEASUREMENT_ID → off. */}
              {loaders.googleAnalytics ? (
                <GoogleAnalytics initialConsent={initialConsent} />
              ) : null}
              {/* Consent-gated ChatGPT Ads pixel (OpenAI oaiq) — only injects
                  the SDK after the visitor accepts marketing cookies. Same
                  initialConsent as the other trackers; blank
                  NEXT_PUBLIC_OPENAI_PIXEL_ID → off. */}
              {loaders.openaiPixel ? (
                <OpenAIPixel initialConsent={initialConsent} />
              ) : null}
              {/* First-party visit beacon — consent-EXEMPT audience
                  measurement (strictly first-party, documented on /cookies).
                  Deliberately outside the consent gate the trackers above
                  live behind; skips /admin paths itself. */}
              <VisitBeacon />
            </>
          )}
        </body>
      </html>
    </ClerkProvider>
  );
}
