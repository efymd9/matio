"use client";

import { usePathname } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useAuth } from "@clerk/nextjs";
import type { CaptureResult } from "posthog-js";
import { isTrackerFreePath, isTrackerFreeUrl } from "@/lib/ad-pixels";
import {
  CONSENT_CHANGED_EVENT,
  readConsentFromDocument,
  type ConsentRecord,
} from "@/lib/cookie-consent";
import {
  POSTHOG_HOST,
  POSTHOG_KEY,
  POSTHOG_READY_EVENT,
} from "@/lib/posthog-events";
import { useTrackerFree } from "@/lib/use-tracker-free";
import { normalizeUtm, normalizeUtmSource } from "@/lib/utm";

// The `locale` / `locale_source` super-properties this loader registered
// while the site spoke two languages. The site is English-only since #445,
// so they are no longer sent — and posthog-js PERSISTS super-properties in
// its own storage, so a returning visitor's browser would keep stamping a
// stale `locale: "es"` on every event. Dropped on load.
const RETIRED_SUPER_PROPS = ["locale", "locale_source"] as const;

// Does this property bag name a tracker-free page anywhere — `$current_url`,
// `$referrer`, the session's `$session_entry_url` / `_referrer`, or the same
// keys inside `$set` / `$set_once`? Any absolute URL on THIS site's origin
// counts, whatever the key — another site's `/admin/…` (a referrer from a CMS
// or a forum's admin page) is not one of our pages, and dropping on it would
// only lose that visitor's events.
function carriesTrackerFreeUrl(
  props: Record<string, unknown> | undefined,
  origin: string,
): boolean {
  if (!props) return false;
  for (const value of Object.values(props)) {
    if (isTrackerFreeUrl(value, origin)) return true;
  }
  for (const nested of [props.$set, props.$set_once]) {
    if (nested && typeof nested === "object") {
      for (const value of Object.values(nested as Record<string, unknown>)) {
        if (isTrackerFreeUrl(value, origin)) return true;
      }
    }
  }
  return false;
}

// Nothing a tracker-free page produces leaves the browser (lib/ad-pixels.ts) —
// the admin panel, and /unsubscribe, whose URL carries the subscriber's
// address. The layout mounts no PostHog on such a document, and a document
// born on one never starts the SDK, so this matters only after a client-side
// navigation into one from a public document: an event that carries its URL
// in any property is dropped ($pageleave, $$heatmap, whatever a component
// fires, and every later event of a session that began there), and heatmap
// points buffered there but flushed later, from a public page, lose their
// entries. `$snapshot` passes — dropping part of a recording corrupts the rest
// of it; replay is paused instead (the layout effect in the provider).
function withoutTrackerFreeCapture(event: CaptureResult): CaptureResult | null {
  if (event.event === "$snapshot") return event;
  const props = event.properties;
  const origin = window.location.origin;
  if (carriesTrackerFreeUrl(props, origin)) return null;
  const heatmap: unknown = props?.$heatmap_data;
  if (heatmap && typeof heatmap === "object") {
    const points = heatmap as Record<string, unknown>;
    for (const url of Object.keys(points)) {
      if (isTrackerFreeUrl(url, origin)) delete points[url];
    }
    if (Object.keys(points).length === 0) return null;
  }
  return event;
}

// Consent-gated PostHog loader. posthog-js is dynamically imported ONLY after
// the visitor accepts marketing cookies (same gate proxy.ts uses for
// attribution writes and meta-pixel.tsx uses for fbevents.js). The dynamic
// import also keeps the SDK out of the initial bundle for everyone — it loads
// at most once, after consent. Mounted once in app/layout.tsx next to
// <MetaPixel/>, sharing the same server-parsed initialConsent so an
// already-consented returning visitor is tracked on first paint.
export function PostHogProvider({
  initialConsent,
}: {
  initialConsent: ConsentRecord | null;
}) {
  const pathname = usePathname();
  // A tracker-free page (lib/ad-pixels.ts): the admin panel or /unsubscribe,
  // or any page of a document born on one.
  const trackerFree = useTrackerFree(pathname);
  const { isSignedIn, userId } = useAuth();

  const [enabled, setEnabled] = useState(initialConsent?.marketing === true);
  const [ready, setReady] = useState(false);
  const consentRef = useRef(initialConsent?.marketing === true);
  const initializedRef = useRef(false);
  const lastPathRef = useRef<string | null>(null);
  const identifiedRef = useRef<string | null>(null);

  // React to a consent decision after load — no reload needed.
  useEffect(() => {
    const onChange = (e: Event) => {
      const detail = (e as CustomEvent<{ marketing?: boolean }>).detail;
      const marketing =
        detail?.marketing ?? readConsentFromDocument()?.marketing === true;
      consentRef.current = marketing;
      if (marketing) {
        // Resume if revoked earlier this session (no-op before init).
        window.posthog?.opt_in_capturing();
        setEnabled(true);
      } else {
        // Withdrawn after load: stop capturing + drop the identified person.
        // setEnabled(false) keeps state truthful and prevents a re-init without
        // consent if the component ever remounts. We deliberately KEEP
        // initializedRef = true so a later re-grant resumes the already-loaded
        // SDK via opt_in_capturing() instead of re-running the dynamic import.
        window.posthog?.opt_out_capturing();
        window.posthog?.reset();
        setEnabled(false);
      }
    };
    window.addEventListener(CONSENT_CHANGED_EVENT, onChange);
    return () => window.removeEventListener(CONSENT_CHANGED_EVENT, onChange);
  }, []);

  // Initialize posthog-js exactly once, after consent. Dynamic import so the
  // SDK is never in the bundle for non-consenting visitors. posthog-js retains
  // its state across opt_out/opt_in, so we never re-init on a re-grant —
  // opt_in_capturing() resumes the already-loaded SDK (see consent handler).
  // Never on a tracker-free page (lib/ad-pixels.ts): the layout mounts no
  // PostHog on such a document, so this is a public document that navigated
  // into one before the SDK started — it starts on the way out (`trackerFree` is a
  // dependency for exactly that) — or a document born on one, which never
  // starts it.
  useEffect(() => {
    if (!enabled || trackerFree || initializedRef.current || !POSTHOG_KEY) return;
    initializedRef.current = true;
    void import("posthog-js")
      .then(({ default: posthog }) => {
        // Consent can be withdrawn while the chunk downloads, and the visitor
        // can navigate onto a tracker-free page. Either way DON'T initialize
        // at all (no cookies, replay, or beacons) and release the guard so a
        // later re-grant, or the way out, can initialize cleanly. init() runs
        // `loaded` synchronously, so neither $pageview site below ever fires
        // on a tracker-free page.
        if (!consentRef.current || isTrackerFreePath(window.location.pathname)) {
          initializedRef.current = false;
          return;
        }
        posthog.init(POSTHOG_KEY, {
          api_host: POSTHOG_HOST,
          ui_host: "https://eu.posthog.com",
          // "always" (not "identified_only") so PostHog writes the native
          // $initial_utm_* person props (via $set_once on the first event of an
          // anonymous lander) — the first-touch attribution our delayed-
          // conversion funnel needs for ad ROAS. identified_only never created
          // the profile pre-signup, so $initial_utm_* stayed permanently None.
          person_profiles: "always",
          autocapture: false,
          capture_pageview: false, // fired manually below for App-Router routes
          capture_pageleave: true,
          // The project has zero feature flags and surveys are off, yet /flags
          // would still go out on every identify()/reset() carrying distinct_id,
          // $anon_distinct_id and person properties (#295). NOT
          // advanced_disable_flags: that one also kills remote config, and with
          // it session replay + heatmaps.
          advanced_disable_feature_flags: true,
          enable_heatmaps: true,
          // Recording is ON (masked). false is posthog-js's default — stated
          // explicitly to document the deliberate choice (double-negative name).
          disable_session_recording: false,
          session_recording: { maskAllInputs: true, maskTextSelector: "*" },
          // Normalize the auto-captured UTM values before any event is sent, so
          // a stray char (e.g. a leaked ">" from a malformed ad link) or case
          // drift can't fragment a campaign. Mirrors the app's attribution
          // clean() + the PostHog funnel breakdown. Mutates ONLY the utm_*
          // values (never deletes reserved keys). First, though, anything a
          // tracker-free page produced is dropped (withoutTrackerFreeCapture
          // above).
          before_send: (captured) => {
            const event = captured && withoutTrackerFreeCapture(captured);
            if (!event) return null;
            const props = event.properties;
            if (props) {
              for (const k of ["utm_campaign", "utm_source", "utm_medium"]) {
                if (typeof props[k] === "string") {
                  // utm_source also gets platform-alias canonicalization
                  // (facebook/meta→fb, instagram→ig) to match the app's
                  // attribution columns; medium/campaign keep plain normalize.
                  const n =
                    k === "utm_source"
                      ? normalizeUtmSource(props[k])
                      : normalizeUtm(props[k]);
                  if (n) props[k] = n;
                }
              }
            }
            return event;
          },
          loaded: (ph) => {
            window.posthog = ph as unknown as Window["posthog"];
            window.__phReady = true;
            // Withdrawn during init's remote-config fetch: opt out (tears down
            // the cookies/replay init just established) and emit nothing.
            if (!consentRef.current) {
              ph.opt_out_capturing();
              return;
            }
            lastPathRef.current = window.location.pathname;
            for (const prop of RETIRED_SUPER_PROPS) ph.unregister(prop);
            ph.capture("$pageview");
            setReady(true);
            window.dispatchEvent(new Event(POSTHOG_READY_EVENT));
          },
        });
      })
      .catch(() => {
        // posthog-js failed to load (network/CDN block). Analytics is
        // best-effort — never fatal. Release the guard so a later enable
        // change can retry.
        initializedRef.current = false;
      });
  }, [enabled, trackerFree]);

  // Fire $pageview on client-side route changes. The loaded callback fires the
  // first one and records its path; we only fire for genuinely new paths after.
  // A tracker-free page is no page view (lib/ad-pixels.ts) — its path is
  // still recorded, so the way back out counts as a new page.
  useEffect(() => {
    if (!enabled || !ready || !consentRef.current) return;
    if (lastPathRef.current === pathname) return;
    lastPathRef.current = pathname;
    if (trackerFree) return;
    window.posthog?.capture("$pageview");
  }, [enabled, ready, pathname, trackerFree]);

  // Session replay is paused while a client-side navigation has the visitor on
  // a tracker-free page, and resumed on the way out (the layout mounts no
  // PostHog on such a document, so only a public document gets here). A
  // layout effect, not a plain one: it runs in the commit that puts that page
  // into the DOM, so the recorder is off before rrweb's MutationObserver hands
  // those nodes over. Resumed with NO argument — `true` or `{ sampling: true }`
  // would override the project's sampling and triggers; and under a withdrawn
  // consent the SDK stays opted out, so nothing records until a re-grant.
  const replayPausedRef = useRef(false);
  useLayoutEffect(() => {
    const ph = window.posthog;
    if (!ready || !ph) return;
    if (trackerFree && !replayPausedRef.current) {
      replayPausedRef.current = true;
      ph.stopSessionRecording();
    } else if (!trackerFree && replayPausedRef.current) {
      replayPausedRef.current = false;
      ph.startSessionRecording();
    }
  }, [ready, trackerFree]);

  // Stitch the anonymous person to the Clerk user once known; reset on sign-out.
  // The Clerk id and nothing else (#466): no email or other person property
  // goes to PostHog — the privacy rule is ids, statuses and durations only,
  // and the funnel needs nothing more to join the browser to the account.
  useEffect(() => {
    if (!enabled || !ready || !consentRef.current) return;
    if (isSignedIn && userId) {
      if (identifiedRef.current === userId) return;
      identifiedRef.current = userId;
      window.posthog?.identify(userId);
    } else if (isSignedIn === false && identifiedRef.current) {
      identifiedRef.current = null;
      window.posthog?.reset();
    }
  }, [enabled, ready, isSignedIn, userId]);

  return null;
}
