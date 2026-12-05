"use client";

import { usePathname } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useAuth } from "@clerk/nextjs";
import type { CaptureResult } from "posthog-js";
import { isAdminPath } from "@/lib/ad-pixels";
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
import { normalizeUtm, normalizeUtmSource } from "@/lib/utm";

// The `locale` / `locale_source` super-properties this loader registered
// while the site spoke two languages. The site is English-only since #445,
// so they are no longer sent — and posthog-js PERSISTS super-properties in
// its own storage, so a returning visitor's browser would keep stamping a
// stale `locale: "es"` on every event. Dropped on load.
const RETIRED_SUPER_PROPS = ["locale", "locale_source"] as const;

// Is this absolute href (`$current_url`, a heatmap key) an admin screen? A
// value that does not parse is not one.
function isAdminUrl(url: unknown): boolean {
  if (typeof url !== "string") return false;
  try {
    return isAdminPath(new URL(url).pathname);
  } catch {
    return false;
  }
}

// Nothing an admin screen produces leaves the browser (lib/ad-pixels.ts). The
// layout mounts no PostHog on an admin document, so this matters only after a
// client-side navigation into /admin from a public one: an event captured
// there is dropped ($pageleave, $$heatmap, whatever a component fires), and
// heatmap points buffered there but flushed later, from a public page, lose
// their admin entries. `$snapshot` passes — dropping part of a recording
// corrupts the rest of it; replay is paused instead (the layout effect in the
// provider).
function withoutAdminCapture(event: CaptureResult): CaptureResult | null {
  if (event.event === "$snapshot") return event;
  const props = event.properties;
  if (isAdminUrl(props?.$current_url)) return null;
  const heatmap: unknown = props?.$heatmap_data;
  if (heatmap && typeof heatmap === "object") {
    const points = heatmap as Record<string, unknown>;
    for (const url of Object.keys(points)) {
      if (isAdminUrl(url)) delete points[url];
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
  const onAdmin = isAdminPath(pathname);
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
  // Never on an admin screen (lib/ad-pixels.ts): the layout mounts no PostHog
  // on an admin document, so this is a public document that navigated into
  // /admin before the SDK started — it starts on the way out (`onAdmin` is a
  // dependency for exactly that).
  useEffect(() => {
    if (!enabled || onAdmin || initializedRef.current || !POSTHOG_KEY) return;
    initializedRef.current = true;
    void import("posthog-js")
      .then(({ default: posthog }) => {
        // Consent can be withdrawn while the chunk downloads, and the visitor
        // can navigate into /admin. Either way DON'T initialize at all (no
        // cookies, replay, or beacons) and release the guard so a later
        // re-grant, or the way out of /admin, can initialize cleanly. init()
        // runs `loaded` synchronously, so neither $pageview site below ever
        // fires on an admin screen.
        if (!consentRef.current || isAdminPath(window.location.pathname)) {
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
          // values (never deletes reserved keys). First, though, anything an
          // admin screen produced is dropped (withoutAdminCapture above).
          before_send: (captured) => {
            const event = captured && withoutAdminCapture(captured);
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
  }, [enabled, onAdmin]);

  // Fire $pageview on client-side route changes. The loaded callback fires the
  // first one and records its path; we only fire for genuinely new paths after.
  // An admin screen is no page view (lib/ad-pixels.ts) — its path is still
  // recorded, so the way back out counts as a new page.
  useEffect(() => {
    if (!enabled || !ready || !consentRef.current) return;
    if (lastPathRef.current === pathname) return;
    lastPathRef.current = pathname;
    if (onAdmin) return;
    window.posthog?.capture("$pageview");
  }, [enabled, ready, pathname, onAdmin]);

  // Session replay is paused while a client-side navigation has the visitor on
  // an admin screen, and resumed on the way out (the layout mounts no PostHog
  // on an admin document, so only a public document gets here). A layout
  // effect, not a plain one: it runs in the commit that puts the admin screen
  // into the DOM, so the recorder is off before rrweb's MutationObserver hands
  // those nodes over. Resumed with NO argument — `true` or `{ sampling: true }`
  // would override the project's sampling and triggers; and under a withdrawn
  // consent the SDK stays opted out, so nothing records until a re-grant.
  const replayPausedRef = useRef(false);
  useLayoutEffect(() => {
    const ph = window.posthog;
    if (!ready || !ph) return;
    if (onAdmin && !replayPausedRef.current) {
      replayPausedRef.current = true;
      ph.stopSessionRecording();
    } else if (!onAdmin && replayPausedRef.current) {
      replayPausedRef.current = false;
      ph.startSessionRecording();
    }
  }, [ready, onAdmin]);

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
