"use client";

import Script from "next/script";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  CONSENT_CHANGED_EVENT,
  readConsentFromDocument,
  type ConsentRecord,
} from "@/lib/cookie-consent";
import {
  measureOaiq,
  OAIQ_READY_EVENT,
  OAIQ_SDK_SRC,
  OPENAI_PIXEL_ID,
} from "@/lib/openai-pixel-events";
import { useTrackerFree } from "@/lib/use-tracker-free";

// Consent-gated ChatGPT Ads Measurement Pixel loader. OpenAI's oaiq.min.js is
// injected ONLY after the visitor accepts marketing cookies (ePrivacy/PECR/
// AEPD/CNIL) — the same gate proxy.ts uses for attribution writes and
// meta-pixel.tsx / google-analytics.tsx / posthog-provider.tsx use for their
// tags. Mounted once in app/layout.tsx next to <GoogleAnalytics/>.
//
// `initialConsent` is parsed server-side in the layout so a returning,
// already-consented visitor gets the pixel on first paint (no flash, no race).
//
// OpenAI's SDK has a first-class consent switch: oaiq('consent', false) stops
// every measurement ping (and persists the denial in its own cookie), and
// oaiq('consent', true) lifts it. The SDK defaults consent to TRUE at init —
// which is fine only because we never init before the visitor has consented.
// On a mid-session withdrawal we flip the switch AND stop our own calls via
// consentRef, mirroring the Meta / GA loaders.
//
// Nothing goes out from a tracker-free page (lib/ad-pixels.ts): in a document
// born on one the SDK is never injected, and elsewhere it is injected only off
// a tracker-free path and held by the same consent switch while the visitor
// is on one.
export function OpenAIPixel({
  initialConsent,
}: {
  initialConsent: ConsentRecord | null;
}) {
  const pathname = usePathname();
  const trackerFree = useTrackerFree(pathname);
  // `enabled` is the consent half of whether the SDK is injected; `injected`
  // latches once it is (load-once — it can't be unloaded mid-session), and it
  // is never set on a tracker-free page. `consentRef` tracks LIVE consent so
  // we stop emitting the instant the user withdraws, without unmounting.
  const [enabled, setEnabled] = useState(initialConsent?.marketing === true);
  const [injected, setInjected] = useState(enabled && !trackerFree);
  if (enabled && !trackerFree && !injected) setInjected(true);
  const consentRef = useRef(initialConsent?.marketing === true);
  // Read by the consent handler, which must not lift the switch on a
  // tracker-free page. Written by the pause effect below.
  const trackerFreeRef = useRef(trackerFree);
  // Path the inline snippet already measured page_viewed for, so the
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
        // Resume if withdrawn earlier this session. No-op before the SDK has
        // loaded (a fresh init defaults to consent=true), but essential for an
        // off→on toggle where the SDK is loaded and holding a stored denial.
        // Not on a tracker-free page: leaving it lifts the switch (the pause
        // effect).
        if (!trackerFreeRef.current) window.oaiq?.("consent", true);
        setEnabled(true);
      } else {
        // Withdrawn after the SDK loaded this session: halt every ping. We
        // can't unload the script, so flip its consent switch and (via
        // consentRef) stop emitting our own events. If the SDK file is still
        // in flight, this call lands in the stub queue AFTER the snippet's
        // page_viewed, so that one already-queued event still goes out — the
        // same window the Meta/GA stubs have; not a bug to "fix".
        window.oaiq?.("consent", false);
      }
    };
    window.addEventListener(CONSENT_CHANGED_EVENT, onChange);
    return () => window.removeEventListener(CONSENT_CHANGED_EVENT, onChange);
  }, []);

  // Measure page_viewed on client-side route changes — the SDK fires nothing
  // by itself on navigation, and App Router never reloads the page. The
  // inline snippet measures the first page; we record that path on activation
  // and only fire for genuinely new paths thereafter. Gated on LIVE consent so
  // navigations after a withdrawal don't keep emitting.
  //
  // A tracker-free page is no page view — its path is still recorded, so the
  // way out counts as new. The pause effect is declared first so the switch
  // is back on before the way out's page_viewed.
  const pausedRef = useRef(false);
  useEffect(() => {
    trackerFreeRef.current = trackerFree;
    if (!injected) return;
    if (trackerFree && !pausedRef.current) {
      pausedRef.current = true;
      window.oaiq?.("consent", false);
    } else if (!trackerFree && pausedRef.current) {
      pausedRef.current = false;
      if (consentRef.current) window.oaiq?.("consent", true);
    }
  }, [injected, trackerFree]);

  useEffect(() => {
    if (!injected || !consentRef.current) return;
    if (trackedPathRef.current === null) {
      trackedPathRef.current = pathname;
      return;
    }
    if (trackedPathRef.current === pathname) return;
    trackedPathRef.current = pathname;
    if (trackerFree) return;
    measureOaiq("page_viewed", { type: "contents" });
  }, [injected, pathname, trackerFree]);

  if (!injected || !OPENAI_PIXEL_ID) return null;

  // OpenAI's official snippet, verbatim except: the ID comes from env, debug
  // is on only in development (it logs every ping to the console), we
  // announce readiness for onOaiqReady() consumers, and we say
  // oaiq("consent", true) explicitly BETWEEN init and the first measure. That
  // line is load-bearing: the SDK persists a denial for 30 days (cookie
  // __oaiq_consent + localStorage) and re-reads it on every load, so a
  // visitor who once withdrew and later re-accepted would otherwise get a
  // loaded-but-mute pixel — every event silently dropped while our banner
  // says "accepted". Safe because this snippet is never injected without
  // marketing consent (the same reason GA's snippet can default to granted).
  // Order matters: consent BEFORE measure, or the first page_viewed is lost.
  // The `if(w.oaiq)return` guard is the SDK's own SPA protection against a
  // second injection.
  const debug = process.env.NODE_ENV === "development";

  return (
    <Script id="openai-pixel-base" strategy="afterInteractive">
      {`!function(w,d,s,u){if(w.oaiq)return;var q=function(){q.q.push(arguments)};q.q=[];w.oaiq=q;var j=d.createElement(s);j.async=1;j.src=u;var f=d.getElementsByTagName(s)[0];f.parentNode.insertBefore(j,f)}(window,document,"script",${JSON.stringify(OAIQ_SDK_SRC)});
oaiq("init",{pixelId:${JSON.stringify(OPENAI_PIXEL_ID)},debug:${debug ? "true" : "false"}});
oaiq("consent",true);
oaiq("measure","page_viewed",{type:"contents"});
window.__oaiqReady=true;
window.dispatchEvent(new Event("${OAIQ_READY_EVENT}"));`}
    </Script>
  );
}
