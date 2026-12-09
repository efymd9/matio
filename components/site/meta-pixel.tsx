"use client";

import Script from "next/script";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  CONSENT_CHANGED_EVENT,
  readConsentFromDocument,
  type ConsentRecord,
} from "@/lib/cookie-consent";
import { META_PIXEL_IDS } from "@/lib/meta-pixel-events";
import { useTrackerFree } from "@/lib/use-tracker-free";

// Consent-gated Meta Pixel loader. The fbevents.js base code is injected ONLY
// after the visitor accepts marketing cookies (ePrivacy/PECR/AEPD/CNIL), which
// matches how proxy.ts already gates attribution-cookie writes. Mounted once
// in app/layout.tsx next to <CookieBanner/>.
//
// `initialConsent` is parsed server-side in the layout so a returning,
// already-consented visitor gets the pixel on first paint (no flash, no race).
//
// Note: Meta's tag cannot be fully unloaded once injected, so the clean path
// is to never inject before consent and to call fbq('consent','revoke') if the
// user withdraws consent after it has loaded this session.
//
// Nothing goes out from a tracker-free page (lib/ad-pixels.ts): in a document
// born on one the tag is never injected, and elsewhere it is injected only
// off a tracker-free path and revoked while the visitor is on one.
export function MetaPixel({
  initialConsent,
}: {
  initialConsent: ConsentRecord | null;
}) {
  const pathname = usePathname();
  const trackerFree = useTrackerFree(pathname);
  // `enabled` is the consent half of whether the tag is injected; `injected`
  // latches once it is (load-once — Meta's tag can't be unloaded
  // mid-session), and it is never set on a tracker-free page. `consentRef`
  // tracks LIVE consent so we stop emitting events the instant the user
  // withdraws, without unmounting.
  const [enabled, setEnabled] = useState(initialConsent?.marketing === true);
  const [injected, setInjected] = useState(enabled && !trackerFree);
  if (enabled && !trackerFree && !injected) setInjected(true);
  const consentRef = useRef(initialConsent?.marketing === true);
  // Read by the consent handler, which must not re-grant on a tracker-free
  // page. Written by the pause effect below.
  const trackerFreeRef = useRef(trackerFree);
  // Path the inline base snippet already fired its PageView for, so the
  // route-change effect below doesn't double-count the first page.
  const trackedPathRef = useRef<string | null>(null);

  // React to a consent decision after load — no reload needed.
  useEffect(() => {
    const onChange = (e: Event) => {
      const detail = (e as CustomEvent<{ marketing?: boolean }>).detail;
      const marketing =
        detail?.marketing ?? readConsentFromDocument()?.marketing === true;
      consentRef.current = marketing;
      if (marketing) {
        // Resume tracking if it was revoked earlier this session. No-op before
        // fbq has loaded — the freshly-mounted tag grants by default — but
        // essential for an off→on toggle, where the tag is already loaded and
        // sitting in the revoked state. Not on a tracker-free page: leaving it
        // grants (the pause effect).
        if (!trackerFreeRef.current) window.fbq?.("consent", "grant");
        setEnabled(true);
      } else {
        // Withdrawn after the tag loaded this session: halt tracking. We can't
        // unload the tag, so revoke and (via consentRef) stop emitting events.
        window.fbq?.("consent", "revoke");
      }
    };
    window.addEventListener(CONSENT_CHANGED_EVENT, onChange);
    return () => window.removeEventListener(CONSENT_CHANGED_EVENT, onChange);
  }, []);

  // An injected tag is revoked while the visitor is on a tracker-free page and
  // granted again on the way out (under live consent). Declared before the
  // PageView effect so the grant lands before the way out's PageView.
  const pausedRef = useRef(false);
  useEffect(() => {
    trackerFreeRef.current = trackerFree;
    if (!injected) return;
    if (trackerFree && !pausedRef.current) {
      pausedRef.current = true;
      window.fbq?.("consent", "revoke");
    } else if (!trackerFree && pausedRef.current) {
      pausedRef.current = false;
      if (consentRef.current) window.fbq?.("consent", "grant");
    }
  }, [injected, trackerFree]);

  // Fire PageView on client-side route changes. The base snippet fires the
  // first PageView itself; we record that path on activation and only fire for
  // genuinely new paths thereafter. Gated on LIVE consent so navigations after
  // a withdrawal don't keep emitting track calls. A tracker-free page is no
  // page view — its path is still recorded, so the way out counts as new.
  useEffect(() => {
    if (!injected || !consentRef.current) return;
    if (trackedPathRef.current === null) {
      trackedPathRef.current = pathname;
      return;
    }
    if (trackedPathRef.current === pathname) return;
    trackedPathRef.current = pathname;
    if (trackerFree) return;
    window.fbq?.("track", "PageView");
  }, [injected, pathname, trackerFree]);

  if (!injected || META_PIXEL_IDS.length === 0) return null;

  // One fbq('init', …) per pixel. The single fbq('track', 'PageView') after
  // them fires to all init'd pixels (as do all trackPixel() call sites).
  //
  // Each init is preceded by fbq('set', 'autoConfig', false, id) — where
  // Meta's docs place it, above that pixel's init. Automatic configuration
  // is ON by default and makes fbevents.js send events our code never
  // builds: SubscribedButtonClick with the clicked button's TEXT (on /watch
  // that is "3. <episode title>" in the episodes overlay, or a fork option's
  // label) and Microdata with the page's <title> / OpenGraph / JSON-LD (the
  // show's name and TVSeries data on /shows/<slug>). #466: no ad event names
  // a video, so it is off for every pixel, in code — not left to a toggle in
  // Events Manager. It does NOT switch off Automatic Advanced Matching
  // (a separate Events Manager setting — registry, #341).
  const initCalls = META_PIXEL_IDS.map(
    (id) => `fbq('set', 'autoConfig', false, '${id}');\nfbq('init', '${id}');`,
  ).join("\n");

  return (
    <>
      <Script id="meta-pixel-base" strategy="afterInteractive">
        {`!function(f,b,e,v,n,t,s)
{if(f.fbq)return;n=f.fbq=function(){n.callMethod?
n.callMethod.apply(n,arguments):n.queue.push(arguments)};
if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';
n.queue=[];t=b.createElement(e);t.async=!0;
t.src=v;s=b.getElementsByTagName(e)[0];
s.parentNode.insertBefore(t,s)}(window, document,'script',
'https://connect.facebook.net/en_US/fbevents.js');
${initCalls}
fbq('track', 'PageView');
window.__mfbqReady=true;
window.dispatchEvent(new Event('mfbq:ready'));`}
      </Script>
      <noscript>
        {META_PIXEL_IDS.map((id) => (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            key={id}
            height="1"
            width="1"
            style={{ display: "none" }}
            alt=""
            src={`https://www.facebook.com/tr?id=${id}&ev=PageView&noscript=1`}
          />
        ))}
      </noscript>
    </>
  );
}
