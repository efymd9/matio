import { auth } from "@clerk/nextjs/server";
import { and, eq, isNull } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { db } from "@/db";
import { episodes, seasons, shows } from "@/db/schema";
import type { PlaybackMode, PlaybackTokenResponse } from "@/lib/api/types";
import {
  apiError,
  apiOk,
  appPaymentsEnabled,
  readDeviceId,
  resolveSignupGate,
} from "@/lib/api/v1";
import {
  getOrderedReadyEpisodeIds,
  resolveEffectiveTier,
} from "@/lib/episode-access";
import { signMuxPlaybackToken, signMuxStoryboardToken } from "@/lib/mux-token";
import { activeSubscriptionTier } from "@/lib/subscription-access";
import {
  type PlaybackQuality,
  playbackQualityForTier,
} from "@/lib/subscription-tiers";
import { EMPTY_ATTRIBUTION } from "@/lib/attribution";
import {
  TrialRateLimitError,
  findTrialSession,
  getClientIp,
  hashClientIp,
  mintTrialSession,
  stampSignupWall,
} from "@/lib/trial";

// POST /api/v1/playback-token — the app's playback gate and the ONLY place a
// Mux JWT is minted for it.
//
// Native twin of app/api/playback-token/route.ts. Three deliberate differences,
// all forced by there being no browser:
//
//  1. POST, not GET. It has side effects (trial-row minting, wall stamping) and
//     must never be cached by an intermediary.
//  2. The anonymous identity is the DEVICE ID header, not the trial_session
//     cookie — proxy.ts skips /api for cookie minting, and a native client has
//     no cookie jar. The device UUID takes the session-token slot in
//     trial_sessions, giving the app the same per-(identity, show) rows.
//  3. The signup gate is POSITIONAL and softer than the web's hard
//     REQUIRE_SIGNUP wall — see lib/api/v1.ts:resolveSignupGate.
//
// Auth: proxy.ts's matcher already covers /(api|trpc)(.*), so clerkMiddleware
// runs here and auth() resolves an `Authorization: Bearer <session token>`
// from @clerk/expo with no extra wiring.

export const runtime = "nodejs";

const SUBSCRIBER_TTL = 60 * 60; // 1h, matching the web

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Same structured, greppable shape as the web route so both surfaces are
// queryable together in Vercel runtime logs.
function logToken(fields: {
  result: number;
  mode: PlaybackMode | "none";
  showId?: string;
  episodeId?: string | null;
}) {
  console.info(`[v1/playback-token] ${JSON.stringify(fields)}`);
}

export async function POST(req: NextRequest) {
  const body: unknown = await req.json().catch(() => null);
  const episodeId =
    typeof body === "object" && body !== null && "episodeId" in body
      ? (body as { episodeId?: unknown }).episodeId
      : undefined;

  if (typeof episodeId !== "string" || !UUID_RE.test(episodeId)) {
    logToken({ result: 400, mode: "none" });
    return apiError("bad_request", "A valid episodeId is required.");
  }

  const deviceId = readDeviceId(req);

  // Same belt-and-braces gate as the web route: the episode must be ready and
  // its show published and not soft-deleted. Without this, a leaked draft
  // episode id would mint a playable token for unreleased content.
  const [row] = await db
    .select({
      playbackId: episodes.muxPlaybackId,
      showId: seasons.showId,
      access: episodes.access,
    })
    .from(episodes)
    .innerJoin(seasons, eq(episodes.seasonId, seasons.id))
    .innerJoin(shows, eq(seasons.showId, shows.id))
    .where(
      and(
        eq(episodes.id, episodeId),
        eq(episodes.status, "ready"),
        eq(shows.status, "published"),
        isNull(shows.deletedAt),
      ),
    )
    .limit(1);

  if (!row || !row.playbackId) {
    logToken({ result: 404, mode: "none", episodeId });
    return apiError("not_found", "Episode not found or not ready.");
  }

  const playbackId = row.playbackId;
  // `quality` is the HD cap unless a Premium / Superfan subscriber's tier
  // lifts it (#537) — the same rule as the web route.
  const ok = (mode: PlaybackMode, ttl: number, quality: PlaybackQuality = "hd") => {
    logToken({ result: 200, mode, showId: row.showId, episodeId });
    const payload: PlaybackTokenResponse = {
      playbackId,
      token: signMuxPlaybackToken(playbackId, ttl, { quality }),
      // The app's scrub-preview frames (#375): audience `s`, the same ttl.
      storyboardToken: signMuxStoryboardToken(playbackId, ttl),
      expiresIn: ttl,
      mode,
    };
    return apiOk(payload);
  };

  // --- subscriber -------------------------------------------------------
  // activeSubscriptionTier() carries both the access-granting status set and
  // the current_period_end check (the row hasActiveSubscription() finds);
  // never re-derive either here. Its tier sets the quality cap (#537).
  const { userId } = await auth();
  const tier = userId ? await activeSubscriptionTier(userId) : null;
  if (tier) {
    return ok("subscriber", SUBSCRIBER_TTL, playbackQualityForTier(tier));
  }

  // --- effective tier ---------------------------------------------------
  // The app sees payments: the episode's own tier through the web's rule —
  // an anonymous device meets a subscriber episode as `member`, i.e. the
  // sign-up ask (#462), exactly what the app locks up front
  // (isEpisodeLockedForApp).
  // The app sees none (free mode, or a paid site under APP_FREE_WITH_ACCOUNT=1
  // — #476): signed-in viewers take the member path; anonymous viewers are
  // free UNLESS the positional signup gate puts this episode out of reach
  // (under the lever it does by default, from episode 1).
  const gate = resolveSignupGate();
  let access = row.access;

  if (appPaymentsEnabled()) {
    access = resolveEffectiveTier(row.access, {
      paymentsOn: true,
      signupGate: false,
      signedIn: Boolean(userId),
    });
  } else {
    if (userId) {
      access = "member";
    } else if (gate.mode === "after_episodes") {
      // One extra query, only on the anonymous gated path. Position is the
      // index in the show's ready ordering — the same ordering the web funnel
      // counts depth by, so "episode 2" means the same thing on both.
      const ordered = await getOrderedReadyEpisodeIds(row.showId);
      const position = ordered.indexOf(episodeId) + 1;
      access = position > 0 && position <= gate.episodes ? "free" : "member";
    } else {
      access = "free";
    }
  }

  // --- free -------------------------------------------------------------
  if (access === "free") {
    // Funnel tracking, STRICTLY best-effort: a rate limit or DB hiccup
    // degrades measurement, never playback — free content must not 429.
    // Without a device id there is simply nothing to key a row on.
    if (deviceId) {
      try {
        const existing = await findTrialSession(deviceId, row.showId);
        if (!existing) {
          await mintTrialSession({
            sessionToken: deviceId,
            showId: row.showId,
            ipHash: hashClientIp(getClientIp(req)),
            // A device row — never linked to an account by the web's IP
            // fallback (#349).
            client: "app",
            // No UTM cookies exist for a native client; install attribution is
            // a separate, coarser system (see docs/mobile-app-plan.md §10).
            attribution: { first: EMPTY_ATTRIBUTION, last: EMPTY_ATTRIBUTION },
            kind: "episodes",
          });
        }
      } catch (err) {
        // Ids only: the driver's message quotes the failed statement WITH
        // its params — this device's id and the IP hash (#305).
        if (!(err instanceof TrialRateLimitError)) {
          console.warn(
            `[v1/playback-token] free tracking skipped ${JSON.stringify({
              showId: row.showId,
              episodeId,
            })}`,
          );
        }
      }
    }
    return ok("free", SUBSCRIBER_TTL);
  }

  // --- member -----------------------------------------------------------
  if (access === "member") {
    if (userId) return ok("member", SUBSCRIBER_TTL);

    // Anonymous at the wall. Stamp the funnel timestamp on this device's row
    // when one exists; analytics-only, never blocks the response.
    if (deviceId) {
      try {
        await stampSignupWall(deviceId, row.showId);
      } catch {
        // Ids only, same reason as the free-tracking catch above.
        console.warn(
          `[v1/playback-token] signup-wall stamp skipped ${JSON.stringify({
            showId: row.showId,
            episodeId,
          })}`,
        );
      }
    }
    logToken({ result: 403, mode: "free", showId: row.showId, episodeId });
    return apiError("forbidden", "Sign up to keep watching.", {
      reason: "signup_required",
    });
  }

  // --- subscriber-tier episode, requester isn't one ----------------------
  // The app sees payments, signed in only (an anonymous device took the
  // member branch above; with no payments in the app's view `access` never
  // stays "subscriber"). Every show
  // answers the same, all-subscriber ones included: the legacy 60-second
  // preview that used to follow here is gone (#462), so no request through
  // here mints a kind='preview' row. The app renders this 403 as its
  // «Subscribers only» page (#316) — it sells nothing (App Store 3.1.1).
  logToken({ result: 403, mode: "member", showId: row.showId, episodeId });
  return apiError("forbidden", "Subscribe to watch.", {
    reason: "subscribe_required",
  });
}
