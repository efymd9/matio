import { createRequire } from "node:module";
import path from "node:path";
import { format, inspect } from "node:util";

import type * as SentrySdk from "@sentry/nextjs";
import { getTableName } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import { NextRequest } from "next/server";
import Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { sentryPrivacyOptions, type SentryEventLike } from "./observability";

// `withStaticSpan` stand-in (the SDK's only marks the callback for the static
// lifecycle); the scrub itself is what this audit reads.
const asIs = <T,>(callback: T): T => callback;

// ТЕСТ-АУДИТ ЛОГОВ.
//
// The privacy rule in CLAUDE.md ("user data never reaches logs, the error
// tracker or analytics — only ids, statuses and durations") is a sentence
// somebody has to remember. This file is the machine that remembers it: it
// seeds recognisable user text into the paths that report failures and asserts
// the text does not come out the other end.
//
// It is meant to GROW. A new server path that logs, or a new field on the
// Sentry payload, gets a case here in the same PR — that is the deal recorded
// in CLAUDE.md.

// Markers are deliberately unmistakable and obviously fake (a real-looking
// secret here would be flagged by the nightly gitleaks scan).
const MARKER_EMAIL = "leak.marker@example.invalid";
const MARKER_NAME = "Leak Marker";
const MARKER_SECRET = "dummy-db-password";
const MARKER_DATABASE_URL = `postgres://matio:${MARKER_SECRET}@db.example.invalid/matio`;
// Free text a fan wrote (the /ideas story, #297) — the one marker that is
// not an identifier but a person's own words.
const MARKER_STORY = "Storymarker: the banished postman delivers his last letter";
// The anonymous identity (the app's device UUID, the web's trial cookie) and the
// HMAC of the viewer's IP — what a failed trial_sessions statement binds, and
// so what Drizzle's error quotes after `params:` (#305, #326).
const MARKER_IDENTITY = "1eaf0000-dead-4bee-8f00-00000000beef";
const MARKER_IP_HASH = "dummy-ip-hash-leak-marker";

const {
  execute,
  select,
  update,
  del,
  insert,
  batchSend,
  clerkVerify,
  stripeUpdate,
  stripeRetrieve,
  stripeSearch,
  scheduleRelease,
  stripeSessionList,
  stripeSessionExpire,
  stripeSessionCreate,
  billingPortalCreate,
  erasedCustomer,
  sentryMessage,
  sentryException,
} = vi.hoisted(() => ({
  execute: vi.fn(),
  select: vi.fn(),
  update: vi.fn(),
  del: vi.fn(),
  insert: vi.fn(),
  batchSend: vi.fn(),
  clerkVerify: vi.fn(),
  stripeUpdate: vi.fn(),
  stripeRetrieve: vi.fn(),
  stripeSearch: vi.fn(),
  scheduleRelease: vi.fn(),
  stripeSessionList: vi.fn(),
  stripeSessionExpire: vi.fn(),
  stripeSessionCreate: vi.fn(),
  billingPortalCreate: vi.fn(),
  erasedCustomer: vi.fn(),
  sentryMessage: vi.fn(),
  sentryException: vi.fn(),
}));
vi.mock("@/db", () => {
  // `transaction` runs its callback on the same mocks (the Mux webhook's
  // first-video ready writes its release stamp inside one, #542).
  const db: Record<string, unknown> = { execute, select, update, delete: del, insert };
  db.transaction = async (fn: (tx: unknown) => Promise<unknown>) => fn(db);
  return { db };
});
vi.mock("server-only", () => ({}));
// Sentry is the second sink these paths report to (the Clerk erasure and the
// retention cron both send a message with tags; the #350 failure paths send
// the error itself). Spied so the audit can read what would leave the
// process — the scrubbers in lib/observability.ts are exercised separately
// above; here the question is what the CALL carries.
vi.mock("@sentry/nextjs", () => ({
  captureMessage: sentryMessage,
  captureException: sentryException,
}));

// The erasure handler's two outbound calls (cancel the live subscription at
// Stripe; find every customer for the address, #223) are spies so their
// failure text and their answers can be seeded with a marker.
vi.mock("@/lib/stripe", () => ({
  getStripe: () => ({
    subscriptions: {
      update: stripeUpdate,
      // The erasure's check of a row stored as canceled (`unpaid` at Stripe).
      retrieve: stripeRetrieve,
      list: async () => ({ data: [] }),
    },
    // The erasure's release of a pending plan change (#537) — a spy, so its
    // failure text can carry a marker.
    subscriptionSchedules: { release: scheduleRelease },
    // The checkout session builder's calls (#214): inert, so the audit case
    // reaches the CAPI identity capture it exists to watch. The one-open-
    // session sweep that follows every create (#217) is spied, so its failure
    // text can be seeded with a marker. `search` is the erasure's customer
    // lookup by address (#223) — a spy for the same reason.
    customers: {
      create: async () => ({ id: "cus_dummy" }),
      search: stripeSearch,
      retrieve: guestClaimAudit.customerRetrieve,
    },
    // The Stripe webhook route's signature check (#385 drives the real route).
    webhooks: { constructEvent: guestClaimAudit.constructEvent },
    // /api/billing-portal's session (#515 №100) — a spy, so its refusal can
    // carry a marker.
    billingPortal: { sessions: { create: billingPortalCreate } },
    checkout: {
      sessions: {
        // A spy (#537): the tier drift check reads the created session's
        // subtotal, so a case can hand it one next to a marker.
        create: stripeSessionCreate,
        list: stripeSessionList,
        expire: stripeSessionExpire,
        retrieve: async (id: string) => ({ id, status: "open" }),
      },
    },
  }),
}));
// The Stripe mirror's guest branch: the tombstone answer is the switch under
// audit; the claim itself must never be reached from a tombstoned customer.
vi.mock("@/lib/guest-checkout", () => ({
  isGuestSubscription: (sub: { metadata?: Record<string, string> }) =>
    (sub.metadata ?? {}).guest === "1",
  isErasedCustomer: erasedCustomer,
  // Refuses by default (the erased-customer case: it must never run); the #385
  // cases point the spy at the real claim.
  claimGuestCheckout: guestClaimAudit.claim,
  // The guest checkout builder's constants (#224 cases) — the real values.
  CHECKOUT_CLAIM_COOKIE: "checkout_claim",
  GUEST_METADATA_KEYS: {
    guest: "guest",
    claimToken: "claim_token",
    trialToken: "trial_token",
  },
}));

// The Clerk webhook's signature check is exercised in its own suite
// (app/api/webhooks/clerk/route.test.ts); here the event is handed over
// verified so the audit sees only what the handler itself logs.
vi.mock("@clerk/nextjs/webhooks", () => ({ verifyWebhook: clerkVerify }));
// The app's progress route resolves the caller through Clerk; a fixed user
// keeps the audit on the path that actually reaches the database.
// The guest checkout cases (#224) need an ANONYMOUS caller — a signed-in one
// is bounced to the auth flow before anything is logged.
// The app's «Delete account» (#309) deletes the account at Clerk after the
// erasure — a spy, so its refusal can be seeded with a marker.
// The users mirror (#380) asks Clerk about the row holding a new account's
// address — a spy, so its answers and refusals can carry a marker.
const accountAudit = vi.hoisted(() => ({
  clerkDelete: vi.fn(),
  clerkGetUser: vi.fn(),
}));
// The guest claim cases (#385) run the REAL claimGuestCheckout, which looks the
// buyer up at Clerk (getUserList / createUser) and, from the webhook, reads the
// address off the Stripe customer (customers.retrieve) — spies, so the address
// can be seeded where the vendors really answer with it.
const guestClaimAudit = vi.hoisted(() => {
  const refuse = async (): Promise<unknown> => {
    throw new Error("claim must not run for an erased customer");
  };
  return {
    claim: vi.fn<(...args: unknown[]) => Promise<unknown>>(refuse),
    getUserList: vi.fn(),
    createUser: vi.fn(),
    customerRetrieve: vi.fn(),
    constructEvent: vi.fn(),
  };
});
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({ userId: walletAudit.authUserId }),
  clerkClient: async () => ({
    users: {
      deleteUser: accountAudit.clerkDelete,
      getUser: accountAudit.clerkGetUser,
      getUserList: guestClaimAudit.getUserList,
      createUser: guestClaimAudit.createUser,
    },
  }),
}));
// The guest action's per-IP brake is not the thing under audit; inert. The
// signed-in builders' per-account brake (#227) is a spy: one case flips it to
// watch the line the refusal logs.
vi.mock("@/lib/checkout-rate-limit", () => ({
  guestCheckoutRateLimited: async () => false,
  checkoutRateLimited: walletAudit.rateLimited,
  AUTH_CHECKOUT_RATELIMIT_PER_HOUR: 10,
}));

// The reminder dispatch path pulls in auth, Next's cache and the Resend SDK —
// none of which is the thing under audit. Everything except the action's own
// logging is stubbed to inert values.
vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  // The admin panel's own actions (#512 cases below) also import these;
  // lib/catalog.ts wraps its query in unstable_cache at module load.
  revalidateTag: vi.fn(),
  refresh: vi.fn(),
  unstable_cache: <T,>(fn: T): T => fn,
}));
// Mux, as the admin's upload actions reach it: spies, so a refusal can be
// seeded with a marker the way a vendor error echoes the request.
// The asset webhook (#542) reaches it too: `unwrap` hands back the event the
// case seeds, and the asset's own GET is a spy whose failure can echo text.
const muxAudit = vi.hoisted(() => ({
  create: vi.fn(),
  retrieve: vi.fn(),
  assetRetrieve: vi.fn(),
  event: null as unknown,
}));
vi.mock("@/lib/mux", () => ({
  getMux: () => ({
    video: {
      uploads: { create: muxAudit.create, retrieve: muxAudit.retrieve },
      assets: { retrieve: muxAudit.assetRetrieve },
    },
    webhooks: { unwrap: async () => muxAudit.event },
  }),
}));
vi.mock("@/lib/admin", () => ({
  requireAdmin: async () => ({ id: "admin_1" }),
  // The checkout builder's signed-in user — the address it carries is exactly
  // what the audit case must keep out of the log.
  getOrSyncCurrentUser: async () => ({
    id: "user_1",
    email: MARKER_EMAIL,
    stripeCustomerId: "cus_dummy",
  }),
}));
vi.mock("@/lib/resend", () => ({
  resendConfigured: () => true,
  getResend: () => ({ batch: { send: batchSend } }),
  emailFrom: () => "Matio <updates@example.invalid>",
  emailReplyTo: () => "contact@example.invalid",
}));
// Partial: the unsubscribe route and the confirm action (#350 cases) run the
// real token check and the real unsubscribeEmail against the mocked db.
vi.mock("@/lib/email-unsubscribe", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email-unsubscribe")>()),
  unsubscribeUrls: () => ({
    page: "https://matio.tv/unsubscribe?token=dummy",
    oneClick: "https://matio.tv/api/email/unsubscribe?token=dummy",
  }),
}));
vi.mock("@/lib/reminder-email", () => ({
  renderShowReminderEmail: () => ({ subject: "s", html: "<p>s</p>", text: "s" }),
}));
vi.mock("@/lib/mux-token", () => ({
  muxThumbnailUrl: () => "https://image.mux.com/dummy/thumbnail.jpg",
  // The playback-token routes (#305) sign on every success; the JWT is not
  // under audit. Nor is the app route's storyboard token (#375), which logs
  // nothing of its own.
  signMuxPlaybackToken: () => "dummy-playback-jwt",
  signMuxStoryboardToken: () => "dummy-storyboard-jwt",
}));

// The playback-token routes' best-effort funnel writes (#305): the trial
// helpers are spies so a case can make them fail the way the driver does —
// with the statement and its params, the anonymous identity among them. They
// DELEGATE to the real functions by default, so nothing else in this file
// sees a difference. `trialCookie` is the web viewer's trial_session cookie.
const tokenAudit = vi.hoisted(() => {
  const real: Record<string, (...args: unknown[]) => unknown> = {};
  return {
    real,
    find: vi.fn((...args: unknown[]) => real.findTrialSession(...args)),
    mint: vi.fn((...args: unknown[]) => real.mintTrialSession(...args)),
    stamp: vi.fn((...args: unknown[]) => real.stampSignupWall(...args)),
    trialCookie: "",
  };
});
vi.mock("@/lib/trial", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/trial")>();
  tokenAudit.real.findTrialSession = actual.findTrialSession as (...args: unknown[]) => unknown;
  tokenAudit.real.mintTrialSession = actual.mintTrialSession as (...args: unknown[]) => unknown;
  tokenAudit.real.stampSignupWall = actual.stampSignupWall as (...args: unknown[]) => unknown;
  return {
    ...actual,
    findTrialSession: tokenAudit.find,
    mintTrialSession: tokenAudit.mint,
    stampSignupWall: tokenAudit.stamp,
  };
});

// The paywall wallet's confirm-time reporting (#214): the CAPI identity
// capture, the Meta call and PostHog are the vendor steps that can fail with a
// message quoting what was sent. Partial mocks — everything else in these
// modules (the #165 scrub keys the mirror case relies on) stays real.
// The spies DELEGATE to the real functions by default: every other case in
// this file (the Stripe mirror, the #165 scrub) must keep running the real
// Meta/PostHog code it always exercised. Only the wallet cases override them,
// one call at a time.
const walletAudit = vi.hoisted(() => {
  const real: Record<string, (...args: unknown[]) => unknown> = {};
  return {
    real,
    capiRead: vi.fn((...args: unknown[]) => real.readCapiIdentity(...args)),
    capiSend: vi.fn((...args: unknown[]) => real.sendCapiEvents(...args)),
    posthogCapture: vi.fn((...args: unknown[]) =>
      real.captureServerEvent(...args),
    ),
    consent: "",
    // The per-account checkout brake (#227) — allows unless a case says so.
    rateLimited: vi.fn(async () => false),
    // Who Clerk says is calling (every case but the guest ones: a user).
    authUserId: "user_1" as string | null,
    // The guest buyer's checkout_claim cookie (#224 cases) — a value the
    // audit can look for in the log, because it must never be there.
    claimCookie: "",
  };
});
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "user-agent": "Mozilla/5.0 Safari" }),
  cookies: async () => ({
    // The guest builder (re)writes the claim cookie; the write is not under
    // audit.
    set: () => undefined,
    get: (name: string) => {
      if (name === "checkout_claim" && walletAudit.claimCookie) {
        return { value: walletAudit.claimCookie };
      }
      if (name === "cookie_consent" && walletAudit.consent) {
        return { value: walletAudit.consent };
      }
      if (name === "trial_session" && tokenAudit.trialCookie) {
        return { value: tokenAudit.trialCookie };
      }
      return undefined;
    },
  }),
}));
vi.mock("@/lib/capi-identity", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/capi-identity")>();
  walletAudit.real.readCapiIdentity = actual.readCapiIdentity as (...args: unknown[]) => unknown;
  return { ...actual, readCapiIdentity: walletAudit.capiRead };
});
vi.mock("@/lib/meta-capi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/meta-capi")>();
  walletAudit.real.sendCapiEvents = actual.sendCapiEvents as (...args: unknown[]) => unknown;
  return { ...actual, sendCapiEvents: walletAudit.capiSend };
});
vi.mock("@/lib/posthog-server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/posthog-server")>();
  walletAudit.real.captureServerEvent = actual.captureServerEvent as (...args: unknown[]) => unknown;
  return { ...actual, captureServerEvent: walletAudit.posthogCapture };
});

// No watch-flow target for the builder case: the audit is about the log line,
// not about resolving a show from the database.
vi.mock("@/lib/checkout-target", () => ({
  resolveCheckoutTarget: async () => ({
    showSlug: null,
    episodeId: null,
    resume: null,
  }),
  buildWatchPath: () => null,
}));

import { sendShowReminders } from "@/app/admin/reminder-actions";
import { GET as retentionCron } from "@/app/api/cron/retention/route";
import { GET as readyz } from "@/app/api/readyz/route";
import { POST as clerkWebhook } from "@/app/api/webhooks/clerk/route";
import { POST as stripeWebhook } from "@/app/api/webhooks/stripe/route";
import { POST as muxWebhook } from "@/app/api/webhooks/mux/route";
import { GET as billingPortalRoute } from "@/app/api/billing-portal/route";
import { POST as deleteAccount } from "@/app/api/v1/account/delete/route";
import { POST as saveProgress } from "@/app/api/v1/progress/route";
import { POST as saveSegments } from "@/app/api/v1/watch-segments/route";
import { POST as appPlaybackToken } from "@/app/api/v1/playback-token/route";
import { GET as webPlaybackToken } from "@/app/api/playback-token/route";
import {
  eraseUser,
  previewErasure,
  summarizeErasePreview,
  summarizeEraseResult,
} from "@/lib/erase-user";
import { stripeEvents } from "@/db/schema";
import { mirrorSubscription } from "@/lib/subscription-mirror";
import { assembleUserExport, summarizeExport } from "@/lib/user-export";
import {
  runEraseEmail,
  runExportEmail,
  type AddressDb,
} from "@/lib/address-requests";
import {
  createAuthCheckoutSession,
  reportWalletCheckoutStarted,
} from "@/app/subscribe/actions";
import { createGuestCheckoutSession } from "@/app/subscribe/guest-actions";
import { CheckoutRateLimitedError } from "@/lib/checkout-session";
import { CONSENT_VERSION, serializeConsent } from "@/lib/cookie-consent";
import { submitIdea } from "@/app/(public)/ideas/actions";
import type { IdeaSubmissionInput } from "@/lib/idea-submission";
import { submitJobApplication } from "@/app/(public)/careers/actions";
import { deleteJobApplication } from "@/app/admin/careers/actions";
import { deleteIdeaSubmission } from "@/app/admin/ideas/actions";
import {
  createMuxUpload,
  discardPendingVersion,
  markEpisodeReprocessing,
  reconcilePendingVersion,
  updateCastCharacter,
  updateEpisodeAccess,
} from "@/app/admin/actions";
import type { JobApplicationInput } from "@/lib/job-application";

/**
 * An Error the way Node's console prints it: the stack, every own enumerable
 * property (a StripeError's `raw` / `headers` / `requestId`, a driver error's
 * query parameters …) and the whole `cause` chain. A `message + stack`
 * rendering would miss exactly the properties vendors hang request data on.
 * Unlimited depth — stricter than the console's default of 2, on purpose.
 */
function renderError(error: Error): string {
  return inspect(error, { depth: Infinity, breakLength: Infinity });
}

/** Render a console argument the way a log aggregator would see it. */
function render(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Error) return renderError(value);
  try {
    return (
      JSON.stringify(value, (_key, item) =>
        item instanceof Error ? renderError(item) : item,
      ) ?? String(value)
    );
  } catch {
    return String(value);
  }
}

/** Capture everything the code under test writes to any console channel. */
function captureConsole() {
  const lines: string[] = [];
  const methods = ["log", "info", "warn", "error", "debug"] as const;
  for (const method of methods) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      lines.push(args.map(render).join(" "));
    });
  }
  return () => lines.join("\n");
}

beforeEach(() => {
  execute.mockReset();
  select.mockReset();
  update.mockReset();
  del.mockReset();
  insert.mockReset();
  stripeUpdate.mockReset();
  batchSend.mockReset();
  clerkVerify.mockReset();
  stripeUpdate.mockReset().mockResolvedValue({ id: "sub_dummy" });
  stripeRetrieve.mockReset().mockResolvedValue({ status: "canceled" });
  scheduleRelease.mockReset();
  stripeSearch.mockReset().mockResolvedValue({ data: [], has_more: false });
  stripeSessionList.mockReset().mockResolvedValue({ data: [] });
  stripeSessionExpire.mockReset().mockResolvedValue({ id: "cs_test_dummy" });
  stripeSessionCreate.mockReset().mockResolvedValue({
    id: "cs_test_dummy",
    client_secret: "cs_secret_dummy",
    url: "https://checkout.stripe.com/dummy",
  });
  billingPortalCreate.mockReset();
  erasedCustomer.mockReset().mockResolvedValue(false);
  // mockReset puts back the refusing implementation the claim spy was built with.
  guestClaimAudit.claim.mockReset();
  guestClaimAudit.getUserList.mockReset();
  guestClaimAudit.createUser.mockReset();
  guestClaimAudit.customerRetrieve.mockReset();
  guestClaimAudit.constructEvent.mockReset();
  sentryMessage.mockReset();
  sentryException.mockReset();
  walletAudit.authUserId = "user_1";
  walletAudit.claimCookie = "";
  // mockReset puts back the delegating implementation each spy was built with.
  tokenAudit.find.mockReset();
  tokenAudit.mint.mockReset();
  tokenAudit.stamp.mockReset();
  tokenAudit.trialCookie = "";
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("log audit · the detector itself", () => {
  it("sees a marker that really is written to the console", () => {
    // Without this case every assertion below could pass because the capture
    // is broken rather than because nothing leaked.
    const logged = captureConsole();

    console.error("seeded", { email: MARKER_EMAIL });

    expect(logged()).toContain(MARKER_EMAIL);
  });
});

describe("log audit · Sentry payloads", () => {
  function seededEvent(): SentryEventLike {
    return {
      message: `reminder dispatch failed for ${MARKER_EMAIL}`,
      transaction: `GET /unsubscribe?token=${MARKER_SECRET}`,
      request: {
        url: `https://matio.tv/unsubscribe?email=${MARKER_EMAIL}`,
        query_string: `email=${MARKER_EMAIL}`,
        cookies: { trial_session: MARKER_SECRET },
        headers: {
          Cookie: `__session=${MARKER_SECRET}`,
          Authorization: `Bearer ${MARKER_SECRET}`,
          "User-Agent": "Mozilla/5.0",
        },
        data: { email: MARKER_EMAIL, name: MARKER_NAME },
      },
      user: { id: "user_1", email: MARKER_EMAIL, username: MARKER_NAME } as {
        id?: string;
      },
      breadcrumbs: [
        { category: "console", message: `subscriber ${MARKER_EMAIL}` },
        { category: "fetch", data: { url: `/api/t?email=${MARKER_EMAIL}` } },
      ],
      exception: { values: [{ value: `no row for ${MARKER_EMAIL}` }] },
      // @sentry/nextjs 11 (#390) records the request on the spans too, as
      // OpenTelemetry attributes: one per header, the body, the client's IP —
      // and the scope user's username as `user.name` (#438).
      contexts: {
        trace: {
          data: {
            "url.query": `email=${MARKER_EMAIL}`,
            "http.request.header.cookie": [`__session=${MARKER_SECRET}`],
            "http.request.header.authorization": [`Bearer ${MARKER_SECRET}`],
            "http.request.body.data": JSON.stringify({ name: MARKER_NAME }),
            "user.name": MARKER_NAME,
          },
        },
      },
      spans: [
        { data: { "http.request.header.x-matio-device-id": [MARKER_SECRET] } },
      ],
    };
  }

  it("carries every marker before scrubbing", () => {
    // The fixture has to be dirty, or the next test proves nothing.
    const raw = JSON.stringify(seededEvent());

    for (const marker of [MARKER_EMAIL, MARKER_NAME, MARKER_SECRET]) {
      expect(raw).toContain(marker);
    }
  });

  it("lets none of them through beforeSend", () => {
    const scrubbed = JSON.stringify(sentryPrivacyOptions(asIs).beforeSend(seededEvent()));

    for (const marker of [MARKER_EMAIL, MARKER_NAME, MARKER_SECRET]) {
      expect(scrubbed).not.toContain(marker);
    }
  });

  it("lets none of them through beforeSendTransaction", () => {
    const scrubbed = JSON.stringify(
      sentryPrivacyOptions(asIs).beforeSendTransaction(seededEvent()),
    );

    for (const marker of [MARKER_EMAIL, MARKER_NAME, MARKER_SECRET]) {
      expect(scrubbed).not.toContain(marker);
    }
  });

  // #326: an error a route does not catch reaches Sentry through
  // `onRequestError`, and a DrizzleQueryError's message is the statement AND
  // its params (`Failed query: <sql>\nparams: <params>` — drizzle-orm
  // errors.js), which is where the trial cookie / device id and the IP hash
  // of a failed trial_sessions write sit. The class is irrelevant: the text is
  // cut wherever it travels.
  const SQL = 'select "id" from "trial_sessions" where "session_token" = $1';
  const DRIZZLE_TEXT = `Failed query: ${SQL}\nparams: ${MARKER_IDENTITY},show_1,${MARKER_IP_HASH}`;
  const QUOTED = [MARKER_IDENTITY, MARKER_IP_HASH];

  function drizzleEvent(): SentryEventLike {
    return {
      message: DRIZZLE_TEXT,
      logentry: { message: DRIZZLE_TEXT },
      breadcrumbs: [{ category: "sentry.event", message: DRIZZLE_TEXT }],
      exception: {
        values: [
          { type: "PostgresError", value: "terminating connection due to administrator command" },
          { type: "DrizzleQueryError", value: DRIZZLE_TEXT },
        ],
      },
    };
  }

  it("carries the quoted params before scrubbing", () => {
    const raw = JSON.stringify(drizzleEvent());

    for (const marker of QUOTED) expect(raw).toContain(marker);
  });

  it("cuts a failed query's params from the exception, the message and the breadcrumbs — through beforeSend", () => {
    const event = sentryPrivacyOptions(asIs).beforeSend(drizzleEvent());
    const scrubbed = JSON.stringify(event);

    for (const marker of QUOTED) expect(scrubbed).not.toContain(marker);
    // What an incident is fixed from stays: the class and the statement.
    expect(event?.exception?.values?.[1]).toEqual({
      type: "DrizzleQueryError",
      value: `Failed query: ${SQL}`,
    });
    expect(event?.message).toBe(`Failed query: ${SQL}`);
  });

  it("cuts them through beforeSendTransaction and beforeBreadcrumb too", () => {
    const options = sentryPrivacyOptions(asIs);
    const transaction = JSON.stringify(options.beforeSendTransaction(drizzleEvent()));
    const crumb = JSON.stringify(
      options.beforeBreadcrumb({ category: "sentry.event", message: DRIZZLE_TEXT }),
    );

    for (const marker of QUOTED) {
      expect(transaction).not.toContain(marker);
      expect(crumb).not.toContain(marker);
    }
  });
});

// #394: the two paths the unsubscribe link's query took to Sentry past the
// event scrub — a browser span NAMED by the page URL, and Next's
// `contexts.nextjs.request_path` on an unhandled server error. Audited at the
// transport: the real SDK clients, our options, and the bytes they would send.
// `@sentry/nextjs` is mocked above for the modules under audit, so the real
// builds are required by file, which the mock does not see.
describe("log audit · Sentry transport — the unsubscribe link (#394)", () => {
  const E = Buffer.from(MARKER_EMAIL).toString("base64url");
  const LINK_PATH = `/unsubscribe?e=${E}&t=${MARKER_SECRET}`;
  const MARKERS = [MARKER_EMAIL, E, MARKER_SECRET];
  const DSN = "https://dummy00000000000000000000000000@o0.ingest.de.sentry.io/0";

  /** A client of either build, as far as this audit drives it. */
  interface ClientLike {
    init(): void;
    flush(timeout?: number): PromiseLike<boolean>;
    close(timeout?: number): PromiseLike<boolean>;
  }
  type ClientClass = new (options: Record<string, unknown>) => ClientLike;
  type Sdk = typeof SentrySdk & { BrowserClient: ClientClass };
  const load = (build: "client" | "server"): Sdk => {
    const require = createRequire(import.meta.url);
    const root = path.dirname(require.resolve("@sentry/nextjs/package.json"));
    return require(path.join(root, `build/cjs/index.${build}.js`)) as Sdk;
  };

  let started: ClientLike | undefined;

  afterEach(async () => {
    await started?.close(0);
    started = undefined;
  });

  function record(sdk: Sdk, Client: ClientClass): string[] {
    const sent: string[] = [];
    const client = new Client({
      dsn: DSN,
      stackParser: sdk.defaultStackParser,
      integrations: [],
      tracesSampleRate: 1,
      transport: (options: Parameters<typeof sdk.createTransport>[0]) =>
        sdk.createTransport(options, async (request) => {
          sent.push(
            typeof request.body === "string" ? request.body : new TextDecoder().decode(request.body),
          );
          return { statusCode: 200 };
        }),
      ...sentryPrivacyOptions(sdk.withStaticSpan),
    });
    sdk.getCurrentScope().setClient(client as unknown as SentrySdk.NodeClient);
    client.init();
    started = client;
    return sent;
  }

  it("H1: a pageload span named by the link reaches the transport without the address", async () => {
    const sdk = load("client");
    const sent = record(sdk, sdk.BrowserClient);

    sdk.startSpan({ name: "/unsubscribe", op: "pageload", forceTransaction: true }, () => {
      sdk.startInactiveSpan({ name: `https://matio.tv${LINK_PATH}`, op: "browser.request" }).end();
    });
    await started!.flush(2000);

    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("https://matio.tv/unsubscribe"); // the span did go out
    for (const marker of MARKERS) expect(sent[0]).not.toContain(marker);
  });

  it("H2: an unhandled server error on the link reaches the transport without the address", async () => {
    const sdk = load("server");
    const sent = record(sdk, sdk.NodeClient as unknown as ClientClass);

    sdk.captureRequestError(
      new Error("unsubscribe failed"),
      { path: LINK_PATH, method: "GET", headers: {} },
      { routerKind: "App Router", routePath: "/unsubscribe", routeType: "render" },
    );
    await started!.flush(2000);

    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('"request_path":"/unsubscribe"');
    for (const marker of MARKERS) expect(sent[0]).not.toContain(marker);
  });
});

describe("log audit · /api/readyz", () => {
  it("logs the failure without the connection string or the driver's message", async () => {
    // The realistic worst case: the driver puts the whole URL it failed to
    // reach into the error it throws.
    vi.stubEnv("DATABASE_URL", MARKER_DATABASE_URL);
    execute.mockRejectedValue(
      new Error(`could not connect to ${MARKER_DATABASE_URL}`),
    );
    const logged = captureConsole();

    const res = await readyz();

    expect(res.status).toBe(503);
    expect(logged()).not.toContain(MARKER_SECRET);
    expect(logged()).not.toContain("db.example.invalid");
    // What it DOES log: a reason code, which is the whole point of the rule.
    expect(logged()).toContain("unavailable");
  });

  it("keeps the connection string out of the response body too", async () => {
    vi.stubEnv("DATABASE_URL", MARKER_DATABASE_URL);
    execute.mockRejectedValue(new Error(`bad password for ${MARKER_SECRET}`));
    captureConsole();

    const body = JSON.stringify(await (await readyz()).json());

    expect(body).not.toContain(MARKER_SECRET);
    expect(body).not.toContain("db.example.invalid");
  });
});

describe("log audit · /api/cron/retention (the daily deletion run)", () => {
  const cronRequest = () =>
    new Request("https://matio.tv/api/cron/retention", {
      headers: { authorization: "Bearer dummy-cron-secret" },
    });

  it("logs a failed table by name, SQLSTATE and class — never the statement the driver quoted", async () => {
    vi.stubEnv("CRON_SECRET", "dummy-cron-secret");
    // The realistic worst case: the driver's error carries the row it choked
    // on (a subscriber's address) and the URL it was talking to — on BOTH
    // levels of Drizzle's wrapper, since the outer message repeats the query.
    const driverText = `DELETE failed on row {email: ${MARKER_EMAIL}} at ${MARKER_DATABASE_URL}`;
    const cause = Object.assign(new Error(driverText), {
      name: "PostgresError",
      code: "42P01",
    });
    execute.mockRejectedValue(
      Object.assign(new Error(`Failed query: ${driverText}`), {
        name: "DrizzleQueryError",
        cause,
      }),
    );
    const logged = captureConsole();

    const res = await retentionCron(cronRequest());
    const body = JSON.stringify(await res.json());
    const sentry = JSON.stringify(sentryMessage.mock.calls);

    expect(res.status).toBe(500);
    expect(sentryMessage).toHaveBeenCalled(); // the fixture reached the second sink
    for (const marker of [MARKER_EMAIL, MARKER_SECRET, "db.example.invalid"]) {
      expect(logged()).not.toContain(marker);
      expect(body).not.toContain(marker);
      expect(sentry).not.toContain(marker);
    }
    // What it DOES log, answer and send: which table, the driver's SQLSTATE,
    // the error's class, and how far it got — enough to tell a missing table
    // from a deadlock from a timeout without a single quoted value.
    expect(logged()).toContain("trial_sessions");
    expect(logged()).toContain("42P01");
    expect(logged()).toContain("DrizzleQueryError");
    expect(sentry).toContain('"code":"42P01"');
    expect(body).toContain('"failed":[');
    expect(body).toContain('"trial_sessions"');
  });
});

describe("log audit · reminder dispatch (Resend)", () => {
  // The realistic worst case Resend produces: both the per-item reject and
  // the batch-level error quote the address they refused verbatim.
  const REJECTED_ROW_ID = "rem_rejected_row";

  /** The target-episode lookup: chainable, resolves when awaited. */
  function selectChain(rows: unknown[]) {
    const chain = {
      from: () => chain,
      innerJoin: () => chain,
      where: () => chain,
      orderBy: () => chain,
      limit: () => chain,
      for: () => chain,
      then: (
        onFulfilled?: (value: unknown[]) => unknown,
        onRejected?: (reason: unknown) => unknown,
      ) => Promise.resolve(rows).then(onFulfilled, onRejected),
    };
    return chain;
  }

  /** A claim/un-claim UPDATE: awaitable directly or via .returning(). */
  function updateChain(returningRows: unknown[]) {
    const settled = Object.assign(Promise.resolve(undefined), {
      returning: () => Promise.resolve(returningRows),
    });
    return { set: () => ({ where: () => settled }) };
  }

  const target = {
    episodeNumber: 2,
    episodeTitle: "Episode two",
    episodeDescription: null,
    episodeDuration: 300,
    muxPlaybackId: null,
    muxPlaybackPolicy: "signed",
    seasonNumber: 1,
    showTitle: "Show",
    showSlug: "show",
    showGenre: null,
  };

  function dispatchFormData() {
    const formData = new FormData();
    formData.set("showId", "show_1");
    formData.set("episodeId", "ep_1");
    return formData;
  }

  it("logs a per-item reject without the subscriber's address", async () => {
    select.mockImplementation(() => selectChain([target]));
    update.mockImplementationOnce(() =>
      updateChain([
        { id: "rem_ok_row", email: "ok@example.invalid", locale: "en" },
        { id: REJECTED_ROW_ID, email: MARKER_EMAIL, locale: "en" },
      ]),
    );
    update.mockImplementationOnce(() => updateChain([]));
    const rejectMessage = `Invalid \`to\` field: ${MARKER_EMAIL} is not a valid email address`;
    expect(rejectMessage).toContain(MARKER_EMAIL); // the fixture must be dirty
    batchSend.mockResolvedValue({
      data: { data: [{ id: "email_1" }], errors: [{ index: 1, message: rejectMessage }] },
      error: null,
    });
    const logged = captureConsole();

    const result = await sendShowReminders({ status: "idle" }, dispatchFormData());

    expect(result).toEqual({ status: "ok", sent: 1, rejected: 1 });
    expect(logged()).not.toContain(MARKER_EMAIL);
    // What it DOES log: the show_reminders row id — enough for manual repair.
    expect(logged()).toContain(REJECTED_ROW_ID);
  });

  it("logs a failed batch send without the subscriber's address", async () => {
    select.mockImplementation(() => selectChain([target]));
    update.mockImplementationOnce(() =>
      updateChain([{ id: REJECTED_ROW_ID, email: MARKER_EMAIL, locale: "en" }]),
    );
    // The un-claim UPDATE after the failure.
    update.mockImplementationOnce(() => updateChain([]));
    batchSend.mockResolvedValue({
      data: null,
      error: {
        name: "application_error",
        message: `Unable to send to ${MARKER_EMAIL}`,
      },
    });
    const logged = captureConsole();

    const result = await sendShowReminders({ status: "idle" }, dispatchFormData());

    expect(result).toEqual({
      status: "error",
      code: "send_failed",
      sent: 0,
      rejected: 0,
    });
    expect(logged()).not.toContain(MARKER_EMAIL);
    // What it DOES log: the vendor's error code, which is id/status territory.
    expect(logged()).toContain("application_error");
  });
});

describe("log audit · Clerk user.deleted (account erasure)", () => {
  // The worst case this path logs: the deleted account still has a live
  // Stripe subscription, so the handler shouts — and the users row it just
  // read carries the address. Only ids may come out.
  const USER_ID = "user_marker";

  beforeEach(() => {
    // PostHog stays off unless a case turns it on — with credentials in the
    // shell the erasure would otherwise reach the real persons endpoint.
    vi.stubEnv("POSTHOG_PERSONAL_API_KEY", "");
    vi.stubEnv("POSTHOG_PROJECT_ID", "");
  });

  function selectChain(rows: unknown[]) {
    const chain = {
      from: () => chain,
      where: () => chain,
      limit: async () => rows,
    };
    return chain;
  }

  function deleteChain(returningRows: unknown[]) {
    return {
      where: () =>
        Object.assign(Promise.resolve(undefined), {
          returning: async () => returningRows,
        }),
    };
  }

  function insertChain() {
    return { values: () => ({ onConflictDoNothing: async () => undefined }) };
  }

  function deletedWithLiveSubscription() {
    clerkVerify.mockResolvedValue({
      type: "user.deleted",
      object: "event",
      data: { id: USER_ID, object: "user", deleted: true },
    });
    select
      .mockImplementationOnce(() =>
        selectChain([{ email: MARKER_EMAIL, stripeCustomerId: "cus_dummy" }]),
      )
      .mockImplementationOnce(() =>
        selectChain([{ stripeSubscriptionId: "sub_dummy" }]),
      );
    insert.mockImplementation(insertChain);
    del.mockImplementation(() => deleteChain([{ id: "rem_1" }]));
    return new Request("https://matio.tv/api/webhooks/clerk", {
      method: "POST",
    }) as never;
  }

  it("erases an account with a live subscription without logging its address", async () => {
    const req = deletedWithLiveSubscription();
    const logged = captureConsole();

    const res = await clerkWebhook(req);

    expect(res.status).toBe(200);
    expect(logged()).not.toContain(MARKER_EMAIL);
    // What it DOES log: the ids that tie the Stripe-side record together.
    expect(logged()).toContain(USER_ID);
    expect(logged()).toContain("sub_dummy");
  });

  it("does not echo Stripe's error text when the cancellation fails", async () => {
    // Stripe quotes request parameters in its messages; seed the address
    // there so a naive `err.message` in the log would be caught.
    stripeUpdate.mockRejectedValue(
      Object.assign(new Error(`No such customer: ${MARKER_EMAIL}`), {
        name: "StripeInvalidRequestError",
        code: "resource_missing",
        statusCode: 404,
      }),
    );
    const req = deletedWithLiveSubscription();
    const logged = captureConsole();

    const res = await clerkWebhook(req);

    expect(res.status).toBe(200);
    expect(logged()).not.toContain(MARKER_EMAIL);
    expect(logged()).toContain("sub_dummy");
    expect(logged()).toContain("resource_missing");
  });

  // A pending plan change (#537): the refused cancellation's retry path —
  // the schedule's release failing — logs ids, the schedule id included, and
  // the error's class and code; never what the refusal or the failure quote.
  it("does not echo Stripe's text when a pending plan change's schedule cannot be released", async () => {
    stripeUpdate.mockRejectedValue(
      Stripe.errors.StripeError.generate({
        statusCode: 400,
        type: "invalid_request_error",
        code: "resource_exception",
        message: `Subscription of ${MARKER_EMAIL} is managed by a schedule`,
      } as never),
    );
    stripeRetrieve.mockResolvedValue({
      status: "active",
      schedule: "sub_sched_dummy",
      customer_email: MARKER_EMAIL,
    });
    scheduleRelease.mockRejectedValue(
      Stripe.errors.StripeError.generate({
        statusCode: 500,
        type: "api_error",
        message: `Could not release the schedule of ${MARKER_EMAIL} (${MARKER_NAME})`,
      } as never),
    );
    const req = deletedWithLiveSubscription();
    const logged = captureConsole();

    const res = await clerkWebhook(req);

    expect(res.status).toBe(200);
    expect(scheduleRelease).toHaveBeenCalledTimes(1);
    expect(logged()).not.toContain(MARKER_EMAIL);
    expect(logged()).not.toContain(MARKER_NAME);
    expect(logged()).toContain("could not release the subscription schedule");
    expect(logged()).toContain("sub_sched_dummy");
    expect(logged()).toContain("sub_dummy");
    const sentry = sentryMessage.mock.calls.map(render).join("\n");
    expect(sentry).not.toContain(MARKER_EMAIL);
    expect(sentry).not.toContain(MARKER_NAME);
  });

  // The other half of that path: the schedule released, the retried
  // cancellation failing — its own line, the same ids, still no quoted text.
  it("does not echo Stripe's text when the cancellation fails after the schedule was released", async () => {
    stripeUpdate
      .mockRejectedValueOnce(
        Stripe.errors.StripeError.generate({
          statusCode: 400,
          type: "invalid_request_error",
          code: "resource_exception",
          message: `Subscription of ${MARKER_EMAIL} is managed by a schedule`,
        } as never),
      )
      .mockRejectedValue(
        Stripe.errors.StripeError.generate({
          statusCode: 500,
          type: "api_error",
          message: `Could not cancel the subscription of ${MARKER_EMAIL} (${MARKER_NAME})`,
        } as never),
      );
    stripeRetrieve.mockResolvedValue({
      status: "active",
      schedule: "sub_sched_dummy",
      customer_email: MARKER_EMAIL,
    });
    scheduleRelease.mockResolvedValue({ id: "sub_sched_dummy" });
    const req = deletedWithLiveSubscription();
    const logged = captureConsole();

    const res = await clerkWebhook(req);

    expect(res.status).toBe(200);
    expect(scheduleRelease).toHaveBeenCalledTimes(1);
    expect(logged()).not.toContain(MARKER_EMAIL);
    expect(logged()).not.toContain(MARKER_NAME);
    expect(logged()).toContain("subscription schedule released, cancellation still failed");
    expect(logged()).toContain("sub_sched_dummy");
    expect(logged()).toContain("sub_dummy");
    const sentry = sentryMessage.mock.calls.map(render).join("\n");
    expect(sentry).not.toContain(MARKER_EMAIL);
    expect(sentry).not.toContain(MARKER_NAME);
  });

  // A row stored as canceled whose period has not ended is checked at Stripe
  // (an `unpaid` sub reads `canceled` locally). Both outcomes that log — the
  // check failing, and the open sub being set to cancel — carry ids only.
  function deletedWithStoredCanceledSubscription() {
    clerkVerify.mockResolvedValue({
      type: "user.deleted",
      object: "event",
      data: { id: USER_ID, object: "user", deleted: true },
    });
    select
      .mockImplementationOnce(() =>
        selectChain([{ email: MARKER_EMAIL, stripeCustomerId: "cus_dummy" }]),
      )
      .mockImplementationOnce(() => selectChain([]))
      .mockImplementationOnce(() =>
        selectChain([{ stoppedSubscriptionId: "sub_stored_canceled" }]),
      );
    insert.mockImplementation(insertChain);
    del.mockImplementation(() => deleteChain([{ id: "rem_1" }]));
    return new Request("https://matio.tv/api/webhooks/clerk", {
      method: "POST",
    }) as never;
  }

  it("a subscription stored as canceled that Stripe holds open is set to cancel by id — the address appears nowhere", async () => {
    stripeRetrieve.mockResolvedValue({ status: "unpaid", customer_email: MARKER_EMAIL });
    const req = deletedWithStoredCanceledSubscription();
    const logged = captureConsole();

    const res = await clerkWebhook(req);

    expect(res.status).toBe(200);
    expect(stripeUpdate).toHaveBeenCalledTimes(1);
    expect(logged()).not.toContain(MARKER_EMAIL);
    expect(logged()).toContain("sub_stored_canceled");
    expect(sentryMessage.mock.calls.map(render).join("\n")).not.toContain(MARKER_EMAIL);
  });

  it("does not echo Stripe's error text when checking a subscription stored as canceled fails", async () => {
    stripeRetrieve.mockRejectedValue(
      Object.assign(new Error(`No such subscription for ${MARKER_EMAIL}`), {
        name: "StripeInvalidRequestError",
        code: "resource_missing",
        statusCode: 404,
      }),
    );
    const req = deletedWithStoredCanceledSubscription();
    const logged = captureConsole();

    const res = await clerkWebhook(req);

    expect(res.status).toBe(200);
    expect(logged()).not.toContain(MARKER_EMAIL);
    expect(logged()).toContain("could NOT check a subscription stored as canceled");
    expect(logged()).toContain("sub_stored_canceled");
    expect(logged()).toContain("resource_missing");
    const sentry = sentryMessage.mock.calls.map(render).join("\n");
    expect(sentry).not.toContain(MARKER_EMAIL);
    expect(sentry).toContain("sub_stored_canceled");
  });

  // The customer search (#223) is the one Stripe call whose REQUEST is the
  // address (`email:'…'` in the query): a refusal echoes the query, and a
  // found customer object carries the address and the name.
  it("does not echo the address when the customer search fails — Stripe quotes the query, and the query is the address", async () => {
    stripeSearch.mockRejectedValue(
      Object.assign(
        new Error(`Invalid search query: email:'${MARKER_EMAIL}'`),
        { name: "StripeInvalidRequestError", code: "parameter_invalid", statusCode: 400 },
      ),
    );
    const req = deletedWithLiveSubscription();
    const logged = captureConsole();

    const res = await clerkWebhook(req);

    expect(res.status).toBe(200);
    expect(stripeSearch).toHaveBeenCalledTimes(1);
    expect(logged()).not.toContain(MARKER_EMAIL);
    // What it DOES say: the subject, the class, the code — and the hand path.
    expect(logged()).toContain("Stripe customer search FAILED");
    expect(logged()).toContain(USER_ID);
    expect(logged()).toContain("StripeInvalidRequestError");
    expect(logged()).toContain("parameter_invalid");
    const sentry = sentryMessage.mock.calls.map(render).join("\n");
    expect(sentry).not.toContain(MARKER_EMAIL);
    expect(sentry).toContain('"stripeSearch":"failed"');
  });

  it("names the customers the search found by id only — the customer objects carry the address and the name", async () => {
    stripeSearch.mockResolvedValue({
      data: [
        { id: "cus_older", email: MARKER_EMAIL, name: MARKER_NAME },
        { id: "cus_dummy", email: MARKER_EMAIL, name: MARKER_NAME },
      ],
      has_more: true,
    });
    const req = deletedWithLiveSubscription();
    const logged = captureConsole();

    const res = await clerkWebhook(req);

    expect(res.status).toBe(200);
    expect(logged()).not.toContain(MARKER_EMAIL);
    expect(logged()).not.toContain(MARKER_NAME);
    expect(logged()).toContain('"stripeCustomersTombstoned":["cus_dummy","cus_older"]');
    // The has_more warning is by id too.
    expect(logged()).toContain("more than 100 Stripe customers");
    expect(logged()).toContain(USER_ID);
  });

  // PostHog (#180): the person carries the address as a property, and a
  // refusal body quotes the request — the request being that person.
  // Seeded into BOTH answers; only ids and statuses may come out, to the
  // log and to Sentry alike.
  function posthogRefusing() {
    vi.stubEnv("POSTHOG_PERSONAL_API_KEY", "phx_dummy");
    vi.stubEnv("POSTHOG_PROJECT_ID", "190233");
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            results: [
              { id: 42, name: MARKER_NAME, properties: { email: MARKER_EMAIL } },
            ],
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            type: "validation_error",
            detail: `Person ${MARKER_NAME} <${MARKER_EMAIL}> cannot be deleted`,
          }),
          { status: 400 },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("does not echo PostHog's person or its error body when the person delete fails", async () => {
    const fetchMock = posthogRefusing();
    const req = deletedWithLiveSubscription();
    const logged = captureConsole();

    const res = await clerkWebhook(req);

    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(logged()).not.toContain(MARKER_EMAIL);
    expect(logged()).not.toContain(MARKER_NAME);
    // What it DOES say: the subject, the person id, the status that decided it.
    expect(logged()).toContain(USER_ID);
    expect(logged()).toContain('"personIds":["42"]');
    expect(logged()).toContain('"httpStatus":400');
    const sentry = sentryMessage.mock.calls.map(render).join("\n");
    expect(sentry).not.toContain(MARKER_EMAIL);
    expect(sentry).not.toContain(MARKER_NAME);
    expect(sentry).toContain("posthogStatus");
  });

  it("the script's apply summary (pnpm erase-user --apply) carries counts and statuses only", async () => {
    posthogRefusing();
    deletedWithLiveSubscription();
    const { db } = await import("@/db");
    const { getStripe } = await import("@/lib/stripe");
    const logged = captureConsole();

    const result = await eraseUser(USER_ID, {
      db,
      getStripe,
      posthog: { key: "phx_dummy", projectId: "190233" },
    });
    const summary = summarizeEraseResult(USER_ID, result);

    expect(summary).not.toContain(MARKER_EMAIL);
    expect(summary).not.toContain(MARKER_NAME);
    expect(summary).toContain(`subject: ${USER_ID}`);
    expect(summary).toContain("posthog: failed persons=1 http=400");
    expect(logged()).not.toContain(MARKER_EMAIL);
  });

  // Story ideas (#297) and job applications (#376) go by the account's
  // address in the same erasure. The deleted rows are seeded with the
  // person's own words: only a COUNT may come out — of the info line, the
  // apply summary and the dry run alike.
  function ideasDeleteSeeded() {
    del.mockImplementation((table: PgTable) =>
      getTableName(table) === "idea_submissions"
        ? deleteChain([
            {
              id: "idea_marker",
              authorName: MARKER_NAME,
              email: MARKER_EMAIL,
              story: MARKER_STORY,
            },
          ])
        : getTableName(table) === "job_applications"
          ? deleteChain([
              {
                id: "job_marker",
                fullName: MARKER_NAME,
                email: MARKER_EMAIL,
                message: MARKER_STORY,
              },
            ])
          : deleteChain([{ id: "rem_1" }]),
    );
  }

  it("erases the story ideas (#297) and job applications (#376) sent from the address and logs how many — never who wrote them or what", async () => {
    const req = deletedWithLiveSubscription();
    ideasDeleteSeeded();
    const logged = captureConsole();

    const res = await clerkWebhook(req);

    expect(res.status).toBe(200);
    expect(del.mock.calls.map(([table]) => getTableName(table as PgTable))).toEqual([
      "show_reminders",
      "idea_submissions",
      "job_applications",
      "users",
    ]);
    for (const marker of [MARKER_EMAIL, MARKER_NAME, MARKER_STORY]) {
      expect(logged()).not.toContain(marker);
    }
    // What it DOES say: the counts, on the erasure's info line.
    expect(logged()).toContain("erase user: local data erased");
    expect(logged()).toContain('"ideaSubmissionRows":1');
    expect(logged()).toContain('"jobApplicationRows":1');
    const sentry = sentryMessage.mock.calls.map(render).join("\n");
    expect(sentry).not.toContain(MARKER_STORY);
    expect(sentry).not.toContain(MARKER_NAME);
  });

  it("the script's apply summary and dry run count the story ideas (#297) and job applications (#376) — table=N, nothing else", async () => {
    deletedWithLiveSubscription();
    ideasDeleteSeeded();
    const { db } = await import("@/db");
    const { getStripe } = await import("@/lib/stripe");
    const logged = captureConsole();

    const result = await eraseUser(USER_ID, { db, getStripe, posthog: null });
    const applied = summarizeEraseResult(USER_ID, result);

    // The dry run reads counts; the count row is seeded with the markers
    // too, so a summary that copied a row instead of `n` would show them.
    select.mockReset().mockImplementation(() => {
      let table = "";
      const chain = {
        from: (t: PgTable) => {
          table = getTableName(t);
          return chain;
        },
        where: () => chain,
        limit: async () =>
          table === "users" ? [{ email: MARKER_EMAIL, stripeCustomerId: null }] : [],
        then: (
          resolve: (rows: unknown[]) => unknown,
          reject?: (err: unknown) => unknown,
        ) =>
          Promise.resolve(
            table === "idea_submissions"
              ? [{ n: 1, authorName: MARKER_NAME, email: MARKER_EMAIL, story: MARKER_STORY }]
              : table === "job_applications"
                ? [{ n: 1, fullName: MARKER_NAME, email: MARKER_EMAIL, message: MARKER_STORY }]
                : [{ n: 0 }],
          ).then(resolve, reject),
      };
      return chain;
    });
    const preview = await previewErasure(USER_ID, { db, getStripe, posthog: null });
    const dryRun = summarizeErasePreview(USER_ID, preview);

    expect(applied).toContain("idea_submissions=1");
    expect(dryRun).toContain("idea_submissions=1");
    expect(applied).toContain("job_applications=1");
    expect(dryRun).toContain("job_applications=1");
    for (const marker of [MARKER_EMAIL, MARKER_NAME, MARKER_STORY]) {
      expect(applied).not.toContain(marker);
      expect(dryRun).not.toContain(marker);
      expect(logged()).not.toContain(marker);
    }
  });

  it("the script's apply summary lists the customers tombstoned by id, never by the address they carry (#223)", async () => {
    stripeSearch.mockResolvedValue({
      data: [{ id: "cus_older", email: MARKER_EMAIL, name: MARKER_NAME }],
      has_more: false,
    });
    deletedWithLiveSubscription();
    const { db } = await import("@/db");
    const { getStripe } = await import("@/lib/stripe");
    const logged = captureConsole();

    const result = await eraseUser(USER_ID, { db, getStripe, posthog: null });
    const summary = summarizeEraseResult(USER_ID, result);

    expect(summary).not.toContain(MARKER_EMAIL);
    expect(summary).not.toContain(MARKER_NAME);
    expect(summary).toContain(
      "search=ok tombstoned customers=2 (ids cus_dummy, cus_older)",
    );
    expect(logged()).not.toContain(MARKER_EMAIL);
    expect(logged()).not.toContain(MARKER_NAME);
  });
});

describe("log audit · Clerk user.created × the address held by another row (#380)", () => {
  // The mirror write meets a row under another Clerk id holding the address
  // and asks Clerk about it. Four places the address could leak: the
  // driver's refusal (its message carries the params, its `detail` the key),
  // the stale row eraseUser reads, Clerk's answer (the account's current
  // address and name) and Clerk's refusal (it quotes what it is about).
  const NEW_ID = "user_new_marker";
  const STALE_ID = "user_stale_marker";
  const MOVED = "moved.leak.marker@example.invalid";

  beforeEach(() => {
    vi.stubEnv("POSTHOG_PERSONAL_API_KEY", "");
    vi.stubEnv("POSTHOG_PROJECT_ID", "");
    accountAudit.clerkGetUser.mockReset();
  });

  function selectChain(rows: unknown[]) {
    const chain = { from: () => chain, where: () => chain, limit: async () => rows };
    return chain;
  }

  /** The new account's user.created, the insert refused on the address. */
  function createdOnTakenAddress() {
    clerkVerify.mockResolvedValue({
      type: "user.created",
      object: "event",
      data: {
        id: NEW_ID,
        object: "user",
        primary_email_address_id: "idn_1",
        email_addresses: [{ id: "idn_1", email_address: MARKER_EMAIL }],
      },
    });
    const refused = Object.assign(
      new Error(
        `Failed query: insert into "users" ("id", "email") values ($1, $2)\nparams: ${NEW_ID},${MARKER_EMAIL}`,
      ),
      {
        cause: Object.assign(
          new Error('duplicate key value violates unique constraint "users_email_unique"'),
          {
            code: "23505",
            constraint_name: "users_email_unique",
            detail: `Key (email)=(${MARKER_EMAIL}) already exists.`,
          },
        ),
      },
    );
    insert
      .mockImplementationOnce(() => ({
        values: () => ({
          onConflictDoNothing: async () => {
            throw refused;
          },
        }),
      }))
      .mockImplementation(() => ({
        values: () => ({ onConflictDoNothing: async () => undefined }),
      }));
    select
      // The holder of the address…
      .mockImplementationOnce(() => selectChain([{ id: STALE_ID }]))
      // …and, should it be erased, the row eraseUser reads (address and all,
      // a paid-once customer id), then no live subscription.
      .mockImplementationOnce(() =>
        selectChain([{ email: MARKER_EMAIL, stripeCustomerId: "cus_dummy" }]),
      )
      .mockImplementation(() => selectChain([]));
    update.mockImplementation(() => ({ set: () => ({ where: async () => undefined }) }));
    del.mockImplementation(() => ({
      where: () =>
        Object.assign(Promise.resolve(undefined), { returning: async () => [] }),
    }));
    return new Request("https://matio.tv/api/webhooks/clerk", { method: "POST" }) as never;
  }

  function sentryCalls() {
    return sentryMessage.mock.calls.map(render).join("\n");
  }

  // Clerk's answer about the HOLDER; the new account itself is alive — the
  // webhook asks about it first (#336) — and its answer carries the marker
  // too, so nothing read from Clerk can reach a log unnoticed.
  function holderIs(answer: { rejects: unknown } | { resolves: unknown }) {
    accountAudit.clerkGetUser.mockImplementation(async (id: string) => {
      if (id !== STALE_ID) {
        return {
          firstName: MARKER_NAME,
          primaryEmailAddress: { emailAddress: MARKER_EMAIL },
          emailAddresses: [{ emailAddress: MARKER_EMAIL }],
        };
      }
      if ("rejects" in answer) throw answer.rejects;
      return answer.resolves;
    });
  }

  it("a stale row of a deleted Clerk account is erased by id — the address appears in no log line and no Sentry event", async () => {
    holderIs({
      rejects: Object.assign(new Error(`No user was found with email ${MARKER_EMAIL}`), {
        name: "ClerkAPIResponseError",
        status: 404,
      }),
    });
    const req = createdOnTakenAddress();
    const logged = captureConsole();

    const res = await clerkWebhook(req);

    expect(res.status).toBe(200);
    expect(logged()).not.toContain(MARKER_EMAIL);
    expect(sentryCalls()).not.toContain(MARKER_EMAIL);
    // What it DOES say: both ids and the outcome, and eraseUser's own line.
    expect(logged()).toContain(NEW_ID);
    expect(logged()).toContain(STALE_ID);
    expect(logged()).toContain('"outcome":"stale_row_erased"');
    expect(logged()).toContain("erase user: local data erased");
    expect(sentryCalls()).toContain(STALE_ID);
    // A late erasure: the address never goes to Stripe as a query; the row's
    // own customer is tombstoned and named by id.
    expect(stripeSearch).not.toHaveBeenCalled();
    expect(logged()).toContain('"stripeSearch":"skipped_address_reassigned"');
    expect(logged()).toContain('"stripeCustomersTombstoned":["cus_dummy"]');
  });

  it("a live account's stale address is corrected — neither address nor its name is logged", async () => {
    holderIs({
      resolves: {
        firstName: MARKER_NAME,
        primaryEmailAddress: { emailAddress: MOVED },
        emailAddresses: [{ emailAddress: MOVED }],
      },
    });
    const req = createdOnTakenAddress();
    const logged = captureConsole();

    const res = await clerkWebhook(req);

    expect(res.status).toBe(200);
    for (const marker of [MARKER_EMAIL, MOVED, MARKER_NAME]) {
      expect(logged()).not.toContain(marker);
      expect(sentryCalls()).not.toContain(marker);
    }
    expect(logged()).toContain('"outcome":"stale_address_corrected"');
  });

  it("an address still owned by a live account is reported by ids alone", async () => {
    holderIs({
      resolves: {
        firstName: MARKER_NAME,
        primaryEmailAddress: { emailAddress: MARKER_EMAIL },
        emailAddresses: [{ emailAddress: MARKER_EMAIL }],
      },
    });
    const req = createdOnTakenAddress();
    const logged = captureConsole();

    const res = await clerkWebhook(req);

    expect(res.status).toBe(200);
    for (const marker of [MARKER_EMAIL, MARKER_NAME]) {
      expect(logged()).not.toContain(marker);
      expect(sentryCalls()).not.toContain(marker);
    }
    expect(logged()).toContain('"outcome":"address_still_owned"');
    expect(sentryCalls()).toContain(NEW_ID);
  });

  it("Clerk's refusal is logged by status and class — never the text that quotes the address", async () => {
    holderIs({
      rejects: Object.assign(new Error(`Upstream failure looking up ${MARKER_EMAIL}`), {
        name: "ClerkAPIResponseError",
        status: 503,
      }),
    });
    const req = createdOnTakenAddress();
    const logged = captureConsole();

    const res = await clerkWebhook(req);

    expect(res.status).toBe(500);
    expect(logged()).not.toContain(MARKER_EMAIL);
    expect(sentryCalls()).not.toContain(MARKER_EMAIL);
    expect(logged()).toContain('"httpStatus":503');
    expect(logged()).toContain("ClerkAPIResponseError");
  });
});

describe("log audit · Clerk user.created delivered after the account was deleted (#336 (b))", () => {
  // Before the insert the webhook asks Clerk whether the account still
  // exists. Two places the address could leak: the payload it skips (the
  // address and the name in it) and Clerk's refusal, which quotes what it is
  // about.
  const GONE_ID = "user_gone_marker";

  beforeEach(() => {
    accountAudit.clerkGetUser.mockReset();
    clerkVerify.mockResolvedValue({
      type: "user.created",
      object: "event",
      data: {
        id: GONE_ID,
        object: "user",
        first_name: MARKER_NAME,
        primary_email_address_id: "idn_1",
        email_addresses: [{ id: "idn_1", email_address: MARKER_EMAIL }],
      },
    });
  });

  const req = () =>
    new Request("https://matio.tv/api/webhooks/clerk", { method: "POST" }) as never;

  it("the skipped delivery for a deleted account is logged by id alone", async () => {
    accountAudit.clerkGetUser.mockRejectedValue(
      Object.assign(new Error(`No user was found for ${MARKER_EMAIL}`), {
        name: "ClerkAPIResponseError",
        status: 404,
      }),
    );
    const logged = captureConsole();

    const res = await clerkWebhook(req());

    expect(res.status).toBe(200);
    expect(insert).not.toHaveBeenCalled();
    for (const marker of [MARKER_EMAIL, MARKER_NAME]) {
      expect(logged()).not.toContain(marker);
    }
    expect(logged()).toContain("user.created for a deleted account — skipped");
    expect(logged()).toContain(GONE_ID);
  });

  it("Clerk's refusal is logged by status and class — never the text that quotes the address", async () => {
    accountAudit.clerkGetUser.mockRejectedValue(
      Object.assign(new Error(`Upstream failure looking up ${MARKER_EMAIL}`), {
        name: "ClerkAPIResponseError",
        status: 503,
      }),
    );
    const logged = captureConsole();

    const res = await clerkWebhook(req());

    expect(res.status).toBe(500);
    expect(insert).not.toHaveBeenCalled();
    for (const marker of [MARKER_EMAIL, MARKER_NAME]) {
      expect(logged()).not.toContain(marker);
    }
    expect(logged()).toContain(GONE_ID);
    expect(logged()).toContain('"httpStatus":503');
    expect(logged()).toContain("ClerkAPIResponseError");
  });
});

describe("log audit · /api/v1/account/delete (the app's self-service erasure, #309)", () => {
  // The same erasure as the webhook above, run inline from the app, plus the
  // Clerk half. Three places the address could leak: the users row eraseUser
  // reads, a driver refusal that quotes the statement, and Clerk's refusal —
  // its errors quote the identifier they are about.
  const USER_ID = "user_1"; // who the audit's auth() says is calling

  beforeEach(() => {
    vi.stubEnv("POSTHOG_PERSONAL_API_KEY", "");
    vi.stubEnv("POSTHOG_PROJECT_ID", "");
    accountAudit.clerkDelete.mockReset().mockResolvedValue({ id: USER_ID });
  });

  function selectChain(rows: unknown[]) {
    const chain = { from: () => chain, where: () => chain, limit: async () => rows };
    return chain;
  }

  function accountWithLiveSubscription() {
    select
      .mockImplementationOnce(() =>
        selectChain([{ email: MARKER_EMAIL, stripeCustomerId: "cus_dummy" }]),
      )
      .mockImplementationOnce(() => selectChain([{ stripeSubscriptionId: "sub_dummy" }]))
      // The sweep after Clerk's delete: nothing came back.
      .mockImplementationOnce(() => selectChain([]));
    insert.mockImplementation(() => ({
      values: () => ({ onConflictDoNothing: async () => undefined }),
    }));
    del.mockImplementation(() => ({
      where: () =>
        Object.assign(Promise.resolve(undefined), {
          returning: async () => [{ id: "rem_1" }],
        }),
    }));
  }

  function request() {
    return new Request("https://matio.tv/api/v1/account/delete", {
      method: "POST",
      headers: { authorization: "Bearer sess_dummy" },
    }) as never;
  }

  it("erases and deletes an account with a live subscription without logging its address", async () => {
    accountWithLiveSubscription();
    const logged = captureConsole();

    const res = await deleteAccount(request());

    expect(res.status).toBe(200);
    expect(accountAudit.clerkDelete).toHaveBeenCalledWith(USER_ID);
    expect(logged()).not.toContain(MARKER_EMAIL);
    // What it DOES log: the subject and the outcome of each half.
    expect(logged()).toContain("account delete: done");
    expect(logged()).toContain(USER_ID);
    expect(logged()).toContain('"clerk":"deleted"');
    expect(logged()).toContain('"sweep":"clean"');
  });

  it("a database refusal mid-erasure is logged and answered by class — never the statement the driver quoted", async () => {
    vi.stubEnv("DATABASE_URL", MARKER_DATABASE_URL);
    accountWithLiveSubscription();
    del.mockImplementation(() => ({
      where: () => {
        throw Object.assign(
          new Error(
            `delete from show_reminders where email = '${MARKER_EMAIL}' (${MARKER_NAME}) — ${MARKER_DATABASE_URL}`,
          ),
          { name: "PostgresError", code: "57P01" },
        );
      },
    }));
    const logged = captureConsole();

    const res = await deleteAccount(request());

    expect(res.status).toBe(500);
    expect(accountAudit.clerkDelete).not.toHaveBeenCalled();
    const body = JSON.stringify(await res.json());
    const sentry = sentryMessage.mock.calls.map(render).join("\n");
    for (const marker of [MARKER_EMAIL, MARKER_NAME, MARKER_SECRET, "db.example.invalid"]) {
      expect(logged()).not.toContain(marker);
      expect(body).not.toContain(marker);
      expect(sentry).not.toContain(marker);
    }
    expect(logged()).toContain(USER_ID);
    expect(logged()).toContain("PostgresError");
    expect(logged()).toContain("57P01");
  });

  it("a failed sweep after Clerk's delete is logged by class — never the row the driver quoted", async () => {
    accountWithLiveSubscription();
    select.mockReset();
    select
      .mockImplementationOnce(() =>
        selectChain([{ email: MARKER_EMAIL, stripeCustomerId: "cus_dummy" }]),
      )
      .mockImplementationOnce(() => selectChain([{ stripeSubscriptionId: "sub_dummy" }]))
      .mockImplementationOnce(() => {
        throw Object.assign(
          new Error(`select from users where email = '${MARKER_EMAIL}' (${MARKER_NAME})`),
          { name: "PostgresError", code: "08006" },
        );
      });
    const logged = captureConsole();

    const res = await deleteAccount(request());

    expect(res.status).toBe(200);
    const sentry = sentryMessage.mock.calls.map(render).join("\n");
    for (const marker of [MARKER_EMAIL, MARKER_NAME]) {
      expect(logged()).not.toContain(marker);
      expect(sentry).not.toContain(marker);
    }
    expect(logged()).toContain("sweep for a healed users row FAILED");
    expect(logged()).toContain(USER_ID);
    expect(logged()).toContain("08006");
    expect(sentry).toContain('"step":"sweep"');
  });

  it("Clerk's refusal is logged by status and class — never the identifier its error quotes", async () => {
    accountWithLiveSubscription();
    accountAudit.clerkDelete.mockRejectedValue(
      Object.assign(new Error(`Unprocessable Entity: ${MARKER_EMAIL}`), {
        name: "ClerkAPIResponseError",
        status: 422,
        errors: [
          {
            code: "form_identifier_invalid",
            message: `${MARKER_EMAIL} is invalid`,
            longMessage: `${MARKER_NAME} <${MARKER_EMAIL}> cannot be deleted right now`,
          },
        ],
      }),
    );
    const logged = captureConsole();

    const res = await deleteAccount(request());

    expect(res.status).toBe(500);
    const body = JSON.stringify(await res.json());
    const sentry = sentryMessage.mock.calls.map(render).join("\n");
    for (const marker of [MARKER_EMAIL, MARKER_NAME]) {
      expect(logged()).not.toContain(marker);
      expect(body).not.toContain(marker);
      expect(sentry).not.toContain(marker);
    }
    expect(logged()).toContain("Clerk account could NOT be deleted");
    expect(logged()).toContain(USER_ID);
    expect(logged()).toContain('"httpStatus":422');
    expect(logged()).toContain("ClerkAPIResponseError");
  });

  // #407 — the Apple revocation in the same request. What could leak: the
  // authorization code the app sent, the tokens Apple's exchange returns (its
  // id_token carries the Apple ID's address), the client secret we sign, and
  // Apple's error bodies, which may quote any of them.
  describe("· the Sign in with Apple revocation (#407)", () => {
    const APPLE_CODE = "c0de-leak-marker-apple";
    const APPLE_REFRESH = "r-leak-marker-refresh";
    const ID_TOKEN = `eyJhbGciOiJub25lIn0.${Buffer.from(JSON.stringify({ email: MARKER_EMAIL, name: MARKER_NAME })).toString("base64url")}.`;
    let secrets: string[];

    function appleRequest() {
      return new Request("https://matio.tv/api/v1/account/delete", {
        method: "POST",
        headers: { authorization: "Bearer sess_dummy", "content-type": "application/json" },
        body: JSON.stringify({ appleAuthorizationCode: APPLE_CODE }),
      }) as never;
    }

    beforeEach(async () => {
      const { generateKeyPairSync } = await import("node:crypto");
      const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
      vi.stubEnv("APPLE_TEAM_ID", "TEAMDUMMY1");
      vi.stubEnv("APPLE_SIGN_IN_KEY_ID", "KEYDUMMY01");
      vi.stubEnv(
        "APPLE_SIGN_IN_PRIVATE_KEY",
        privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      );
      secrets = [];
    });

    function apple(revoke: () => Promise<Response>) {
      vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
        secrets.push(new URLSearchParams(String(init.body)).get("client_secret") ?? "");
        if (url.endsWith("/auth/token")) {
          return new Response(
            JSON.stringify({ refresh_token: APPLE_REFRESH, access_token: "a-dummy", id_token: ID_TOKEN }),
            { status: 200 },
          );
        }
        return revoke();
      });
    }

    it("a refused revocation is logged by step, status and Apple's code — never the code, a token, the secret or the address", async () => {
      accountWithLiveSubscription();
      apple(async () =>
        new Response(
          JSON.stringify({
            error: "invalid_client",
            error_description: `token ${APPLE_REFRESH} for ${MARKER_EMAIL} (${MARKER_NAME}), code ${APPLE_CODE}`,
          }),
          { status: 400 },
        ),
      );
      const logged = captureConsole();

      const res = await deleteAccount(appleRequest());

      expect(res.status).toBe(200);
      const body = JSON.stringify(await res.json());
      const sentry = sentryMessage.mock.calls.map(render).join("\n");
      expect(secrets.length).toBe(2);
      for (const marker of [APPLE_CODE, APPLE_REFRESH, ID_TOKEN, MARKER_EMAIL, MARKER_NAME, ...secrets]) {
        expect(logged()).not.toContain(marker);
        expect(body).not.toContain(marker);
        expect(sentry).not.toContain(marker);
      }
      expect(logged()).toContain("account delete: done");
      expect(logged()).toContain(USER_ID);
      expect(logged()).toContain('"step":"revoke"');
      expect(logged()).toContain('"appleError":"invalid_client"');
      expect(sentry).toContain('"appleStep":"revoke"');
    });

    it("a thrown fetch whose message quotes the code and the address is logged by class only", async () => {
      accountWithLiveSubscription();
      apple(async () => {
        throw Object.assign(new TypeError(`fetch failed: ${APPLE_CODE} ${MARKER_EMAIL}`), {
          code: "ECONNRESET",
        });
      });
      const logged = captureConsole();

      const res = await deleteAccount(appleRequest());

      expect(res.status).toBe(200);
      const sentry = sentryMessage.mock.calls.map(render).join("\n");
      for (const marker of [APPLE_CODE, APPLE_REFRESH, MARKER_EMAIL, ...secrets]) {
        expect(logged()).not.toContain(marker);
        expect(sentry).not.toContain(marker);
      }
      expect(logged()).toContain("ECONNRESET");
      expect(logged()).toContain("TypeError");
    });

    it("a code that arrives with no APPLE_* key is a Sentry warning by user id and step — the code reaches neither the console nor Sentry", async () => {
      vi.stubEnv("APPLE_SIGN_IN_PRIVATE_KEY", "");
      accountWithLiveSubscription();
      const fetched = vi.fn(async () => new Response(null, { status: 200 }));
      vi.stubGlobal("fetch", fetched);
      const logged = captureConsole();

      const res = await deleteAccount(appleRequest());

      expect(res.status).toBe(200);
      expect(fetched).not.toHaveBeenCalled(); // nothing went to Apple
      const warning = sentryMessage.mock.calls.find(([message]) =>
        String(message).includes("APPLE_* key is not configured"),
      );
      expect(warning?.[1]).toEqual({ level: "warning", tags: { userId: USER_ID, step: "apple" } });
      const sentry = sentryMessage.mock.calls.map(render).join("\n");
      for (const marker of [APPLE_CODE, MARKER_EMAIL]) {
        expect(logged()).not.toContain(marker);
        expect(sentry).not.toContain(marker);
      }
      expect(logged()).toContain('"status":"skipped_unconfigured"');
    });
  });
});

describe("log audit · Stripe mirror refusing an erased customer", () => {
  it("logs the refusal by ids, not by the customer's address", async () => {
    // A webhook payload carries the customer expanded — with the email —
    // and the users lookup finds nothing (erased). The refusal line is the
    // only thing this path writes.
    select.mockImplementation(() => ({
      from: () => ({ where: () => ({ limit: async () => [] }) }),
    }));
    erasedCustomer.mockResolvedValue(true);
    const logged = captureConsole();

    await mirrorSubscription({
      id: "sub_marker",
      object: "subscription",
      status: "active",
      metadata: { guest: "1", userId: "user_marker" },
      customer: {
        id: "cus_marker",
        object: "customer",
        email: MARKER_EMAIL,
        name: MARKER_NAME,
      },
      items: { data: [] },
    } as never);

    expect(logged()).not.toContain(MARKER_EMAIL);
    expect(logged()).not.toContain(MARKER_NAME);
    expect(logged()).toContain("cus_marker");
    expect(logged()).toContain("sub_marker");
  });
});

describe("log audit · guest checkout claim hitting a stale users row (#385)", () => {
  // The pay-first claim creates the buyer's users row from the address typed
  // at Stripe. When a row for that address already sits under ANOTHER id (a
  // deleted-and-recreated Clerk user), the insert's email-unique violation is
  // turned into a PAY_FIRST_ALERT error for the operator. That text is printed
  // to the runtime log (the webhook route's `handler error` line, /welcome's
  // `claim/mirror failed` line) and sent to Sentry — `redactEmails` covers
  // Sentry events only, not the runtime log, so the text itself must not carry
  // the address. The stale and the live id stay: they are what the operator
  // re-keys by.
  const STALE_ID = "user_stale_marker";
  const LIVE_ID = "user_live_marker";
  const CUSTOMER_ID = "cus_marker";

  const guestSub = {
    id: "sub_marker",
    object: "subscription",
    status: "active",
    metadata: { guest: "1" },
    customer: CUSTOMER_ID,
    items: { data: [] },
  };

  // The users insert loses to the email-unique index; the driver's error quotes
  // the address twice (the failed statement's params and the constraint detail).
  const uniqueViolation = () =>
    Object.assign(
      new Error(
        `Failed query: insert into "users" ("id", "email") values ($1, $2)\nparams: ${LIVE_ID},${MARKER_EMAIL}`,
      ),
      {
        cause: Object.assign(
          new Error(`duplicate key value violates unique constraint "users_email_unique"`),
          {
            name: "PostgresError",
            code: "23505",
            detail: `Key (email)=(${MARKER_EMAIL}) already exists.`,
          },
        ),
      },
    );

  // Every `select(...).from(...).where(...).limit(1)` of the run, in order:
  // the answers are what each lookup finds.
  function selectAnswers(...answers: unknown[][]) {
    let call = 0;
    select.mockImplementation(() => ({
      from: () => ({
        where: () => ({ limit: async () => answers[call++] ?? [] }),
      }),
    }));
  }

  function usersInsertLosesToStaleRow() {
    insert.mockImplementation((table: unknown) =>
      table === stripeEvents
        ? {
            values: () => ({
              onConflictDoNothing: () => ({
                returning: async () => [{ eventId: "evt_marker" }],
              }),
            }),
          }
        : {
            values: () => ({
              onConflictDoUpdate: async () => {
                throw uniqueViolation();
              },
              onConflictDoNothing: async () => {
                throw uniqueViolation();
              },
            }),
          },
    );
  }

  async function realClaim() {
    const actual = await vi.importActual<typeof import("@/lib/guest-checkout")>(
      "@/lib/guest-checkout",
    );
    return actual.claimGuestCheckout;
  }

  beforeEach(() => {
    // Clerk already knows the address under the live id.
    guestClaimAudit.getUserList.mockResolvedValue({ data: [{ id: LIVE_ID }] });
    usersInsertLosesToStaleRow();
  });

  it("throws the operator's alert by ids — the stale row's id and the live Clerk id — never by the buyer's address", async () => {
    // /welcome's path: the address arrives as the checkout session's email.
    // Lookups: (1) the customer-bound row, (2) the live id's own mirror row,
    // (3) the row holding the address, which is the stale one.
    selectAnswers([], [], [{ id: STALE_ID }]);
    const claim = await realClaim();

    const error = await claim(guestSub as never, { emailHint: MARKER_EMAIL }).then(
      () => null,
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(Error);
    // The address really did flow through the real claim (the fixture is dirty).
    expect(guestClaimAudit.getUserList).toHaveBeenCalledWith({
      emailAddress: [MARKER_EMAIL],
    });
    expect(render(error)).not.toContain(MARKER_EMAIL);
    const message = (error as Error).message;
    expect(message).toContain("PAY_FIRST_ALERT");
    expect(message).toContain(STALE_ID);
    expect(message).toContain(LIVE_ID);
    expect(message).toContain("manual re-key needed");
  });

  it("the Stripe webhook route prints and reports that failure without the address the Stripe customer carries", async () => {
    // The webhook's path: no hint — the claim reads the address off the Stripe
    // customer. Lookups: (1) mirrorSubscription's user by customer, then the
    // claim's three as above.
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_dummy");
    guestClaimAudit.claim.mockImplementation(
      (await realClaim()) as (...args: unknown[]) => Promise<unknown>,
    );
    guestClaimAudit.customerRetrieve.mockResolvedValue({
      id: CUSTOMER_ID,
      object: "customer",
      email: MARKER_EMAIL,
      name: MARKER_NAME,
    });
    guestClaimAudit.constructEvent.mockReturnValue({
      id: "evt_marker",
      type: "customer.subscription.created",
      data: { object: guestSub },
    });
    // The route mirrors a fresh retrieve of the subscription, not the snapshot.
    stripeRetrieve.mockResolvedValue(guestSub);
    selectAnswers([], [], [], [{ id: STALE_ID }]);
    del.mockImplementation(() => ({ where: async () => undefined }));
    const logged = captureConsole();

    const res = await stripeWebhook(
      new Request("https://matio.test/api/webhooks/stripe", {
        method: "POST",
        headers: { "stripe-signature": "t=1,v1=dummy" },
        body: "{}",
      }) as never,
    );

    // The event is handed back to Stripe for a retry (the claim is rolled back).
    expect(res.status).toBe(500);
    expect(del).toHaveBeenCalledTimes(1);
    // The claim did reach the address through the Stripe customer.
    expect(guestClaimAudit.customerRetrieve).toHaveBeenCalledWith(CUSTOMER_ID);
    expect(guestClaimAudit.getUserList).toHaveBeenCalledWith({
      emailAddress: [MARKER_EMAIL],
    });
    const sentry = sentryMessage.mock.calls.map(render).join("\n");
    for (const marker of [MARKER_EMAIL, MARKER_NAME]) {
      expect(logged()).not.toContain(marker);
      expect(sentry).not.toContain(marker);
    }
    expect(logged()).toContain("Stripe webhook handler error");
    expect(logged()).toContain("PAY_FIRST_ALERT");
    expect(logged()).toContain(STALE_ID);
    expect(logged()).toContain(LIVE_ID);
  });
});


describe("log audit · /api/v1/progress (the app's watch-progress save)", () => {
  // The body is client-controlled text headed for a uuid column; the
  // realistic worst case is a client that puts something personal where an
  // id belongs, and a driver error that quotes what it choked on.
  const EPISODE = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";

  function post(body: unknown): Parameters<typeof saveProgress>[0] {
    return { headers: new Headers(), json: async () => body } as unknown as Parameters<
      typeof saveProgress
    >[0];
  }

  it("rejects a body carrying user text without echoing it anywhere", async () => {
    const logged = captureConsole();

    const res = await saveProgress(
      post({ episodeId: MARKER_EMAIL, positionSeconds: 10, completed: false }),
    );

    expect(res.status).toBe(400);
    expect(logged()).not.toContain(MARKER_EMAIL);
    expect(JSON.stringify(await res.json())).not.toContain(MARKER_EMAIL);
    expect(select).not.toHaveBeenCalled();
  });

  it("lets a database failure surface without logging what the driver quoted", async () => {
    vi.stubEnv("DATABASE_URL", MARKER_DATABASE_URL);
    select.mockImplementation(() => {
      throw new Error(`could not connect to ${MARKER_DATABASE_URL}`);
    });
    const logged = captureConsole();

    await expect(
      saveProgress(post({ episodeId: EPISODE, positionSeconds: 10, completed: false })),
    ).rejects.toThrow();

    // The route itself writes nothing to the console — the failure is the
    // framework's to report, through the Sentry scrubbers audited above.
    expect(logged()).not.toContain(MARKER_SECRET);
    expect(logged()).not.toContain("db.example.invalid");
  });

  it("lets a failed WRITE surface without logging the row the driver quoted", async () => {
    // The lookup succeeds and the upsert itself fails — the postgres driver
    // echoes the statement it choked on, values included. A seeded identity
    // in that echo must not reach the console any more than the URL did.
    vi.stubEnv("DATABASE_URL", MARKER_DATABASE_URL);
    const lookup = {
      from: () => lookup,
      innerJoin: () => lookup,
      where: () => lookup,
      limit: async () => [
        { id: EPISODE, showId: "show_1", access: "free", durationSeconds: 600 },
      ],
    };
    select.mockImplementation(() => lookup);
    insert.mockImplementation(() => {
      throw new Error(
        `insert into watch_progress (user_id, episode_id) values ('${MARKER_NAME} <${MARKER_EMAIL}>', '${EPISODE}') — ${MARKER_DATABASE_URL}`,
      );
    });
    const logged = captureConsole();

    await expect(
      saveProgress(post({ episodeId: EPISODE, positionSeconds: 10, completed: false })),
    ).rejects.toThrow();

    expect(insert).toHaveBeenCalled(); // the fixture reached the write
    for (const marker of [MARKER_EMAIL, MARKER_NAME, MARKER_SECRET, "db.example.invalid"]) {
      expect(logged()).not.toContain(marker);
    }
  });

  it("logs a users-row heal that did not take by ids only — never the synced address or the quoted row (#303)", async () => {
    // A foreign-key failure sends the save through getOrSyncCurrentUser
    // (mocked above: a user carrying MARKER_EMAIL) and one retry. Here the
    // retry fails the same way, so the route answers 503 and logs the one
    // line this path writes — the driver's echo and the synced user's
    // address both within reach of it.
    vi.stubEnv("DATABASE_URL", MARKER_DATABASE_URL);
    const lookup = {
      from: () => lookup,
      innerJoin: () => lookup,
      where: () => lookup,
      limit: async () => [
        { id: EPISODE, showId: "show_1", access: "free", durationSeconds: 600 },
      ],
    };
    select.mockImplementation(() => lookup);
    insert.mockImplementation(() => {
      throw Object.assign(
        new Error(
          `insert into watch_progress (user_id) values ('${MARKER_NAME} <${MARKER_EMAIL}>') — ${MARKER_DATABASE_URL}`,
        ),
        { cause: Object.assign(new Error(`fk violation for ${MARKER_EMAIL}`), { code: "23503" }) },
      );
    });
    const logged = captureConsole();

    const res = await saveProgress(
      post({ episodeId: EPISODE, positionSeconds: 10, completed: false }),
    );

    expect(res.status).toBe(503);
    expect(logged()).toContain("users mirror not healed"); // the line was written
    expect(logged()).toContain("user_1");
    for (const marker of [MARKER_EMAIL, MARKER_NAME, MARKER_SECRET, "db.example.invalid"]) {
      expect(logged()).not.toContain(marker);
    }
  });
});

describe("log audit · /api/v1/watch-segments (the app's retention flush)", () => {
  // Same threat model as the progress save — client text where an id
  // belongs, a driver that quotes the row — plus the ONE place this path
  // logs on its own: a failed progress credit after the counter landed.
  const EPISODE = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";

  function post(body: unknown): Parameters<typeof saveSegments>[0] {
    return { headers: new Headers(), json: async () => body } as unknown as Parameters<
      typeof saveSegments
    >[0];
  }

  const lookup = {
    from: () => lookup,
    innerJoin: () => lookup,
    where: () => lookup,
    limit: async () => [{ id: EPISODE, showId: "show_1", access: "free", durationSeconds: 600 }],
  };

  it("rejects a body carrying user text without echoing it anywhere", async () => {
    const logged = captureConsole();

    const res = await saveSegments(post({ episodeId: MARKER_EMAIL, buckets: [1] }));

    expect(res.status).toBe(400);
    expect(logged()).not.toContain(MARKER_EMAIL);
    expect(JSON.stringify(await res.json())).not.toContain(MARKER_EMAIL);
    expect(select).not.toHaveBeenCalled();
  });

  it("lets a failed counter upsert surface without logging the row the driver quoted", async () => {
    vi.stubEnv("DATABASE_URL", MARKER_DATABASE_URL);
    select.mockImplementation(() => lookup);
    insert.mockImplementation(() => {
      throw new Error(
        `insert into watch_segments (episode_id, day, bucket) values ('${EPISODE}', '${MARKER_NAME} <${MARKER_EMAIL}>', 1) — ${MARKER_DATABASE_URL}`,
      );
    });
    const logged = captureConsole();

    await expect(saveSegments(post({ episodeId: EPISODE, buckets: [1] }))).rejects.toThrow();

    expect(insert).toHaveBeenCalled(); // the fixture reached the counter write
    for (const marker of [MARKER_EMAIL, MARKER_NAME, MARKER_SECRET, "db.example.invalid"]) {
      expect(logged()).not.toContain(marker);
    }
  });

  it("logs a failed progress credit by ids only — never the statement the driver quoted", async () => {
    // The counter landed; the credit fell over. The route answers 200 (a
    // retry would inflate views) and writes ONE warning — which must carry
    // the ids and nothing the driver echoed.
    vi.stubEnv("DATABASE_URL", MARKER_DATABASE_URL);
    select.mockImplementation(() => lookup);
    insert.mockImplementation(() => ({
      values: () => ({ onConflictDoUpdate: async () => undefined }),
    }));
    update.mockImplementation(() => ({
      set: () => ({
        where: async () => {
          throw new Error(
            `update watch_progress set total_watched_seconds = 30 where user_id = '${MARKER_NAME} <${MARKER_EMAIL}>' — ${MARKER_DATABASE_URL}`,
          );
        },
      }),
    }));
    const logged = captureConsole();

    const res = await saveSegments(post({ episodeId: EPISODE, buckets: [1, 2, 3] }));

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ ok: true, accepted: 3 });
    expect(update).toHaveBeenCalled(); // the fixture reached the credit
    expect(logged()).toContain(EPISODE); // the id IS logged — that is the point of the line
    for (const marker of [MARKER_EMAIL, MARKER_NAME, MARKER_SECRET, "db.example.invalid"]) {
      expect(logged()).not.toContain(marker);
    }
  });
});

describe("log audit · the playback-token routes' funnel writes (#305)", () => {
  // Both token routes (the app's POST /api/v1/playback-token and the web's
  // GET /api/playback-token) mint a trial_sessions row on a free episode and
  // stamp the sign-up wall on it on a member episode — STRICTLY best-effort:
  // a failure is swallowed and warned about, playback goes on. The realistic
  // worst case is a driver error: Drizzle's wrapper repeats the statement
  // with its params — the anonymous identity (the app's device UUID, the
  // web's trial cookie) and the HMAC of the viewer's IP. Only the show and
  // episode ids may come out.
  const EPISODE = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
  const SHOW = "show_1";
  const MARKERS = [MARKER_IDENTITY, MARKER_IP_HASH, MARKER_SECRET, "db.example.invalid"];

  function driverError(statement: string) {
    // Drizzle's own layout: the statement, a newline, then `params: <list>`.
    const text = `${statement}\nparams: ${MARKER_IDENTITY},${SHOW},${MARKER_IP_HASH} — ${MARKER_DATABASE_URL}`;
    const cause = Object.assign(new Error(text), { name: "PostgresError", code: "57P01" });
    return Object.assign(new Error(`Failed query: ${text}`), {
      name: "DrizzleQueryError",
      cause,
    });
  }
  const MINT = 'insert into "trial_sessions" ("session_token", "show_id", "ip_hash") values ($1, $2, $3)';
  const STAMP = 'update "trial_sessions" set "signup_wall_at" = now() where "session_token" = $1 and "show_id" = $2';
  const FIND = 'select "expires_at" from "trial_sessions" where ("session_token" = $1 and "show_id" = $2)';

  /** The episode lookup both routes open with: a ready episode of a published show. */
  function episodeRow(access: "free" | "member") {
    const chain = {
      from: () => chain,
      innerJoin: () => chain,
      where: () => chain,
      limit: async () => [{ playbackId: "pb_dummy", showId: SHOW, access }],
    };
    select.mockImplementation(() => chain);
  }

  function appRequest(): Parameters<typeof appPlaybackToken>[0] {
    return {
      headers: new Headers({
        "x-matio-device-id": MARKER_IDENTITY,
        "x-vercel-forwarded-for": "203.0.113.9",
      }),
      json: async () => ({ episodeId: EPISODE }),
    } as unknown as Parameters<typeof appPlaybackToken>[0];
  }

  function webRequest(episodeId: string): Parameters<typeof webPlaybackToken>[0] {
    const url = new URL("https://matio.tv/api/playback-token");
    url.searchParams.set("episode_id", episodeId);
    return {
      nextUrl: url,
      cookies: { get: () => undefined },
      headers: new Headers({ "x-vercel-forwarded-for": "203.0.113.9" }),
    } as unknown as Parameters<typeof webPlaybackToken>[0];
  }

  beforeEach(() => {
    // Paid mode — the episode's own tier decides, as in production today —
    // and an anonymous viewer, the only one these writes exist for.
    vi.stubEnv("PAYMENTS_ENABLED", "1");
    walletAudit.authUserId = null;
    tokenAudit.trialCookie = MARKER_IDENTITY;
    tokenAudit.find.mockResolvedValue(null);
  });

  it("app, free episode: a failed trial mint is logged by show and episode id — never the device id, the IP hash or the database URL", async () => {
    episodeRow("free");
    tokenAudit.mint.mockRejectedValue(driverError(MINT));
    const logged = captureConsole();

    const res = await appPlaybackToken(appRequest());

    expect(res.status).toBe(200); // playback is never the price of a tracking failure
    // The fixture is honest: the device id really was in the failed write.
    expect(tokenAudit.mint).toHaveBeenCalledWith(
      expect.objectContaining({ sessionToken: MARKER_IDENTITY }),
    );
    for (const marker of MARKERS) expect(logged()).not.toContain(marker);
    expect(logged()).toContain(
      `[v1/playback-token] free tracking skipped {"showId":"${SHOW}","episodeId":"${EPISODE}"}`,
    );
  });

  it("app, member episode: a failed sign-up-wall stamp is logged by show and episode id only", async () => {
    episodeRow("member");
    tokenAudit.stamp.mockRejectedValue(driverError(STAMP));
    const logged = captureConsole();

    const res = await appPlaybackToken(appRequest());

    expect(res.status).toBe(403);
    expect(tokenAudit.stamp).toHaveBeenCalledWith(MARKER_IDENTITY, SHOW);
    for (const marker of MARKERS) expect(logged()).not.toContain(marker);
    expect(logged()).toContain(
      `[v1/playback-token] signup-wall stamp skipped {"showId":"${SHOW}","episodeId":"${EPISODE}"}`,
    );
  });

  it("web, free episode: a failed trial mint is logged by show and episode id — never the trial cookie, the IP hash or the database URL", async () => {
    episodeRow("free");
    tokenAudit.mint.mockRejectedValue(driverError(MINT));
    const logged = captureConsole();

    const res = await webPlaybackToken(webRequest(EPISODE));

    expect(res.status).toBe(200);
    expect(tokenAudit.mint).toHaveBeenCalledWith(
      expect.objectContaining({ sessionToken: MARKER_IDENTITY }),
    );
    for (const marker of MARKERS) expect(logged()).not.toContain(marker);
    expect(logged()).toContain(
      `[playback-token] free-tier tracking skipped {"showId":"${SHOW}","episodeId":"${EPISODE}"}`,
    );
  });

  it("web, member episode: a failed sign-up-wall stamp is logged by show and episode id only", async () => {
    episodeRow("member");
    tokenAudit.stamp.mockRejectedValue(driverError(STAMP));
    const logged = captureConsole();

    const res = await webPlaybackToken(webRequest(EPISODE));

    expect(res.status).toBe(403);
    expect(tokenAudit.stamp).toHaveBeenCalledWith(MARKER_IDENTITY, SHOW);
    for (const marker of MARKERS) expect(logged()).not.toContain(marker);
    expect(logged()).toContain(
      `[playback-token] signup-wall stamp skipped {"showId":"${SHOW}","episodeId":"${EPISODE}"}`,
    );
  });

  // #326 → #462. The legacy 60-second preview (an all-subscriber show, paid
  // mode) used to read and write trial_sessions as the access decision, and a
  // failure there quoted the statement WITH its params. The preview is gone:
  // neither route reads or mints a trial row for a subscriber episode any
  // more — an anonymous request on either is the sign-up ask, whose only
  // write is the wall stamp (its failure is logged by ids). Pinned with a
  // store that fails the way the driver does — nothing it would quote may
  // reach the log, the body or Sentry.
  function subscriberEpisodeRow() {
    const chain = {
      from: () => chain,
      innerJoin: () => chain,
      where: () => chain,
      limit: async () => [{ playbackId: "pb_dummy", showId: SHOW, access: "subscriber" }],
    };
    select.mockImplementation(() => chain);
  }

  it.each([
    {
      name: "app",
      reason: "signup_required",
      call: () => appPlaybackToken(appRequest()),
    },
    {
      name: "web",
      reason: "signup_required",
      call: () => webPlaybackToken(webRequest(EPISODE)),
    },
  ] as const)(
    "$name, subscriber episode: no preview — 403 $reason, the trial lookup and mint never run, nothing quoted reaches the log",
    async ({ reason, call }) => {
      subscriberEpisodeRow();
      tokenAudit.find.mockRejectedValue(driverError(FIND));
      tokenAudit.mint.mockRejectedValue(driverError(MINT));
      tokenAudit.stamp.mockRejectedValue(driverError(STAMP));
      const logged = captureConsole();

      const res = await call();
      const body = JSON.stringify(await res.json());

      expect(res.status).toBe(403);
      expect(body).toContain(reason);
      expect(tokenAudit.find).not.toHaveBeenCalled();
      expect(tokenAudit.mint).not.toHaveBeenCalled();
      expect(logged()).not.toContain("trial store failed");
      for (const marker of MARKERS) {
        expect(logged()).not.toContain(marker);
        expect(body).not.toContain(marker);
      }
      expect(sentryMessage).not.toHaveBeenCalled();
    },
  );


  it("web: an episode_id that is not an id is refused before the query — Postgres would quote it back, and the framework logs that", async () => {
    // What the driver does with text bound for a uuid column: refuse it,
    // quoting the value. The route would throw it to the framework's logger.
    const typed = `${MARKER_NAME} <${MARKER_EMAIL}>`;
    select.mockImplementation(() => {
      throw Object.assign(new Error(`invalid input syntax for type uuid: "${typed}"`), {
        name: "PostgresError",
        code: "22P02",
      });
    });
    const logged = captureConsole();

    const res = await webPlaybackToken(webRequest(typed));
    const body = JSON.stringify(await res.json());

    expect(res.status).toBe(400);
    expect(select).not.toHaveBeenCalled();
    for (const marker of [MARKER_EMAIL, MARKER_NAME]) {
      expect(logged()).not.toContain(marker);
      expect(body).not.toContain(marker);
    }
  });
});

describe("log audit · Stripe subscription mirror (CAPI identity scrub, #165)", () => {
  // The one place the project holds a raw IP: the Purchase snapshot in the
  // subscription's Stripe metadata, erased right after the event. The worst
  // case this path logs is the erase itself failing with an error that quotes
  // the request — values included — while the users row it just read carries
  // the address. Only the subscription id may come out.
  const MARKER_IP = "203.0.113.77";
  const MARKER_UA = "Mozilla/5.0 (LeakMarker; rv:1.0)";
  const SUB_ID = "sub_marker";

  function selectChain(rows: unknown[]) {
    const chain = {
      from: () => chain,
      where: () => chain,
      limit: async () => rows,
    };
    return chain;
  }

  it("logs a failed scrub by subscription id only — never the IP, the UA or the address", async () => {
    vi.stubEnv("STRIPE_PRICE_MONTHLY", "price_monthly_dummy");
    select
      .mockImplementationOnce(() => selectChain([{ id: "user_1", email: MARKER_EMAIL }]))
      .mockImplementationOnce(() => selectChain([])) // no prior row: the Purchase moment
      .mockImplementationOnce(() => selectChain([])); // the duplicate guard: no other access-granting row
    insert.mockImplementation(() => ({
      values: () => ({ onConflictDoUpdate: async () => undefined }),
    }));
    update.mockImplementation(() => ({ set: () => ({ where: async () => undefined }) }));
    const stripeMessage = `Invalid metadata on ${SUB_ID}: capi_ip=${MARKER_IP} capi_ua=${MARKER_UA}`;
    expect(stripeMessage).toContain(MARKER_IP); // the fixture must be dirty
    stripeUpdate.mockRejectedValue(new Error(stripeMessage));
    const logged = captureConsole();

    await mirrorSubscription({
      id: SUB_ID,
      customer: "cus_marker",
      status: "active",
      trial_start: null,
      cancel_at_period_end: false,
      cancel_at: null,
      metadata: { capi_consent: "1", capi_ip: MARKER_IP, capi_ua: MARKER_UA },
      items: {
        data: [
          {
            price: { id: "price_monthly_dummy", unit_amount: 3800, currency: "usd" },
            current_period_end: 1_900_000_000,
          },
        ],
      },
    } as never);

    expect(stripeUpdate).toHaveBeenCalledTimes(1); // the fixture reached the scrub
    for (const marker of [MARKER_IP, MARKER_UA, MARKER_EMAIL]) {
      expect(logged()).not.toContain(marker);
    }
    // What it DOES log: the subscription id, enough to re-run the sweep by hand.
    expect(logged()).toContain(SUB_ID);
  });

  it("logs a Purchase / subscribe_succeeded send that THREW by class only — not the request the error carries", async () => {
    vi.stubEnv("STRIPE_PRICE_MONTHLY", "price_monthly_dummy");
    select
      .mockImplementationOnce(() => selectChain([{ id: "user_1", email: MARKER_EMAIL }]))
      .mockImplementationOnce(() => selectChain([])) // no prior row: the Purchase moment
      .mockImplementationOnce(() => selectChain([])); // the duplicate guard: no other access-granting row
    insert.mockImplementation(() => ({
      values: () => ({ onConflictDoUpdate: async () => undefined }),
    }));
    update.mockImplementation(() => ({ set: () => ({ where: async () => undefined }) }));
    // The clients promise never to throw; if one ever does, its error may hang
    // the outgoing request on itself, the way fetch-style errors do.
    const carrying = (name: string) =>
      Object.assign(new Error("request failed"), {
        name,
        request: { body: { email: MARKER_EMAIL, client_ip_address: MARKER_IP } },
        cause: new Error(`while sending for ${MARKER_UA}`),
      });
    walletAudit.capiSend.mockRejectedValueOnce(carrying("FetchError"));
    walletAudit.posthogCapture.mockRejectedValueOnce(carrying("PostHogFetchError"));
    const logged = captureConsole();

    await mirrorSubscription({
      id: SUB_ID,
      customer: "cus_marker",
      status: "active",
      trial_start: null,
      cancel_at_period_end: false,
      cancel_at: null,
      metadata: { capi_consent: "1", ph_consent: "1" },
      items: {
        data: [
          {
            price: { id: "price_monthly_dummy", unit_amount: 2500, currency: "usd" },
            current_period_end: 1_900_000_000,
          },
        ],
      },
    } as never);

    expect(walletAudit.capiSend).toHaveBeenCalledTimes(1);
    expect(walletAudit.posthogCapture).toHaveBeenCalledTimes(1);
    for (const marker of [MARKER_IP, MARKER_UA, MARKER_EMAIL]) {
      expect(logged()).not.toContain(marker);
    }
    expect(logged()).toContain("Meta CAPI Purchase threw");
    expect(logged()).toContain("PostHog subscribe_succeeded threw");
    expect(logged()).toContain("FetchError");
    expect(logged()).toContain("PostHogFetchError");
    expect(logged()).toContain(SUB_ID);
  });
});

describe("log audit · Stripe mirror — unrecognised price and the duplicate guard (#514, #515 №108)", () => {
  // The users row the mirror reads carries the address, and a webhook payload
  // can carry the customer expanded — address and name included. Every line
  // below reports a money problem to the operator; ids are what they act on.
  function selectChain(rows: unknown[]) {
    const chain = {
      from: () => chain,
      where: () => chain,
      limit: async () => rows,
    };
    return chain;
  }

  const dirtySub = (over: Record<string, unknown> = {}) =>
    ({
      id: "sub_marker",
      customer: {
        id: "cus_marker",
        object: "customer",
        email: MARKER_EMAIL,
        name: MARKER_NAME,
      },
      status: "active",
      start_date: 1_800_000_000,
      cancel_at_period_end: false,
      cancel_at: null,
      metadata: {},
      items: {
        data: [
          {
            price: { id: "price_marker_retired", unit_amount: 2500, currency: "usd" },
            current_period_end: 1_900_000_000,
          },
        ],
      },
      ...over,
    }) as never;

  beforeEach(() => {
    vi.stubEnv("STRIPE_PRICE_MONTHLY", "price_monthly_dummy");
    insert.mockImplementation(() => ({
      values: () => ({ onConflictDoUpdate: async () => undefined }),
    }));
    update.mockImplementation(() => ({ set: () => ({ where: async () => undefined }) }));
  });

  function expectIdsOnly(text: string) {
    for (const marker of [MARKER_EMAIL, MARKER_NAME]) {
      expect(text).not.toContain(marker);
    }
  }

  it("a NEW subscription on an unknown price: the alert line and the Sentry message carry ids only", async () => {
    select
      .mockImplementationOnce(() => selectChain([{ id: "user_1", email: MARKER_EMAIL }]))
      .mockImplementationOnce(() => selectChain([])); // no prior row
    const logged = captureConsole();

    await mirrorSubscription(dirtySub());

    const sentry = sentryMessage.mock.calls.map(render).join("\n");
    expect(logged()).toContain("STRIPE_MIRROR_ALERT unknown price");
    expect(sentry).toContain("STRIPE_MIRROR_ALERT unknown price");
    for (const id of ["sub_marker", "price_marker_retired", "cus_marker"]) {
      expect(logged()).toContain(id);
      expect(sentry).toContain(id);
    }
    expectIdsOnly(logged());
    expectIdsOnly(sentry);
  });

  it("an EXISTING row on an unknown price: the degraded-mirror warning carries ids only", async () => {
    select
      .mockImplementationOnce(() => selectChain([{ id: "user_1", email: MARKER_EMAIL }]))
      .mockImplementationOnce(() =>
        selectChain([{ status: "active", plan: "monthly", tier: "standard" }]),
      );
    const logged = captureConsole();

    await mirrorSubscription(dirtySub());

    expect(logged()).toContain("unrecognised price");
    expect(logged()).toContain("sub_marker");
    expect(logged()).toContain("price_marker_retired");
    expectIdsOnly(logged());
    expect(sentryMessage).not.toHaveBeenCalled();
  });

  it("a membership price that names no tier (#537): the warning carries ids only", async () => {
    select
      .mockImplementationOnce(() => selectChain([{ id: "user_1", email: MARKER_EMAIL }]))
      .mockImplementationOnce(() =>
        selectChain([{ status: "active", plan: "monthly", tier: "premium" }]),
      );
    const logged = captureConsole();

    await mirrorSubscription(
      dirtySub({
        // The subscription's own metadata is data too; it must not be echoed.
        metadata: { attr_first_campaign: MARKER_NAME },
        items: {
          data: [
            {
              price: {
                id: "price_marker_untiered",
                unit_amount: 1499,
                currency: "usd",
                metadata: { plan: "monthly", nickname: MARKER_EMAIL },
              },
              current_period_end: 1_900_000_000,
            },
          ],
        },
      }),
    );

    expect(logged()).toContain("membership price carries no tier");
    expect(logged()).toContain("sub_marker");
    expect(logged()).toContain("price_marker_untiered");
    expectIdsOnly(logged());
    expect(sentryMessage).not.toHaveBeenCalled();
  });

  it("closing a stale row the duplicate guard found: the line carries ids and Stripe's status only", async () => {
    select
      .mockImplementationOnce(() => selectChain([{ id: "user_1", email: MARKER_EMAIL }]))
      .mockImplementationOnce(() => selectChain([])) // no prior row: a transition into access
      .mockImplementationOnce(() =>
        selectChain([{ id: "row_other", stripeSubscriptionId: "sub_other" }]),
      );
    stripeRetrieve.mockResolvedValue(
      dirtySub({ id: "sub_other", status: "canceled" }),
    );
    const logged = captureConsole();

    await mirrorSubscription(
      dirtySub({
        items: {
          data: [
            {
              price: { id: "price_monthly_dummy", unit_amount: 2500, currency: "usd" },
              current_period_end: 1_900_000_000,
            },
          ],
        },
      }),
    );

    expect(logged()).toContain("stale access-granting row closed");
    for (const id of ["user_1", "row_other", "sub_other", "canceled"]) {
      expect(logged()).toContain(id);
    }
    expectIdsOnly(logged());
  });

  it.each([
    ["signed-in", {}],
    ["guest", { guest: "1" }],
  ] as const)(
    "a %s duplicate of a live subscription: the alert line and the Sentry message name ids only",
    async (_kind, metadata) => {
      select
        .mockImplementationOnce(() => selectChain([{ id: "user_1", email: MARKER_EMAIL }]))
        .mockImplementationOnce(() => selectChain([]))
        .mockImplementationOnce(() =>
          selectChain([{ id: "row_other", stripeSubscriptionId: "sub_other" }]),
        );
      stripeRetrieve.mockResolvedValue(dirtySub({ id: "sub_other", status: "active" }));
      const logged = captureConsole();

      await expect(
        mirrorSubscription(
          dirtySub({
            metadata,
            items: {
              data: [
                {
                  price: { id: "price_monthly_dummy", unit_amount: 2500, currency: "usd" },
                  current_period_end: 1_900_000_000,
                },
              ],
            },
          }),
        ),
      ).resolves.toBeUndefined();

      expect(insert).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
      // The operator's signal for a real double purchase, in the runtime log
      // and in Sentry.
      const sentry = sentryMessage.mock.calls.map(render).join("\n");
      expect(logged()).toContain("PAY_FIRST_ALERT SUBSCRIPTION DUPLICATE");
      expect(sentry).toContain("PAY_FIRST_ALERT SUBSCRIPTION DUPLICATE");
      for (const id of ["user_1", "row_other", "sub_other", "sub_marker", "cus_marker"]) {
        expect(logged()).toContain(id);
        expect(sentry).toContain(id);
      }
      expectIdsOnly(logged());
      expectIdsOnly(sentry);
    },
  );
});

describe("log audit · subject-access export summary (scripts/export-user-data.ts, #163)", () => {
  // The export FILE is the person's data by definition — the address, the
  // name, the billing address are supposed to be in it. What the script
  // prints to the operator's terminal (and what lands in a shell log) is
  // the summary, and that may carry counts and ids only. Two worst cases:
  // a full export where every vendor answered, and a run where every vendor
  // failed with an error that quotes the address back.
  const MARKER_STREET = "42 Leak Marker Street";
  const USER_ID = "user_marker";

  function seededRows() {
    return {
      users: [
        {
          id: USER_ID,
          email: MARKER_EMAIL,
          role: "user",
          stripeCustomerId: "cus_marker",
          createdAt: new Date("2026-01-01T00:00:00Z"),
          signupOrigin: "clerk_signup",
          country: "ES",
          attributionFirstSource: null,
          attributionFirstMedium: null,
          attributionFirstCampaign: null,
          attributionLastSource: null,
          attributionLastMedium: null,
          attributionLastCampaign: null,
        },
      ],
      subscriptions: [],
      watch_progress: [],
      watch_days: [],
      trial_sessions: [],
      visitors: [],
      visitor_days: [],
      show_reminders: [{ id: "rem_marker", email: MARKER_EMAIL }],
      // A story idea (#297): the author, the address and the story itself.
      idea_submissions: [
        {
          id: "idea_marker",
          kind: "new_series",
          authorName: MARKER_NAME,
          email: MARKER_EMAIL,
          logline: "What if a banished postman had one last letter to deliver?",
          story: MARKER_STORY,
        },
      ],
      // A job application (#376): the candidate's name, address, links and
      // their own words.
      job_applications: [
        {
          id: "job_marker",
          position: "ai-creator",
          fullName: MARKER_NAME,
          email: MARKER_EMAIL,
          location: MARKER_STREET,
          linkedinUrl: `https://www.linkedin.com/in/${MARKER_NAME.replace(" ", "-")}`,
          message: MARKER_STORY,
        },
      ],
    } as unknown as Parameters<typeof assembleUserExport>[0]["rows"];
  }

  it("summarises a full export by counts and ids — never the address, the name or the street", async () => {
    const result = await assembleUserExport({
      userId: USER_ID,
      rows: seededRows(),
      clients: {
        clerk: {
          users: {
            getUser: async () => ({
              id: USER_ID,
              emailAddresses: [{ emailAddress: MARKER_EMAIL, verification: { status: "verified" } }],
              firstName: "Leak",
              lastName: "Marker",
              createdAt: 1,
              lastSignInAt: null,
            }),
          },
        },
        stripe: {
          customers: {
            retrieve: async (id) => ({
              id,
              email: MARKER_EMAIL,
              name: MARKER_NAME,
              address: { line1: MARKER_STREET, city: "Madrid", country: "ES" },
              created: 1,
            }),
          },
          invoices: {
            list: async function* () {
              yield { id: "in_marker", number: "0001", currency: "usd", status: "paid" };
            },
          },
        },
        posthog: {
          runHogQL: async (query) =>
            query.startsWith("SELECT event,")
              ? [["$pageview", "t", JSON.stringify({ $current_url: `https://matio.tv/?email=${MARKER_EMAIL}` })]]
              : [["person-marker", "t", true, JSON.stringify({ email: MARKER_EMAIL, name: MARKER_NAME })]],
        },
      },
    });
    // The document itself has to be dirty, or the summary check proves nothing.
    const document = JSON.stringify(result);
    for (const marker of [MARKER_EMAIL, MARKER_NAME, MARKER_STREET]) {
      expect(document).toContain(marker);
    }

    const summary = summarizeExport(result);

    for (const marker of [MARKER_EMAIL, MARKER_NAME, MARKER_STREET, "Leak"]) {
      expect(summary).not.toContain(marker);
    }
    // What it DOES print: the subject id and the counts.
    expect(summary).toContain(USER_ID);
    expect(summary).toContain("show_reminders=1");
    expect(summary).toContain("stripe=received (invoices=1)");
  });

  it("counts the story ideas (#297) in the summary — idea_submissions=1, never the author, the address or the story", async () => {
    const result = await assembleUserExport({
      userId: USER_ID,
      rows: seededRows(),
      clients: {},
    });
    // The file carries the idea — it is the person's data by definition.
    const document = JSON.stringify(result.database.idea_submissions);
    for (const marker of [MARKER_EMAIL, MARKER_NAME, MARKER_STORY]) {
      expect(document).toContain(marker);
    }

    const summary = summarizeExport(result);

    for (const marker of [MARKER_EMAIL, MARKER_NAME, MARKER_STORY, "postman"]) {
      expect(summary).not.toContain(marker);
    }
    expect(summary).toContain("idea_submissions=1");
  });

  it("counts the job applications (#376) in the summary — job_applications=1, never the candidate, the address, the city or the message", async () => {
    const result = await assembleUserExport({
      userId: USER_ID,
      rows: seededRows(),
      clients: {},
    });
    const document = JSON.stringify(result.database.job_applications);
    for (const marker of [MARKER_EMAIL, MARKER_NAME, MARKER_STORY, MARKER_STREET]) {
      expect(document).toContain(marker);
    }

    const summary = summarizeExport(result);

    for (const marker of [MARKER_EMAIL, MARKER_NAME, MARKER_STORY, MARKER_STREET, "linkedin"]) {
      expect(summary).not.toContain(marker);
    }
    expect(summary).toContain("job_applications=1");
  });

  it("keeps a vendor's error text out of the notes and the summary", async () => {
    // Clerk and Stripe quote request parameters in their messages; a naive
    // `err.message` in a note would put the address into the file's notes
    // AND onto the terminal.
    const quoted = (name: string) =>
      Object.assign(new Error(`No such customer for ${MARKER_NAME} <${MARKER_EMAIL}>`), {
        name,
        statusCode: 404,
      });
    const result = await assembleUserExport({
      userId: USER_ID,
      rows: seededRows(),
      clients: {
        clerk: { users: { getUser: async () => { throw quoted("ClerkAPIResponseError"); } } },
        stripe: {
          customers: { retrieve: async () => { throw quoted("StripeInvalidRequestError"); } },
          invoices: { list: async function* () {} },
        },
        posthog: { runHogQL: async () => { throw quoted("Error"); } },
      },
    });

    expect(result.processors).toEqual({ clerk: null, stripe: null, posthog: null });
    const notes = result.notes.join("\n");
    const summary = summarizeExport(result);
    for (const marker of [MARKER_EMAIL, MARKER_NAME]) {
      expect(notes).not.toContain(marker);
      expect(summary).not.toContain(marker);
    }
    // What it DOES keep: the error's name and status, enough to know what to retry.
    expect(notes).toContain("StripeInvalidRequestError/404");
  });
});

describe("log audit · wallet checkout-intent reporting (#214)", () => {
  // The paywall wallet reports InitiateCheckout / checkout_started when the
  // buyer confirms. Every vendor step on that path can fail with a message that
  // quotes what was sent, and the users row it reads holds the address. Only
  // step names, error classes, codes and statuses may come out.
  const quoted = (name: string) =>
    Object.assign(new Error(`rejected ${MARKER_NAME} <${MARKER_EMAIL}>`), {
      name,
      code: "marker_code",
      statusCode: 400,
    });

  beforeEach(() => {
    vi.stubEnv("PAYMENTS_ENABLED", "1");
    vi.stubEnv("WALLET_EXPRESS_CHECKOUT", "1");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://matio.tv");
    walletAudit.consent = serializeConsent({
      necessary: true,
      marketing: true,
      ts: 0,
      v: CONSENT_VERSION,
    });
    const chain = {
      from: () => chain,
      where: () => chain,
      limit: async () => [{ email: MARKER_EMAIL }],
    };
    select.mockImplementation(() => chain);
  });

  it("logs failed vendor calls by step and class — never the buyer's address", async () => {
    walletAudit.capiRead.mockRejectedValueOnce(quoted("CapiIdentityError"));
    walletAudit.capiSend.mockRejectedValueOnce(quoted("FetchError"));
    walletAudit.posthogCapture.mockRejectedValueOnce(quoted("PostHogError"));
    const logged = captureConsole();

    await reportWalletCheckoutStarted("cs_test_marker");

    for (const marker of [MARKER_EMAIL, MARKER_NAME]) {
      expect(logged()).not.toContain(marker);
    }
    // What it DOES log: which step failed, and the vendor's class and code.
    expect(logged()).toContain("walletCheckout: CAPI identity capture failed");
    expect(logged()).toContain("startCheckout: CAPI InitiateCheckout threw");
    expect(logged()).toContain("startCheckout: PostHog checkout_started threw");
    expect(logged()).toContain("marker_code");
  });

  it("logs a failure that escapes the vendor calls by class, not by message", async () => {
    // A synchronous throw skips the per-call catches and reaches the outer one.
    walletAudit.posthogCapture.mockImplementationOnce(() => {
      throw quoted("PostHogError");
    });
    const logged = captureConsole();

    await reportWalletCheckoutStarted("cs_test_marker");

    for (const marker of [MARKER_EMAIL, MARKER_NAME]) {
      expect(logged()).not.toContain(marker);
    }
    expect(logged()).toContain("walletCheckout: checkout-intent reporting threw");
    expect(logged()).toContain("PostHogError");
  });
});

describe("log audit · checkout session builder (prepareAuthCheckout, #214)", () => {
  // The one checkout log line the wallet cases above cannot reach: the CAPI
  // identity capture inside the builder that /checkout and the wallet share.
  // The signed-in user it works with carries the address.
  beforeEach(() => {
    vi.stubEnv("PAYMENTS_ENABLED", "1");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://matio.tv");
    vi.stubEnv("NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY", "pk_test_dummy");
    vi.stubEnv("STRIPE_PRICE_MONTHLY", "price_dummy");
    walletAudit.consent = serializeConsent({
      necessary: true,
      marketing: true,
      ts: 0,
      v: CONSENT_VERSION,
    });
    // No existing access-granting row, so the builder proceeds past layer 1.
    const chain = { from: () => chain, where: () => chain, limit: async () => [] };
    select.mockImplementation(() => chain);
  });

  it("logs a failed CAPI identity capture by class — never the buyer's address", async () => {
    walletAudit.capiRead.mockRejectedValueOnce(
      Object.assign(new Error(`rejected ${MARKER_NAME} <${MARKER_EMAIL}>`), {
        name: "CapiIdentityError",
        code: "marker_code",
      }),
    );
    const logged = captureConsole();

    const res = await createAuthCheckoutSession({ show: null, ep: null, resume: null });

    expect(res.kind).toBe("embedded");
    for (const marker of [MARKER_EMAIL, MARKER_NAME]) {
      expect(logged()).not.toContain(marker);
    }
    expect(logged()).toContain("startCheckout: CAPI identity capture failed");
    expect(logged()).toContain("marker_code");
  });

  it("logs a refused (rate-limited) checkout by user id only — never the buyer's address (#227)", async () => {
    walletAudit.rateLimited.mockResolvedValueOnce(true);
    const logged = captureConsole();

    const err = await createAuthCheckoutSession({
      show: null,
      ep: null,
      resume: null,
    }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(CheckoutRateLimitedError);
    for (const marker of [MARKER_EMAIL, MARKER_NAME]) {
      expect(logged()).not.toContain(marker);
      // The /checkout dispatcher maps it to a rate_limited code (#233), so
      // it no longer reaches the client or Sentry as a rejection; it
      // carries no data either way.
      expect(render(err)).not.toContain(marker);
    }
    expect(logged()).toContain("startCheckout: rate limited");
    expect(logged()).toContain("user_1");
  });
});

describe("log audit · checkout tier price drift (#537)", () => {
  // After every create the builders compare the session's subtotal with the
  // tier table and log a disagreement. The session Stripe hands back carries
  // the buyer's details next to the amount, and the signed-in user carries
  // the address; only the tier key and ids may come out.
  beforeEach(() => {
    vi.stubEnv("PAYMENTS_ENABLED", "1");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://matio.tv");
    vi.stubEnv("NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY", "pk_test_dummy");
    vi.stubEnv("STRIPE_PRICE_MONTHLY", "price_dummy");
    vi.stubEnv("STRIPE_PRICE_SUPERFAN", "price_dummy_superfan");
    walletAudit.consent = "";
    const chain = { from: () => chain, where: () => chain, limit: async () => [] };
    select.mockImplementation(() => chain);
    stripeSessionCreate.mockResolvedValue({
      id: "cs_test_dummy",
      client_secret: "cs_secret_dummy",
      url: "https://checkout.stripe.com/dummy",
      amount_subtotal: 2600,
      customer_email: MARKER_EMAIL,
      customer_details: { email: MARKER_EMAIL, name: MARKER_NAME },
      metadata: { note: MARKER_SECRET },
    });
  });

  it("names the tier, the price and the session — never the buyer", async () => {
    const logged = captureConsole();

    const res = await createAuthCheckoutSession({
      show: null,
      ep: null,
      resume: null,
      tier: "superfan",
    });

    expect(res.kind).toBe("embedded");
    for (const marker of [MARKER_EMAIL, MARKER_NAME, MARKER_SECRET]) {
      expect(logged()).not.toContain(marker);
    }
    expect(logged()).toContain("checkout: tier price amount differs from the tier table");
    expect(logged()).toContain("superfan");
    expect(logged()).toContain("price_dummy_superfan");
    expect(logged()).toContain("cs_test_dummy");
  });
});

describe("log audit · one-open-session sweep after a checkout create (#217)", () => {
  // Every create is followed by list + expire of the buyer's other open
  // sessions; when that cannot be completed the new session is closed and the
  // failure logged. Stripe's error text can quote what was sent — the
  // customer's e-mail among it — so only ids and the error class may come out.
  const quoted = (name: string) =>
    Object.assign(new Error(`rejected ${MARKER_NAME} <${MARKER_EMAIL}>`), {
      name,
      code: "marker_code",
      statusCode: 400,
    });

  beforeEach(() => {
    vi.stubEnv("PAYMENTS_ENABLED", "1");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://matio.tv");
    vi.stubEnv("NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY", "pk_test_dummy");
    vi.stubEnv("STRIPE_PRICE_MONTHLY", "price_dummy");
    walletAudit.consent = "";
    const chain = { from: () => chain, where: () => chain, limit: async () => [] };
    select.mockImplementation(() => chain);
  });

  it("logs a failed sweep — and a failed close of the new session — by ids and class, never the buyer's address", async () => {
    stripeSessionList.mockRejectedValueOnce(quoted("StripeConnectionError"));
    stripeSessionExpire.mockRejectedValueOnce(quoted("StripeAPIError"));
    const logged = captureConsole();

    await expect(
      createAuthCheckoutSession({ show: null, ep: null, resume: null }),
    ).rejects.toThrow();

    for (const marker of [MARKER_EMAIL, MARKER_NAME]) {
      expect(logged()).not.toContain(marker);
    }
    expect(logged()).toContain(
      "startCheckout: could not expire the customer's other open sessions",
    );
    expect(logged()).toContain("startCheckout: closing the new session failed too");
    expect(logged()).toContain("cs_test_dummy");
    expect(logged()).toContain("StripeConnectionError");
    expect(logged()).toContain("StripeAPIError");
    expect(logged()).toContain("marker_code");
  });
});

describe("log audit · guest checkout sweep (#224)", () => {
  // The pay-first guest's create is followed by the guest half of the sweep:
  // the session id is recorded under an HMAC of the claim cookie and the
  // buyer's PREVIOUS session is expired by id. Three things can fail and log
  // — the Stripe expire (its error text can quote the request), the DB
  // upsert (Drizzle's wrapper quotes the statement) and the best-effort
  // prune — and none of them may carry the claim cookie, its hash, or a
  // person. Only session ids and error classes come out.
  const MARKER_CLAIM = "11111111-2222-4333-8444-555555555555";
  const quoted = (name: string) =>
    Object.assign(
      new Error(`rejected ${MARKER_NAME} <${MARKER_EMAIL}> claim ${MARKER_CLAIM}`),
      { name, code: "marker_code", statusCode: 400 },
    );
  const claimAnswers = (previousSessionId: string | null) => ({
    values: () => ({
      onConflictDoUpdate: () => ({
        returning: async () => [{ previousSessionId }],
      }),
    }),
  });

  beforeEach(() => {
    vi.stubEnv("PAYMENTS_ENABLED", "1");
    vi.stubEnv("PAY_FIRST_CHECKOUT", "1");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://matio.tv");
    vi.stubEnv("NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY", "pk_test_dummy");
    vi.stubEnv("STRIPE_PRICE_MONTHLY", "price_dummy");
    walletAudit.consent = "";
    walletAudit.authUserId = null;
    walletAudit.claimCookie = MARKER_CLAIM;
    // No prune unless a case asks for one.
    vi.spyOn(Math, "random").mockReturnValue(0.5);
  });

  it("logs a failed expire of the previous session — and a failed close of the new one — by session ids and class, never the claim cookie or the buyer", async () => {
    insert.mockImplementation(() => claimAnswers("cs_prev_dummy"));
    stripeSessionExpire
      .mockRejectedValueOnce(quoted("StripeAPIError"))
      .mockRejectedValueOnce(quoted("StripeConnectionError"));
    const logged = captureConsole();

    await expect(
      createGuestCheckoutSession({ show: null, ep: null, resume: null }),
    ).rejects.toThrow();

    for (const marker of [MARKER_EMAIL, MARKER_NAME, MARKER_CLAIM]) {
      expect(logged()).not.toContain(marker);
    }
    expect(logged()).toContain(
      "startGuestCheckout: could not expire the buyer's previous open session",
    );
    expect(logged()).toContain("startGuestCheckout: closing the new session failed too");
    expect(logged()).toContain("cs_test_dummy");
    expect(logged()).toContain("cs_prev_dummy");
    expect(logged()).toContain("StripeAPIError");
    expect(logged()).toContain("StripeConnectionError");
    expect(logged()).toContain("marker_code");
  });

  it("logs the rollback of the claim after a failed expire by session ids only — the displaced-newer-session line and the rollback-failed line", async () => {
    // Two calls of the upsert per run: the claim (answers the previous id)
    // and, once the expire has failed, the rollback. First run (calls 1–2):
    // the rollback displaces a third tab's id. Second run (calls 3–4): the
    // rollback itself is refused.
    let call = 0;
    insert.mockImplementation(() => ({
      values: () => ({
        onConflictDoUpdate: () => ({
          returning: async () => {
            call += 1;
            if (call === 1 || call === 3) return [{ previousSessionId: "cs_prev_dummy" }];
            if (call === 2) return [{ previousSessionId: "cs_third_dummy" }];
            throw Object.assign(
              new Error(`upsert refused ('${MARKER_CLAIM}-hash') ${MARKER_DATABASE_URL}`),
              { name: "PostgresError", code: "53300" },
            );
          },
        }),
      }),
    }));
    stripeSessionExpire.mockRejectedValue(quoted("StripeAPIError"));
    const logged = captureConsole();

    await expect(
      createGuestCheckoutSession({ show: null, ep: null, resume: null }),
    ).rejects.toThrow();
    await expect(
      createGuestCheckoutSession({ show: null, ep: null, resume: null }),
    ).rejects.toThrow();

    for (const marker of [MARKER_EMAIL, MARKER_NAME, MARKER_CLAIM, MARKER_SECRET, MARKER_DATABASE_URL]) {
      expect(logged()).not.toContain(marker);
    }
    expect(logged()).toContain(
      "startGuestCheckout: rolling back the claim displaced a newer session",
    );
    expect(logged()).toContain("cs_third_dummy");
    expect(logged()).toContain(
      "startGuestCheckout: rolling back the claim failed — the previous session stays unrecorded",
    );
    expect(logged()).toContain("cs_prev_dummy");
    expect(logged()).toContain("PostgresError");
  });

  it("logs a claim the database refused by class — never the statement or the hash the driver quoted", async () => {
    insert.mockImplementation(() => ({
      values: () => ({
        onConflictDoUpdate: () => ({
          returning: async () => {
            throw Object.assign(
              new Error(
                `insert into "guest_checkout_sessions" … values ('${MARKER_CLAIM}-hash', …) ${MARKER_DATABASE_URL}`,
              ),
              { name: "PostgresError", code: "53300" },
            );
          },
        }),
      }),
    }));
    const logged = captureConsole();

    await expect(
      createGuestCheckoutSession({ show: null, ep: null, resume: null }),
    ).rejects.toThrow();

    for (const marker of [MARKER_CLAIM, MARKER_SECRET, MARKER_DATABASE_URL]) {
      expect(logged()).not.toContain(marker);
    }
    expect(logged()).not.toContain("guest_checkout_sessions");
    expect(logged()).toContain(
      "startGuestCheckout: could not expire the buyer's previous open session",
    );
    expect(logged()).toContain("PostgresError");
    expect(logged()).toContain("53300");
  });

  it("logs a failed prune by class only — and the sale goes through", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    insert.mockImplementation(() => claimAnswers(null));
    del.mockImplementation(() => ({
      where: async () => {
        throw Object.assign(
          new Error(`delete from "guest_checkout_sessions" … ${MARKER_DATABASE_URL}`),
          { name: "PostgresError", code: "40P01" },
        );
      },
    }));
    const logged = captureConsole();

    const res = await createGuestCheckoutSession({ show: null, ep: null, resume: null });

    expect(res.kind).toBe("embedded");
    for (const marker of [MARKER_CLAIM, MARKER_SECRET, MARKER_DATABASE_URL]) {
      expect(logged()).not.toContain(marker);
    }
    expect(logged()).not.toContain("guest_checkout_sessions");
    expect(logged()).toContain("claimSoleGuestSession: pruning stale rows failed");
    expect(logged()).toContain("PostgresError");
  });
});

describe("log audit · Clerk webhook signature failure", () => {
  it("rejects a bad signature without echoing the verifier's error text", async () => {
    clerkVerify.mockRejectedValue(
      Object.assign(new Error(`signature mismatch for ${MARKER_EMAIL}`), {
        name: "WebhookVerificationError",
      }),
    );
    const logged = captureConsole();

    const res = await clerkWebhook(
      new Request("https://matio.tv/api/webhooks/clerk", { method: "POST" }) as never,
    );

    expect(res.status).toBe(400);
    expect(logged()).not.toContain(MARKER_EMAIL);
    expect(logged()).toContain("WebhookVerificationError");
  });
});

describe("log audit · Stripe webhook signature failure", () => {
  // `render` above turns an Error into message + stack and never sees its own
  // properties — the very channel of this leak: stripe 23 keeps the raw
  // request body on the error as `payload`. So this block formats the console
  // arguments the way Node itself prints them.
  function captureConsoleAsNode() {
    const lines: string[] = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        lines.push(format(...args));
      });
    }
    return () => lines.join("\n");
  }

  const MARKER_IP = "203.0.113.77";
  const OUR_SECRET = "whsec_dummy_ours";
  // A genuine delivery: the buyer on the checkout session and the capi_* IP
  // (#165) — what a wrong secret used to print for every event.
  const body = JSON.stringify({
    id: "evt_marker",
    type: "checkout.session.completed",
    data: {
      object: {
        customer_details: { email: MARKER_EMAIL, name: MARKER_NAME },
        metadata: { capi_ip: MARKER_IP },
      },
    },
  });

  async function deliver(signature: string) {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", OUR_SECRET);
    // The REAL verifier, so the error — its class, its message, its own
    // properties — is exactly what the installed SDK throws.
    guestClaimAudit.constructEvent.mockImplementation(
      (payload: string, header: string, secret: string) =>
        Stripe.webhooks.constructEvent(payload, header, secret),
    );
    return stripeWebhook(
      new Request("https://matio.test/api/webhooks/stripe", {
        method: "POST",
        headers: { "stripe-signature": signature },
        body,
      }) as never,
    );
  }

  it.each([
    [
      "a wrong secret",
      () =>
        Stripe.webhooks.generateTestHeaderString({
          payload: body,
          secret: "whsec_dummy_theirs",
        }),
      "signature_mismatch",
    ],
    [
      "a stale timestamp",
      () =>
        Stripe.webhooks.generateTestHeaderString({
          payload: body,
          secret: OUR_SECRET,
          timestamp: 1,
        }),
      "timestamp_tolerance",
    ],
    ["a header without a timestamp", () => "garbage", "malformed_header"],
    ["a header without a v1 signature", () => "t=1", "malformed_header"],
  ])(
    "rejects %s without printing the delivery's body",
    async (_label, signature, reason) => {
      const logged = captureConsoleAsNode();

      const res = await deliver(signature());

      expect(res.status).toBe(400);
      // Nothing past the signature check ran.
      expect(insert).not.toHaveBeenCalled();
      for (const marker of [MARKER_EMAIL, MARKER_NAME, MARKER_IP]) {
        expect(logged()).not.toContain(marker);
      }
      // The words the runbooks key on, the class and the reason code.
      expect(logged()).toContain("Stripe webhook signature verification failed");
      expect(logged()).toContain("StripeSignatureVerificationError");
      expect(logged()).toContain(`reason: '${reason}'`);
    },
  );

  it("does not echo a failure text the verifier table does not know", async () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", OUR_SECRET);
    guestClaimAudit.constructEvent.mockImplementation(() => {
      throw new Error(`unexpected verifier failure for ${MARKER_EMAIL}`);
    });
    const logged = captureConsoleAsNode();

    const res = await stripeWebhook(
      new Request("https://matio.test/api/webhooks/stripe", {
        method: "POST",
        headers: { "stripe-signature": "t=1,v1=dummy" },
        body,
      }) as never,
    );

    expect(res.status).toBe(400);
    expect(logged()).not.toContain(MARKER_EMAIL);
    expect(logged()).toContain("signature verification failed");
    expect(logged()).toContain("reason: 'other'");
  });
});

describe("log audit · /api/billing-portal (#515 №100)", () => {
  const billingPortal = (query = "") =>
    billingPortalRoute(
      new NextRequest(`https://matio.test/api/billing-portal${query}`),
    );
  it("a refused portal session is logged by user id and class — none of the response the StripeError carries", async () => {
    // The signed-in user (the @/lib/admin mock) carries the address; the
    // SDK's own factory builds the refusal with the markers in its message,
    // its param and its headers — where Stripe puts what it was sent.
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://matio.test");
    select.mockImplementation(() => ({
      from: () => ({ where: () => ({ limit: async () => [{ id: "row_dummy" }] }) }),
    }));
    billingPortalCreate.mockRejectedValue(
      Stripe.errors.StripeError.generate({
        statusCode: 400,
        type: "invalid_request_error",
        code: "resource_missing",
        param: MARKER_EMAIL,
        message: `No such customer for ${MARKER_EMAIL} (${MARKER_NAME})`,
        requestId: "req_dummy_marker",
        headers: { "request-id": "req_dummy_marker", "x-echo": MARKER_NAME },
      } as never),
    );
    const lines: string[] = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        lines.push(format(...args));
      });
    }

    const res = await billingPortal();

    expect(res.headers.get("location")).toBe("https://matio.test/support");
    const printed = lines.join("\n");
    for (const marker of [MARKER_EMAIL, MARKER_NAME]) {
      expect(printed).not.toContain(marker);
    }
    const line = vi
      .mocked(console.error)
      .mock.calls.find((call) => call[0] === "billing-portal: failed");
    // The id, the class, the vendor code and the status — and nothing else.
    expect(Object.keys(line?.[1] as object).sort()).toEqual([
      "code",
      "name",
      "statusCode",
      "userId",
    ]);
    expect(line?.[1]).toMatchObject({
      userId: "user_1",
      code: "resource_missing",
      statusCode: 400,
    });
    // Sentry's tags are ids and codes as well.
    expect(sentryException).toHaveBeenCalledTimes(1);
    expect(render(sentryException.mock.calls[0][1])).not.toContain(MARKER_EMAIL);
    expect(sentryException.mock.calls[0][1].tags.userId).toBe("user_1");
  });

  // The tiers configuration's two step-downs (#537): a refused deep link,
  // then a refused configuration. Each logs a warning — and the second sends
  // Sentry a message — carrying the user id and the refusal's class and code,
  // never what the StripeError quotes back.
  it("the tiers configuration's step-downs log the user id and the refusal's code — none of what the refusal quotes", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://matio.test");
    vi.stubEnv("PAYMENTS_ENABLED", "1");
    vi.stubEnv("STRIPE_PORTAL_CONFIGURATION", "bpc_dummy_tiers");
    select.mockImplementation((fields: object) => ({
      from: () => ({
        where: () => ({
          limit: async () =>
            "stripeSubscriptionId" in fields
              ? [{ stripeSubscriptionId: "sub_dummy" }]
              : [{ id: "row_dummy" }],
        }),
      }),
    }));
    const refusal = () =>
      Stripe.errors.StripeError.generate({
        statusCode: 400,
        type: "invalid_request_error",
        code: "parameter_invalid",
        param: MARKER_EMAIL,
        message: `Cannot update the subscription of ${MARKER_EMAIL} (${MARKER_NAME})`,
        requestId: "req_dummy_marker",
        headers: { "request-id": "req_dummy_marker", "x-echo": MARKER_NAME },
      } as never);
    billingPortalCreate
      .mockRejectedValueOnce(refusal())
      .mockRejectedValueOnce(refusal())
      .mockResolvedValueOnce({ url: "https://billing.stripe.test/p/session/dummy" });
    const lines: string[] = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        lines.push(format(...args));
      });
    }

    const res = await billingPortal("?flow=plan");

    expect(res.headers.get("location")).toBe(
      "https://billing.stripe.test/p/session/dummy",
    );
    expect(billingPortalCreate).toHaveBeenCalledTimes(3);
    const printed = lines.join("\n");
    for (const marker of [MARKER_EMAIL, MARKER_NAME]) {
      expect(printed).not.toContain(marker);
    }
    for (const message of [
      "billing-portal: plan flow refused",
      "billing-portal: fallback to default configuration",
    ]) {
      const line = vi
        .mocked(console.warn)
        .mock.calls.find((call) => call[0] === message);
      expect(Object.keys(line?.[1] as object).sort()).toEqual([
        "code",
        "name",
        "statusCode",
        "userId",
      ]);
      expect(line?.[1]).toMatchObject({ userId: "user_1", code: "parameter_invalid" });
    }
    // One Sentry message — the step down to the default configuration —
    // with ids and codes as tags; never the exception (its text quotes the request).
    expect(sentryException).not.toHaveBeenCalled();
    expect(sentryMessage).toHaveBeenCalledTimes(1);
    expect(render(sentryMessage.mock.calls[0])).not.toContain(MARKER_EMAIL);
    expect(render(sentryMessage.mock.calls[0])).not.toContain(MARKER_NAME);
    expect(sentryMessage.mock.calls[0][1]).toEqual({
      level: "warning",
      tags: { userId: "user_1", fallback: "portal_default", code: "parameter_invalid" },
    });
  });
});

describe("log audit · Stripe webhook handler failure", () => {
  // A failure INSIDE the handler (after the signature check) is printed by the
  // route and the event is handed back to Stripe. What it prints is formatted
  // here the way Node's console formats it — own properties and `cause`
  // included — because that is where vendor errors keep the request: a
  // StripeError carries the API response (`raw`, `headers`, `param`) and its
  // message quotes the parameter it refused; a driver error repeats the
  // statement's params.
  const MARKER_IP = "203.0.113.78";
  const CUSTOMER_ID = "cus_marker";
  const guestSub = {
    id: "sub_marker",
    object: "subscription",
    status: "active",
    metadata: { guest: "1" },
    customer: CUSTOMER_ID,
    items: { data: [] },
  };

  function captureConsoleAsNode() {
    const lines: string[] = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        lines.push(format(...args));
      });
    }
    return () => lines.join("\n");
  }

  function deliverGuestSub() {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_dummy");
    guestClaimAudit.constructEvent.mockReturnValue({
      id: "evt_marker",
      type: "customer.subscription.created",
      data: { object: guestSub },
    });
    // The route mirrors a fresh retrieve of the subscription, not the snapshot.
    stripeRetrieve.mockResolvedValue(guestSub);
    insert.mockImplementation(() => ({
      values: () => ({
        onConflictDoNothing: () => ({
          returning: async () => [{ eventId: "evt_marker" }],
        }),
      }),
    }));
    del.mockImplementation(() => ({ where: async () => undefined }));
    return stripeWebhook(
      new Request("https://matio.test/api/webhooks/stripe", {
        method: "POST",
        headers: { "stripe-signature": "t=1,v1=dummy" },
        body: "{}",
      }) as never,
    );
  }

  it("a StripeError built by the SDK is printed as its class, code, status and request id — none of the response it carries", async () => {
    // The REAL claim reads the buyer's address off the Stripe customer; the
    // SDK's own factory builds the refusal, so its own properties are exactly
    // what the installed version attaches.
    const actual = await vi.importActual<typeof import("@/lib/guest-checkout")>(
      "@/lib/guest-checkout",
    );
    guestClaimAudit.claim.mockImplementation(
      actual.claimGuestCheckout as (...args: unknown[]) => Promise<unknown>,
    );
    const refusal = Stripe.errors.StripeError.generate({
      statusCode: 404,
      type: "invalid_request_error",
      code: "resource_missing",
      param: MARKER_EMAIL,
      message: `No such customer for ${MARKER_EMAIL} (${MARKER_NAME})`,
      requestId: "req_dummy_marker",
      headers: { "request-id": "req_dummy_marker", "x-echo": MARKER_IP },
    } as never);
    expect(refusal).toBeInstanceOf(Stripe.errors.StripeInvalidRequestError);
    guestClaimAudit.customerRetrieve.mockRejectedValue(refusal);
    select.mockImplementation(() => ({
      from: () => ({ where: () => ({ limit: async () => [] }) }),
    }));
    const asNode = captureConsoleAsNode();

    const res = await deliverGuestSub();

    expect(res.status).toBe(500);
    expect(del).toHaveBeenCalledTimes(1); // the event claim is rolled back
    expect(guestClaimAudit.customerRetrieve).toHaveBeenCalledWith(CUSTOMER_ID);
    const printed = asNode();
    const rendered = vi
      .mocked(console.error)
      .mock.calls.map((call) => call.map(render).join(" "))
      .join("\n");
    for (const sink of [printed, rendered]) {
      for (const marker of [MARKER_EMAIL, MARKER_NAME, MARKER_IP]) {
        expect(sink).not.toContain(marker);
      }
    }
    // Still diagnosable: the words the runbooks grep for, the event, the
    // class, Stripe's code, the status and the id Stripe support asks for.
    expect(printed).toContain("Stripe webhook handler error");
    expect(printed).toContain("evt_marker");
    expect(printed).toContain("customer.subscription.created");
    expect(printed).toContain("StripeInvalidRequestError");
    expect(printed).toContain("resource_missing");
    expect(printed).toContain("404");
    expect(printed).toContain("req_dummy_marker");
  });

  it("a driver error is printed by class and SQLSTATE, without the statement's params or its cause's detail", async () => {
    class DrizzleQueryError extends Error {
      constructor(
        readonly query: string,
        readonly params: unknown[],
        cause: unknown,
      ) {
        super(`Failed query: ${query}\nparams: ${params.join(",")}`, { cause });
        this.name = "DrizzleQueryError";
      }
    }
    select.mockImplementation(() => ({
      from: () => ({
        where: () => ({
          limit: async () => {
            throw new DrizzleQueryError(
              'select "id", "email" from "users" where "email" = $1',
              [MARKER_EMAIL],
              Object.assign(new Error(`terminating connection for ${MARKER_NAME}`), {
                name: "PostgresError",
                code: "57P01",
                detail: `Key (email)=(${MARKER_EMAIL})`,
              }),
            );
          },
        }),
      }),
    }));
    const asNode = captureConsoleAsNode();

    const res = await deliverGuestSub();

    expect(res.status).toBe(500);
    expect(del).toHaveBeenCalledTimes(1);
    const printed = asNode();
    expect(printed).not.toContain(MARKER_EMAIL);
    expect(printed).not.toContain(MARKER_NAME);
    expect(printed).toContain("Stripe webhook handler error");
    expect(printed).toContain("DrizzleQueryError");
    expect(printed).toContain("57P01");
  });

  it("a claim that cannot be released (#515) raises the alert line by event id and type only — not the failure that preceded it", async () => {
    // The handler fails with the buyer's address in the driver's text (the
    // class Drizzle wraps a failed statement in), and both attempts to
    // release the claim fail after it.
    class DrizzleQueryError extends Error {
      constructor(message: string, cause: unknown) {
        super(message, { cause });
        this.name = "DrizzleQueryError";
      }
    }
    select.mockImplementation(() => ({
      from: () => ({
        where: () => ({
          limit: async () => {
            throw new DrizzleQueryError(
              `Failed query: select … params: ${MARKER_EMAIL}`,
              Object.assign(new Error(`connection lost for ${MARKER_NAME}`), {
                name: "PostgresError",
                code: "57P01",
              }),
            );
          },
        }),
      }),
    }));
    const asNode = captureConsoleAsNode();

    const pending = deliverGuestSub();
    // deliverGuestSub installs a succeeding DELETE; replaced before the route
    // gets past its first await, so both release attempts fail.
    del.mockImplementation(() => ({
      where: async () => {
        throw Object.assign(new Error('Failed query: delete from "stripe_events"'), {
          cause: Object.assign(new Error("terminating connection"), {
            name: "PostgresError",
            code: "57P01",
          }),
        });
      },
    }));
    const res = await pending;

    expect(res.status).toBe(500);
    expect(del).toHaveBeenCalledTimes(2); // one retry, then the alert
    const printed = asNode();
    for (const marker of [MARKER_EMAIL, MARKER_NAME]) {
      expect(printed).not.toContain(marker);
    }
    const alert = vi
      .mocked(console.error)
      .mock.calls.find((call) => String(call[0]).startsWith("STRIPE_WEBHOOK_ALERT claim stuck"));
    expect(alert).toBeDefined();
    // Exactly the event's id and type — nothing else rides on the line.
    expect(alert?.slice(1)).toEqual([
      { eventId: "evt_marker", eventType: "customer.subscription.created" },
    ]);
    // Sentry gets the DELETE's own failure (it binds the event id alone), tagged by ids.
    expect(sentryException).toHaveBeenCalledTimes(1);
    const [reported, context] = sentryException.mock.calls[0];
    expect(render(reported)).not.toContain(MARKER_EMAIL);
    expect(context).toEqual({
      level: "error",
      tags: { eventId: "evt_marker", eventType: "customer.subscription.created" },
    });
  });
});

describe("log audit · idea submission (/ideas, #297)", () => {
  // A fan's pitch is the freest text the site takes: a name, an address and
  // up to 10,000 characters of story, from an anonymous form. The action may
  // log a reason line or `{ name, code }` and nothing else — and it must
  // RESOLVE, because an unhandled throw would carry the driver's text to
  // Sentry through onRequestError. The worst cases seed the markers INTO the
  // thrown text, the way the driver quotes a statement's parameters.
  const MARKER_SERIES = "leak-marker-series";
  const MARKERS = [MARKER_NAME, MARKER_EMAIL, MARKER_STORY, MARKER_SERIES];

  function pitch(over: Partial<IdeaSubmissionInput> = {}): IdeaSubmissionInput {
    return {
      series: "new",
      workingTitle: "",
      logline: "What if a banished postman had one last letter to deliver?",
      story: MARKER_STORY,
      name: MARKER_NAME,
      email: MARKER_EMAIL,
      ageConfirmed: true,
      termsAccepted: true,
      marketingOptIn: true,
      website: "",
      ...over,
    };
  }

  /** Markers found in what would leave the process: the console, every Sentry call (tags included), the answer. */
  function leaked(logged: () => string, result: unknown): string[] {
    const outputs = [
      logged(),
      sentryMessage.mock.calls.map(render).join("\n"),
      render(result),
    ];
    return MARKERS.filter((marker) => outputs.some((out) => out.includes(marker)));
  }

  /** What Drizzle 0.44+ throws: its own wrapper quoting the query, the PostgresError on `.cause`. */
  function driverError(statement: string, code: string) {
    const cause = Object.assign(new Error(`${statement} — violates constraint`), {
      name: "PostgresError",
      code,
    });
    return Object.assign(new Error(`Failed query: ${statement}`), {
      name: "DrizzleQueryError",
      cause,
    });
  }

  /** The hourly brake's key per call — typed loosely: the spy is shared with the checkout cases. */
  const brakeKeys = () =>
    (walletAudit.rateLimited.mock.calls as unknown as [string, number][]).map(
      ([key]) => key,
    );

  beforeEach(() => {
    walletAudit.rateLimited.mockClear();
  });

  it("honeypot: a filled trap is swallowed with a success and one bare line — nothing written, the brake untouched", async () => {
    const logged = captureConsole();

    const result = await submitIdea(pitch({ website: "https://bot.example.invalid" }));

    expect(result).toEqual({ ok: true, onList: false });
    expect(logged()).toBe("submitIdea: honeypot");
    expect(leaked(logged, result)).toEqual([]);
    expect(insert).not.toHaveBeenCalled();
    expect(walletAudit.rateLimited).not.toHaveBeenCalled();
  });

  it("a validation refusal answers field + code pairs only and logs nothing", async () => {
    const logged = captureConsole();

    const result = await submitIdea(
      pitch({
        story: MARKER_STORY.repeat(300),
        name: `${MARKER_NAME} `.repeat(20),
        ageConfirmed: false,
      }),
    );

    expect(result).toEqual({
      ok: false,
      reason: "invalid",
      errors: [
        { field: "story", code: "story_too_long" },
        { field: "name", code: "name_too_long" },
        { field: "age", code: "age_required" },
      ],
    });
    expect(logged()).toBe("");
    expect(leaked(logged, result)).toEqual([]);
    expect(walletAudit.rateLimited).not.toHaveBeenCalled();
  });

  it("a rate-limited submit answers a bare reason; the brake's key is `idea:` + a hash, never the address or an IP", async () => {
    walletAudit.rateLimited.mockResolvedValueOnce(true);
    const logged = captureConsole();

    const result = await submitIdea(pitch());

    expect(result).toEqual({ ok: false, reason: "rate_limited" });
    expect(insert).not.toHaveBeenCalled();
    const [key] = brakeKeys();
    expect(key).toMatch(/^idea:[0-9a-f]{64}$/);
    expect(leaked(logged, [result, key])).toEqual([]);
  });

  it("an insert failure whose driver error quotes the row resolves to server_error and reports class + SQLSTATE only", async () => {
    insert.mockImplementation(() => ({
      values: () => ({
        onConflictDoNothing: () => ({
          returning: async () => {
            throw driverError(
              `insert into idea_submissions (author_name, email, story) values ('${MARKER_NAME}', '${MARKER_EMAIL}', '${MARKER_STORY}')`,
              "23514",
            );
          },
        }),
      }),
    }));
    const logged = captureConsole();

    const pending = submitIdea(pitch());

    await expect(pending).resolves.toEqual({ ok: false, reason: "server_error" });
    const result = await pending;
    expect(insert).toHaveBeenCalledTimes(1);
    expect(leaked(logged, result)).toEqual([]);
    // What it DOES say: the class of the thrown error and the SQLSTATE from
    // its `.cause` — the same pair in the log and in the Sentry tags.
    expect(logged()).toBe('submitIdea: failed {"name":"DrizzleQueryError","code":"23514"}');
    expect(sentryMessage).toHaveBeenCalledTimes(1);
    expect(sentryMessage.mock.calls[0]).toEqual([
      "submitIdea: failed",
      { level: "error", tags: { code: "23514", name: "DrizzleQueryError" } },
    ]);
  });

  it("a failed show lookup whose error quotes the client-sent series resolves to server_error, series and all kept out", async () => {
    select.mockImplementation(() => {
      const chain = {
        from: () => chain,
        where: () => chain,
        limit: async () => {
          throw driverError(
            `select "id" from "shows" where ("shows"."slug" = '${MARKER_SERIES}' and "shows"."status" = 'published')`,
            "57014",
          );
        },
      };
      return chain;
    });
    const logged = captureConsole();

    const pending = submitIdea(pitch({ series: MARKER_SERIES }));

    await expect(pending).resolves.toEqual({ ok: false, reason: "server_error" });
    const result = await pending;
    expect(select).toHaveBeenCalledTimes(1);
    expect(insert).not.toHaveBeenCalled();
    expect(leaked(logged, result)).toEqual([]);
    expect(logged()).toBe('submitIdea: failed {"name":"DrizzleQueryError","code":"57014"}');
    expect(render(sentryMessage.mock.calls)).toContain('"code":"57014"');
  });
});

describe("log audit · job application (/careers, #376)", () => {
  // A candidate's application is free text from an anonymous form: a name,
  // an address, a city, links and up to 2,000 characters about themselves.
  // The action may log a reason line or `{ name, code }` and nothing else —
  // and it must RESOLVE, because an unhandled throw would carry the driver's
  // text to Sentry through onRequestError. The worst case seeds the markers
  // INTO the thrown text, the way the driver quotes a statement's params.
  const MARKER_CITY = "Leak Marker City";
  const MARKER_LINK = "https://leak-marker.example.invalid/reel";
  const MARKER_HANDLE = "@leak.marker";
  const MARKERS = [
    MARKER_NAME,
    MARKER_EMAIL,
    MARKER_STORY,
    MARKER_CITY,
    MARKER_LINK,
    MARKER_HANDLE,
  ];

  function application(over: Partial<JobApplicationInput> = {}): JobApplicationInput {
    return {
      position: "ai-creator",
      fullName: MARKER_NAME,
      email: MARKER_EMAIL,
      location: MARKER_CITY,
      linkedinUrl: "",
      portfolioUrl: MARKER_LINK,
      socials: [{ platform: "tiktok", value: MARKER_HANDLE }],
      message: MARKER_STORY,
      ageConfirmed: true,
      website: "",
      ...over,
    };
  }

  /** Markers found in what would leave the process: the console, every Sentry call (tags included), the answer. */
  function leaked(logged: () => string, result: unknown): string[] {
    const outputs = [
      logged(),
      sentryMessage.mock.calls.map(render).join("\n"),
      render(result),
    ];
    return MARKERS.filter((marker) => outputs.some((out) => out.includes(marker)));
  }

  /** The hourly brake's key per call — typed loosely: the spy is shared with the checkout cases. */
  const brakeKeys = () =>
    (walletAudit.rateLimited.mock.calls as unknown as [string, number][]).map(
      ([key]) => key,
    );

  beforeEach(() => {
    walletAudit.rateLimited.mockClear();
  });

  it("honeypot: a filled trap is swallowed with a success and one bare line — nothing written, the brake untouched", async () => {
    const logged = captureConsole();

    const result = await submitJobApplication(
      application({ website: "https://bot.example.invalid" }),
    );

    expect(result).toEqual({ ok: true });
    expect(logged()).toBe("submitJobApplication: honeypot");
    expect(leaked(logged, result)).toEqual([]);
    expect(insert).not.toHaveBeenCalled();
    expect(walletAudit.rateLimited).not.toHaveBeenCalled();
  });

  it("a validation refusal answers field + code pairs only and logs nothing", async () => {
    const logged = captureConsole();

    const result = await submitJobApplication(
      application({
        portfolioUrl: `javascript:alert('${MARKER_EMAIL}')`,
        socials: [{ platform: "tiktok", value: `${MARKER_HANDLE} ${MARKER_CITY}` }],
        message: MARKER_STORY.repeat(60),
      }),
    );

    expect(result).toEqual({
      ok: false,
      reason: "invalid",
      errors: [
        { field: "portfolio", code: "portfolio_invalid" },
        { field: "socials", code: "social_invalid", index: 0 },
        { field: "message", code: "message_too_long" },
      ],
    });
    expect(logged()).toBe("");
    expect(leaked(logged, result)).toEqual([]);
    expect(walletAudit.rateLimited).not.toHaveBeenCalled();
  });

  it("a rate-limited submit answers a bare reason; the brake's key is `job:` + a hash, never the address or an IP", async () => {
    walletAudit.rateLimited.mockResolvedValueOnce(true);
    const logged = captureConsole();

    const result = await submitJobApplication(application());

    expect(result).toEqual({ ok: false, reason: "rate_limited" });
    expect(insert).not.toHaveBeenCalled();
    const [key] = brakeKeys();
    expect(key).toMatch(/^job:[0-9a-f]{64}$/);
    expect(leaked(logged, [result, key])).toEqual([]);
  });

  it("an insert failure whose driver error quotes the row resolves to server_error and reports class + SQLSTATE only", async () => {
    const statement = `insert into job_applications (full_name, email, location, portfolio_url, social_links, message) values ('${MARKER_NAME}', '${MARKER_EMAIL}', '${MARKER_CITY}', '${MARKER_LINK}', '[{"value":"${MARKER_HANDLE}"}]', '${MARKER_STORY}')`;
    insert.mockImplementation(() => ({
      values: () => ({
        onConflictDoNothing: async () => {
          throw Object.assign(new Error(`Failed query: ${statement}`), {
            name: "DrizzleQueryError",
            cause: Object.assign(new Error(`${statement} — relation does not exist`), {
              name: "PostgresError",
              code: "42P01",
            }),
          });
        },
      }),
    }));
    const logged = captureConsole();

    const pending = submitJobApplication(application());

    await expect(pending).resolves.toEqual({ ok: false, reason: "server_error" });
    const result = await pending;
    expect(insert).toHaveBeenCalledTimes(1);
    expect(leaked(logged, result)).toEqual([]);
    // What it DOES say: the class of the thrown error and the SQLSTATE from
    // its `.cause` — the same pair in the log and in the Sentry tags.
    expect(logged()).toBe(
      'submitJobApplication: failed {"name":"DrizzleQueryError","code":"42P01"}',
    );
    expect(sentryMessage).toHaveBeenCalledTimes(1);
    expect(sentryMessage.mock.calls[0]).toEqual([
      "submitJobApplication: failed",
      { level: "error", tags: { code: "42P01", name: "DrizzleQueryError" } },
    ]);
  });
});

describe("log audit · admin delete of a job application (/admin/careers, #376)", () => {
  // The admin's delete binds only the row id, but its failure is reported to
  // the log and to Sentry — so the driver text it gets back is seeded with a
  // candidate's address, name and words, the way a quoting error would carry
  // them. What may come out: the id (it is on the page anyway), the error's
  // class and its SQLSTATE.
  const APPLICATION_ID = "3f0c2a4e-8b1d-4c6a-9e2f-5a7b8c9d0e1f";
  const MARKERS = [MARKER_EMAIL, MARKER_NAME, MARKER_STORY];

  it("a failed DELETE answers a typed failure and reports id + class + SQLSTATE only", async () => {
    del.mockImplementation(() => ({
      where: async () => {
        const statement = `delete from "job_applications" where "email" = '${MARKER_EMAIL}' -- ${MARKER_NAME}: ${MARKER_STORY}`;
        throw Object.assign(new Error(`Failed query: ${statement}`), {
          name: "DrizzleQueryError",
          cause: Object.assign(new Error(`${statement} — deadlock`), {
            name: "PostgresError",
            code: "40P01",
          }),
        });
      },
    }));
    const logged = captureConsole();

    const result = await deleteJobApplication(APPLICATION_ID, "list");

    expect(result).toEqual({ ok: false, error: "failed" });
    expect(logged()).toBe(
      `deleteJobApplication: failed {"id":"${APPLICATION_ID}","name":"DrizzleQueryError","code":"40P01"}`,
    );
    expect(sentryMessage.mock.calls).toEqual([
      [
        "deleteJobApplication: failed",
        { level: "error", tags: { code: "40P01", name: "DrizzleQueryError" } },
      ],
    ]);
    const outputs = [logged(), render(sentryMessage.mock.calls), render(result)];
    expect(MARKERS.filter((m) => outputs.some((o) => o.includes(m)))).toEqual([]);
  });
});

describe("log audit · admin panel write failures (#512)", () => {
  // #512 turned five admin writes from "throw to the masked error page" into
  // typed answers — and each now LOGS its own failure. What may come out is
  // an id that is on the page anyway, the error's class, and (ideas) its
  // SQLSTATE or (Mux) the HTTP status. Never the driver's or the vendor's
  // text: it is seeded here with an address, a name and a story, the way a
  // quoted statement or an echoed request would carry them.
  const IDEA_ID = "7d1e3b5a-2c4f-4a6b-8d0e-1f2a3b4c5d6e";
  const EPISODE_ID = "11111111-2222-4333-8444-000000000001";
  const SEASON_ID = "11111111-2222-4333-8444-000000000002";
  const SHOW_ID = "11111111-2222-4333-8444-000000000003";
  const ACTOR_ID = "11111111-2222-4333-8444-000000000004";
  const MARKERS = [MARKER_EMAIL, MARKER_NAME, MARKER_STORY];

  /** What Drizzle 0.44+ throws: its wrapper quoting the query, the PostgresError on `.cause`. */
  function driverError(table: string) {
    const statement = `update "${table}" set "x" = '${MARKER_STORY}' where "email" = '${MARKER_EMAIL}' -- ${MARKER_NAME}`;
    return Object.assign(new Error(`Failed query: ${statement}`), {
      name: "DrizzleQueryError",
      cause: Object.assign(new Error(`${statement} — deadlock`), {
        name: "PostgresError",
        code: "40P01",
      }),
    });
  }
  /** A write that fails at the driver. */
  const failingWrite = (table: string) => () => ({
    set: () => ({
      where: async () => {
        throw driverError(table);
      },
    }),
  });
  /** The (episode, season, show) chain lookup — found. */
  function episodeFound() {
    const chain = {
      from: () => chain,
      innerJoin: () => chain,
      where: () => chain,
      limit: async () => [{ id: EPISODE_ID }],
    };
    select.mockImplementation(() => chain);
  }
  const clean = (...outputs: string[]) =>
    MARKERS.filter((m) => outputs.some((o) => o.includes(m)));

  beforeEach(() => {
    muxAudit.create.mockReset();
    muxAudit.retrieve.mockReset();
  });

  it("deleting a story idea: a failed DELETE reports id + class + SQLSTATE only", async () => {
    del.mockImplementation(() => ({
      where: async () => {
        throw driverError("idea_submissions");
      },
    }));
    const logged = captureConsole();

    const result = await deleteIdeaSubmission(IDEA_ID, "list");

    expect(result).toEqual({ ok: false, error: "failed" });
    expect(logged()).toBe(
      `deleteIdeaSubmission: failed {"id":"${IDEA_ID}","name":"DrizzleQueryError","code":"40P01"}`,
    );
    expect(sentryMessage.mock.calls).toEqual([
      [
        "deleteIdeaSubmission: failed",
        { level: "error", tags: { code: "40P01", name: "DrizzleQueryError" } },
      ],
    ]);
    expect(clean(logged(), render(sentryMessage.mock.calls), render(result))).toEqual([]);
  });

  it("changing an episode's access: a failed UPDATE reports the episode id and the error's class", async () => {
    episodeFound();
    update.mockImplementation(failingWrite("episodes"));
    const logged = captureConsole();

    const result = await updateEpisodeAccess(EPISODE_ID, SEASON_ID, SHOW_ID, "free");

    expect(result).toEqual({ ok: false });
    expect(logged()).toBe(
      `updateEpisodeAccess failed {"episodeId":"${EPISODE_ID}","error":"DrizzleQueryError"}`,
    );
    expect(clean(logged(), render(result))).toEqual([]);
  });

  it("saving a cast role: a failed UPDATE reports the two ids and the error's class — not the role typed", async () => {
    update.mockImplementation(failingWrite("show_actors"));
    const logged = captureConsole();
    const form = new FormData();
    // The role is free text an admin types; it must not be echoed either.
    form.set("characterName", MARKER_NAME);

    const result = await updateCastCharacter(SHOW_ID, ACTOR_ID, { status: "idle" }, form);

    expect(result).toEqual({ status: "error", code: "unknown" });
    expect(logged()).toBe(
      `updateCastCharacter failed {"showId":"${SHOW_ID}","actorId":"${ACTOR_ID}","error":"DrizzleQueryError"}`,
    );
    expect(clean(logged(), render(result))).toEqual([]);
  });

  it("starting a video upload: a Mux refusal reports the episode id, the class and the HTTP status — not Mux's message", async () => {
    episodeFound();
    // A vendor error whose message and body echo what was sent.
    muxAudit.create.mockRejectedValue(
      Object.assign(new Error(`400 invalid request for ${MARKER_EMAIL}: ${MARKER_STORY}`), {
        name: "BadRequestError",
        status: 400,
        error: { messages: [MARKER_NAME] },
      }),
    );
    const logged = captureConsole();

    const result = await createMuxUpload(EPISODE_ID);

    expect(result).toEqual({ ok: false, code: "mux_unavailable" });
    expect(logged()).toBe(
      `createMuxUpload: Mux refused the upload {"episodeId":"${EPISODE_ID}","error":"BadRequestError","status":400}`,
    );
    expect(clean(logged(), render(result))).toEqual([]);
  });

  it("finishing a video upload: a failed lookup and a failed write each report id + class only", async () => {
    muxAudit.retrieve.mockRejectedValue(
      Object.assign(new Error(`404 upload of ${MARKER_EMAIL} not found`), {
        name: "NotFoundError",
        status: 404,
      }),
    );
    // An episode with no video yet: the legacy mark, whose write fails.
    const chain = {
      from: () => chain,
      where: () => chain,
      limit: async () => [{ id: EPISODE_ID, status: "processing", muxPlaybackId: null, muxPendingUploadId: null }],
    };
    select.mockImplementation(() => chain);
    update.mockImplementation(() => ({
      set: () => ({
        where: () => ({
          returning: async () => {
            throw driverError("episodes");
          },
        }),
      }),
    }));
    const logged = captureConsole();

    const result = await markEpisodeReprocessing(EPISODE_ID, "upload_dummy");

    expect(result).toEqual({ ok: false });
    expect(logged().split("\n")).toEqual([
      `markEpisodeReprocessing: upload lookup failed {"episodeId":"${EPISODE_ID}","error":"NotFoundError","status":404}`,
      `markEpisodeReprocessing failed {"episodeId":"${EPISODE_ID}","error":"DrizzleQueryError"}`,
    ]);
    expect(clean(logged(), render(result))).toEqual([]);
  });
});

describe("log audit · /api/webhooks/mux (replacing a live episode's video, #542)", () => {
  // The webhook now logs the replacement's own story — switched, failed,
  // not playable, the asset's GET failed, refused — and reports a changed
  // cut to Sentry. What may come out: the episode id, asset ids, the error's
  // class, Mux's HTTP status and seconds. Seeded below: the vendor's error
  // text (a refusal can echo the request), and the payload's free-text
  // fields — an errored asset's `errors.messages` quote the uploaded file,
  // whose NAME is whatever the operator's disk called it, and `meta` is
  // operator-editable text.
  const EPISODE_ID = "11111111-2222-4333-8444-000000000005";
  const MARKERS = [MARKER_EMAIL, MARKER_NAME, MARKER_STORY];
  const clean = (...outputs: string[]) =>
    MARKERS.filter((m) => outputs.some((o) => o.includes(m)));

  /** A playable episode on asset a0, with a replacement pending. */
  function pending(upload: string, asset: string | null) {
    const row = {
      id: EPISODE_ID,
      status: "ready",
      muxAssetId: "a0",
      muxPlaybackId: "pb-a0",
      muxPlaybackPolicy: "signed",
      durationSeconds: 600,
      muxResolutionTier: "1080p",
      muxPendingUploadId: upload,
      muxPendingAssetId: asset,
      releasedAt: null,
    };
    const chain = { from: () => chain, where: () => chain, limit: async () => [row] };
    select.mockImplementation(() => chain);
  }
  /** Every UPDATE matches one row. */
  function writesMatch(rows: Array<{ id: string }>) {
    update.mockImplementation(() => ({
      set: () => ({
        where: () => Object.assign(Promise.resolve(rows), { returning: async () => rows }),
      }),
    }));
  }
  const free = {
    meta: { title: MARKER_STORY, creator_id: MARKER_EMAIL, external_id: MARKER_NAME },
  };
  function deliver(type: string, data: Record<string, unknown>) {
    muxAudit.event = { type, data: { passthrough: EPISODE_ID, ...free, ...data } };
    vi.stubEnv("MUX_WEBHOOK_SIGNING_SECRET", "whsec-dummy");
    return muxWebhook(
      new NextRequest("https://matio.test/api/webhooks/mux", { method: "POST", body: "{}" }),
    );
  }

  beforeEach(() => {
    muxAudit.assetRetrieve.mockReset();
  });

  it("a failed asset GET is a 503 logged by ids, class and status — not Mux's text", async () => {
    pending("u1", null);
    muxAudit.assetRetrieve.mockRejectedValue(
      Object.assign(new Error(`503 for ${MARKER_EMAIL}: ${MARKER_STORY}`), {
        name: "InternalServerError",
        status: 503,
        error: { messages: [MARKER_NAME] },
      }),
    );
    const logged = captureConsole();

    const res = await deliver("video.asset.ready", {
      id: "b1",
      playback_ids: [{ id: "pb-b1", policy: "signed" }],
      duration: 590,
    });

    expect(res.status).toBe(503);
    expect(logged()).toBe(
      `mux: asset lookup failed {"episodeId":"${EPISODE_ID}","assetId":"b1","error":"InternalServerError","status":503}`,
    );
    expect(clean(logged(), await res.text())).toEqual([]);
  });

  it("the switch is logged, and a changed cut reported to Sentry, by ids and seconds only", async () => {
    pending("u1", "b1");
    writesMatch([{ id: EPISODE_ID }]);
    const logged = captureConsole();

    const res = await deliver("video.asset.ready", {
      id: "b1",
      upload_id: "u1",
      playback_ids: [{ id: "pb-b1", policy: "signed" }],
      duration: 590,
      resolution_tier: "2160p",
    });

    expect(res.status).toBe(200);
    expect(logged()).toBe(
      `mux: episode video replaced {"episodeId":"${EPISODE_ID}","assetId":"b1","supersededAssetId":"a0","durationDeltaSeconds":-10}`,
    );
    expect(sentryMessage.mock.calls).toEqual([
      [
        "mux: replacement changed duration",
        {
          level: "warning",
          tags: { episodeId: EPISODE_ID },
          extra: { assetId: "b1", durationDeltaSeconds: -10 },
        },
      ],
    ]);
    expect(clean(logged(), render(sentryMessage.mock.calls))).toEqual([]);
  });

  it("a failed replacement is logged by ids — not the error Mux quotes about the uploaded file", async () => {
    pending("u1", "b1");
    writesMatch([{ id: EPISODE_ID }]);
    const logged = captureConsole();

    await deliver("video.asset.errored", {
      id: "b1",
      upload_id: "u1",
      errors: { type: "invalid_input", messages: [`${MARKER_NAME} ${MARKER_EMAIL}.mov: no video stream`] },
    });

    expect(logged()).toBe(
      `mux: replacement asset errored {"episodeId":"${EPISODE_ID}","assetId":"b1"}`,
    );
    expect(clean(logged())).toEqual([]);
  });

  it("a refused event and a replacement that is not playable are logged by ids and the policy", async () => {
    // A ready for another asset on the playable row: refused.
    pending("u1", "b1");
    writesMatch([]);
    const refused = captureConsole();
    await deliver("video.asset.ready", {
      id: "c1",
      upload_id: "u-other",
      playback_ids: [{ id: "pb-c1", policy: "signed" }],
    });
    await deliver("video.asset.errored", { id: "c1", upload_id: "u-other" });
    expect(refused().split("\n")).toEqual([
      `video.asset.ready would re-point episode to a different asset {"assetId":"c1","passthrough":"${EPISODE_ID}","existingMuxAssetId":"a0"}`,
      `video.asset.errored refused {"assetId":"c1","passthrough":"${EPISODE_ID}","existingMuxAssetId":"a0"}`,
    ]);
    vi.restoreAllMocks();

    // The pending asset arrives with a public playback id: failed, not promoted.
    pending("u1", "b1");
    writesMatch([{ id: EPISODE_ID }]);
    const notPlayable = captureConsole();
    await deliver("video.asset.ready", {
      id: "b1",
      upload_id: "u1",
      playback_ids: [{ id: "pb-b1", policy: "public" }],
    });
    expect(notPlayable().split("\n")).toEqual([
      `mux: replacement asset not playable {"episodeId":"${EPISODE_ID}","assetId":"b1","policy":"public"}`,
      `mux: replacement asset errored {"episodeId":"${EPISODE_ID}","assetId":"b1"}`,
    ]);
    expect(clean(refused(), notPlayable())).toEqual([]);
  });

  it("a ready asset without a playback id on an episode with no video yet is logged by ids", async () => {
    const row = {
      id: EPISODE_ID,
      status: "processing",
      muxAssetId: null,
      muxPlaybackId: null,
      muxPlaybackPolicy: null,
      durationSeconds: null,
      muxResolutionTier: null,
      muxPendingUploadId: null,
      muxPendingAssetId: null,
      releasedAt: null,
    };
    const chain = { from: () => chain, where: () => chain, limit: async () => [row] };
    select.mockImplementation(() => chain);
    writesMatch([{ id: EPISODE_ID }]);
    const logged = captureConsole();

    const res = await deliver("video.asset.ready", {
      id: "b1",
      playback_ids: [],
      errors: { type: "invalid_input", messages: [`${MARKER_NAME} ${MARKER_EMAIL}.mov`] },
    });

    expect(res.status).toBe(200);
    expect(update).not.toHaveBeenCalled();
    expect(logged()).toBe(
      `mux: ready asset without a playback id {"episodeId":"${EPISODE_ID}","assetId":"b1"}`,
    );
    expect(clean(logged(), await res.text())).toEqual([]);
  });
});

describe("log audit · admin video replacement actions (#542)", () => {
  // The admin's side of replacing a live episode's video: starting the
  // replacement, finishing the upload, discarding it, asking Mux about it.
  // What may come out: the episode id, asset ids, the error's class and
  // Mux's HTTP status. Seeded: the driver's text (a quoted statement) and
  // the vendor's (an echoed request).
  const EPISODE_ID = "11111111-2222-4333-8444-000000000006";
  const MARKERS = [MARKER_EMAIL, MARKER_NAME, MARKER_STORY];
  const clean = (...outputs: string[]) =>
    MARKERS.filter((m) => outputs.some((o) => o.includes(m)));
  const vendorError = (status: number) =>
    Object.assign(new Error(`${status} for ${MARKER_EMAIL}: ${MARKER_STORY}`), {
      name: "InternalServerError",
      status,
      error: { messages: [MARKER_NAME] },
    });
  const driverError = () =>
    Object.assign(new Error(`Failed query: update "episodes" set "x" = '${MARKER_STORY}' -- ${MARKER_EMAIL}`), {
      name: "DrizzleQueryError",
    });

  /** The episode row every read returns: playable on a0, `over` applied. */
  function row(over: Record<string, unknown> = {}) {
    const value = {
      id: EPISODE_ID,
      status: "ready",
      muxAssetId: "a0",
      muxPlaybackId: "pb-a0",
      muxPlaybackPolicy: "signed",
      durationSeconds: 600,
      muxResolutionTier: "1080p",
      muxPendingUploadId: null,
      muxPendingAssetId: null,
      releasedAt: null,
      ...over,
    };
    const chain = { from: () => chain, where: () => chain, limit: async () => [value] };
    select.mockImplementation(() => chain);
  }
  function writes(answer: () => Promise<unknown[]>) {
    update.mockImplementation(() => ({
      set: () => ({ where: () => ({ returning: answer }) }),
    }));
  }

  beforeEach(() => {
    muxAudit.create.mockReset().mockResolvedValue({ id: "upload_dummy", url: "https://storage.example/u" });
    muxAudit.retrieve.mockReset();
    muxAudit.assetRetrieve.mockReset();
  });

  it("a replacement that could not be recorded: id + class, no URL handed out", async () => {
    row();
    writes(async () => {
      throw driverError();
    });
    const logged = captureConsole();

    const result = await createMuxUpload(EPISODE_ID);

    expect(result).toEqual({ ok: false, code: "start_failed" });
    expect(logged()).toBe(
      `createMuxUpload: replacement not recorded {"episodeId":"${EPISODE_ID}","error":"DrizzleQueryError"}`,
    );
    expect(clean(logged(), render(result))).toEqual([]);
  });

  it("finishing an upload whose asset GET fails: id + class + status", async () => {
    row({ status: "processing", muxAssetId: null, muxPlaybackId: null });
    muxAudit.retrieve.mockResolvedValue({
      id: "upload_dummy",
      asset_id: "b1",
      new_asset_settings: { passthrough: EPISODE_ID },
    });
    muxAudit.assetRetrieve.mockRejectedValue(vendorError(500));
    writes(async () => [{ id: EPISODE_ID }]);
    const logged = captureConsole();

    const result = await markEpisodeReprocessing(EPISODE_ID, "upload_dummy");

    expect(result).toEqual({ ok: true, replacing: false, unconfirmed: true });
    expect(logged()).toBe(
      `markEpisodeReprocessing: asset lookup failed {"episodeId":"${EPISODE_ID}","error":"InternalServerError","status":500}`,
    );
    expect(clean(logged())).toEqual([]);
  });

  it("a discard is logged by ids; a failed one by id + class", async () => {
    row({ muxPendingUploadId: "u1", muxPendingAssetId: "b1" });
    writes(async () => [{ id: EPISODE_ID }]);
    const done = captureConsole();
    await discardPendingVersion(EPISODE_ID, "b1");
    expect(done()).toBe(
      `mux: replacement discarded {"episodeId":"${EPISODE_ID}","assetId":"b1"}`,
    );
    vi.restoreAllMocks();

    writes(async () => {
      throw driverError();
    });
    const failed = captureConsole();
    const result = await discardPendingVersion(EPISODE_ID, "b1");
    expect(result).toEqual({ ok: false, code: "failed" });
    expect(failed()).toBe(
      `discardPendingVersion failed {"episodeId":"${EPISODE_ID}","error":"DrizzleQueryError"}`,
    );
    expect(clean(done(), failed())).toEqual([]);
  });

  it("«Проверить в Mux» whose upload GET fails: id + class + status", async () => {
    row({ muxPendingUploadId: "u1" });
    muxAudit.retrieve.mockRejectedValue(vendorError(503));
    const logged = captureConsole();

    const result = await reconcilePendingVersion(EPISODE_ID);

    expect(result).toEqual({ ok: false, code: "mux_unavailable" });
    expect(logged()).toBe(
      `reconcilePendingVersion: upload lookup failed {"episodeId":"${EPISODE_ID}","error":"InternalServerError","status":503}`,
    );
    expect(clean(logged(), render(result))).toEqual([]);
  });
});

describe("log audit · subject requests by address (pnpm -s export-email / erase-email, #339)", () => {
  // The address is the whole key of these two commands, so it is the one
  // thing they must never print: stdout and stderr of a terminal end up in
  // shell history, CI logs and chat pastes. The export FILE is the person's
  // data and holds the address by definition; what the commands SAY is the
  // reference `address#<hash>`, counts, row ids, an account's id and — on a
  // failure — the error's class and SQLSTATE. The worst cases seed the
  // markers into the rows and INTO the thrown text, the way the driver
  // quotes the statement's parameters.
  //
  // What this proves is the SCRIPT's own output: the `run…` functions are
  // called directly. pnpm's banner (`> tsx scripts/… <address>` on stdout
  // without `-s` — hence `pnpm -s` in every usage line, #398) and the
  // command line itself are outside it; the runbook says so.
  const MARKER_OTHER_ACCOUNT = "user_marker_other_account";
  const MARKERS = [MARKER_EMAIL, MARKER_NAME, MARKER_STORY, MARKER_OTHER_ACCOUNT];
  const ENV = { DATABASE_URL: "postgres://invalid.example.invalid/matio" };

  const reminderRow = {
    id: "rem_marker",
    email: MARKER_EMAIL,
    // Another account's id on a row of THIS address — the export drops it.
    userId: MARKER_OTHER_ACCOUNT,
  };
  const ideaRow = {
    id: "idea_marker",
    email: MARKER_EMAIL,
    authorName: MARKER_NAME,
    logline: "What if a banished postman had one last letter to deliver?",
    story: MARKER_STORY,
  };
  // A job application (#376): the candidate's name, address and own words.
  const applicationRow = {
    id: "job_marker",
    email: MARKER_EMAIL,
    fullName: MARKER_NAME,
    location: "Leak Marker City",
    message: MARKER_STORY,
  };

  /** What Drizzle 0.44+ throws: its wrapper quoting the query, the PostgresError on `.cause`. */
  function driverError(code: string) {
    const statement = `delete from "idea_submissions" where "email" = '${MARKER_EMAIL}' -- ${MARKER_NAME}`;
    return Object.assign(new Error(`Failed query: ${statement}`), {
      name: "DrizzleQueryError",
      cause: Object.assign(new Error(`${statement} — ${MARKER_STORY}`), {
        name: "PostgresError",
        code,
      }),
    });
  }

  /**
   * A database whose every table answers with the seeded rows (a clause is
   * not read — the point is what the command prints about them), whose
   * `users` answers with `accounts`, and which throws `failure` from the
   * statement named in `failOn`.
   */
  function addressDb(
    over: { accounts?: unknown[]; failOn?: "select" | "delete"; failure?: unknown } = {},
  ) {
    const rowsOf = (table: PgTable) => {
      const name = getTableName(table);
      if (name === "users") return over.accounts ?? [];
      if (name === "job_applications") return [applicationRow];
      return name === "show_reminders" ? [reminderRow] : [ideaRow];
    };
    const db = {
      select: () => ({
        from: (table: PgTable) => ({
          where: async () => {
            if (over.failOn === "select" && getTableName(table) !== "users") throw over.failure;
            return rowsOf(table);
          },
        }),
      }),
      delete: (table: PgTable) => ({
        where: () => ({
          returning: async () => {
            if (over.failOn === "delete") throw over.failure;
            return rowsOf(table);
          },
        }),
      }),
      transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(db),
    };
    return db as unknown as AddressDb;
  }

  function run(db: AddressDb) {
    const out: string[] = [];
    const err: string[] = [];
    const written: { path: string; content: string }[] = [];
    const deps = {
      getDb: async () => db,
      io: { out: (l: string) => out.push(l), err: (l: string) => err.push(l) },
      now: new Date("2026-10-03T12:00:00Z"),
      tmpDir: "/tmp/audit",
      writeFile: (path: string, content: string) => {
        written.push({ path, content });
      },
    };
    return { out, err, written, deps };
  }

  /** Markers found in what would leave the process: console, stdout, stderr, every Sentry call. */
  function leaked(logged: () => string, r: { out: string[]; err: string[] }): string[] {
    const outputs = [
      logged(),
      r.out.join("\n"),
      r.err.join("\n"),
      sentryMessage.mock.calls.map(render).join("\n"),
    ];
    return MARKERS.filter((marker) => outputs.some((o) => o.includes(marker)));
  }

  it("export: the summary and the path carry counts and the reference — the file holds the address, stdout never does", async () => {
    const logged = captureConsole();
    const r = run(addressDb());

    const code = await runExportEmail([MARKER_EMAIL], ENV, r.deps);

    expect(code).toBe(0);
    // The detector sees what it must: the person's file DOES hold the
    // address, the name and the story — so a clean stdout is a real result.
    expect(r.written).toHaveLength(1);
    expect(r.written[0].content).toContain(MARKER_EMAIL);
    expect(r.written[0].content).toContain(MARKER_NAME);
    expect(r.written[0].content).toContain(MARKER_STORY);
    // …but not another person's account id, and not in the file name either.
    expect(r.written[0].content).not.toContain(MARKER_OTHER_ACCOUNT);
    expect(r.written[0].path).not.toContain(MARKER_EMAIL.split("@")[0]);
    expect(r.out.join("\n")).toContain("show_reminders=1 idea_submissions=1 job_applications=1");
    expect(r.written[0].content).toContain("Leak Marker City");
    expect(r.out.join("\n")).not.toContain("Leak Marker City");
    expect(leaked(logged, r)).toEqual([]);
  });

  it("export: a database failure whose driver error quotes the address is reported by class and SQLSTATE only", async () => {
    const logged = captureConsole();
    const r = run(addressDb({ failOn: "select", failure: driverError("57014") }));

    const code = await runExportEmail([MARKER_EMAIL], ENV, r.deps);

    expect(code).toBe(1);
    expect(r.err).toEqual(["export-email failed (DrizzleQueryError/57014)"]);
    expect(r.written).toEqual([]);
    expect(leaked(logged, r)).toEqual([]);
  });

  it("export: a failed file write is reported by class and code — the path it quotes may name the address", async () => {
    const logged = captureConsole();
    const r = run(addressDb());
    r.deps.writeFile = () => {
      throw Object.assign(new Error(`EACCES: permission denied, open '/tmp/${MARKER_EMAIL}.json'`), {
        code: "EACCES",
      });
    };

    const code = await runExportEmail([MARKER_EMAIL, "--out", `/tmp/${MARKER_EMAIL}.json`], ENV, r.deps);

    expect(code).toBe(1);
    expect(r.err).toEqual(["export-email failed (Error/EACCES)"]);
    expect(leaked(logged, r)).toEqual([]);
  });

  it("export: a path the operator named after the address is elided from stdout", async () => {
    const logged = captureConsole();
    const r = run(addressDb());

    await runExportEmail([MARKER_EMAIL, "--out", `/tmp/${MARKER_EMAIL}.json`], ENV, r.deps);

    expect(r.out.at(-1)).toContain("<path elided");
    expect(leaked(logged, r)).toEqual([]);
  });

  it("erase: the dry run and the --apply summary are counts and row ids — rows seeded with the person's words never show", async () => {
    const logged = captureConsole();
    const dry = run(addressDb());
    const applied = run(addressDb());

    expect(await runEraseEmail([MARKER_EMAIL], ENV, dry.deps)).toBe(0);
    expect(await runEraseEmail([MARKER_EMAIL, "--apply"], ENV, applied.deps)).toBe(0);

    expect(dry.out.join("\n")).toContain("would delete: show_reminders=1 idea_submissions=1 job_applications=1");
    expect(dry.out.join("\n")).toContain("ids idea_submissions: idea_marker");
    expect(dry.out.join("\n")).toContain("ids job_applications: job_marker");
    expect(applied.out.join("\n")).toContain("deleted: show_reminders=1 idea_submissions=1 job_applications=1");
    expect(applied.out.join("\n")).toContain("ids show_reminders: rem_marker");
    expect(leaked(logged, dry)).toEqual([]);
    expect(leaked(logged, applied)).toEqual([]);
  });

  it("erase: a failure inside the transaction whose driver error quotes the address is reported by class and SQLSTATE only", async () => {
    const logged = captureConsole();
    const r = run(addressDb({ failOn: "delete", failure: driverError("40P01") }));

    const code = await runEraseEmail([MARKER_EMAIL, "--apply"], ENV, r.deps);

    expect(code).toBe(1);
    expect(r.err).toEqual(["erase-email failed (DrizzleQueryError/40P01)"]);
    expect(leaked(logged, r)).toEqual([]);
  });

  it("a refusal for an address with an account names the account by id — never the address or the name", async () => {
    const logged = captureConsole();
    const accounts = [{ id: "user_marker_account", email: MARKER_EMAIL, stripeCustomerId: "cus_marker" }];
    const exporting = run(addressDb({ accounts }));
    const erasing = run(addressDb({ accounts }));

    expect(await runExportEmail([MARKER_EMAIL], ENV, exporting.deps)).toBe(4);
    expect(await runEraseEmail([MARKER_EMAIL, "--apply"], ENV, erasing.deps)).toBe(4);

    expect(exporting.err.join("\n")).toContain("user_marker_account");
    expect(erasing.err.join("\n")).toContain("user_marker_account");
    expect(exporting.written).toEqual([]);
    expect(leaked(logged, exporting)).toEqual([]);
    expect(leaked(logged, erasing)).toEqual([]);
  });

  it("refused arguments are never echoed — a second positional or a mistyped address may be one", async () => {
    const logged = captureConsole();
    const cases = [
      [MARKER_EMAIL, "second.address@example.invalid"],
      [`${MARKER_NAME} <${MARKER_EMAIL}>`],
      [MARKER_EMAIL, `-${MARKER_EMAIL}`],
      [],
    ];
    for (const argv of cases) {
      const exporting = run(addressDb());
      const erasing = run(addressDb());

      expect(await runExportEmail(argv, ENV, exporting.deps), argv.join(" ")).toBe(2);
      expect(await runEraseEmail(argv, ENV, erasing.deps), argv.join(" ")).toBe(2);

      for (const r of [exporting, erasing]) {
        expect(leaked(logged, r)).toEqual([]);
        expect(r.err.join("\n")).not.toContain("second.address");
      }
    }
  });

  it("without DATABASE_URL both commands say how to pass it and print nothing about the address", async () => {
    const logged = captureConsole();
    const exporting = run(addressDb());
    const erasing = run(addressDb());

    expect(await runExportEmail([MARKER_EMAIL], {}, exporting.deps)).toBe(2);
    expect(await runEraseEmail([MARKER_EMAIL, "--apply"], {}, erasing.deps)).toBe(2);

    expect(exporting.err.join("\n")).toContain("DATABASE_URL must be passed explicitly");
    expect(erasing.err.join("\n")).toContain("DATABASE_URL must be passed explicitly");
    expect(leaked(logged, exporting)).toEqual([]);
    expect(leaked(logged, erasing)).toEqual([]);
  });
});

describe("log audit · a statement keyed on the address fails — unsubscribe and erasure (#350)", () => {
  // The statements that bind an address — the reminder rows and the story
  // ideas, by address — failing the way Drizzle fails: its wrapper repeats the
  // statement WITH its params, and the driver's error can quote the row again
  // in its text and `detail`. Before #350 nobody caught it: Next printed it
  // whole to the runtime log and handed it to Sentry. Every caller is driven
  // here — the one-click route, the confirm page's action, the Clerk
  // user.deleted webhook, the users mirror's late erasure and the app's
  // «Delete account» — and what comes out is read where it would land: the
  // console (Vercel's log), every Sentry call, and, for an error a caller
  // lets escape or hands to captureException, the bytes the real Sentry
  // server SDK with our options sends.
  const E = Buffer.from(MARKER_EMAIL).toString("base64url");
  const MARKERS = [MARKER_EMAIL, MARKER_NAME, E];
  const USER_ID = "user_erase_marker";
  const DSN = "https://dummy00000000000000000000000000@o0.ingest.de.sentry.io/0";

  function refusal(table: string, op = "delete from") {
    const cause = Object.assign(
      new Error(`terminating connection due to administrator command (row ${MARKER_NAME} <${MARKER_EMAIL}>)`),
      { name: "PostgresError", code: "57P01", detail: `Key (email)=(${MARKER_EMAIL})` },
    );
    return Object.assign(
      new Error(`Failed query: ${op} "${table}" where "${table}"."email" = $1\nparams: ${MARKER_EMAIL}`),
      { name: "DrizzleQueryError", cause },
    );
  }

  /**
   * What Next does with an error a route handler or an action lets escape:
   * prints it whole to the runtime log — Node's inspect, i.e. the message, the
   * stack, every own property and the `cause` chain — and hands it to
   * onRequestError (Sentry, below).
   */
  async function underNext<T>(run: () => Promise<T>): Promise<{ result?: T; escaped?: unknown }> {
    const { inspect } = await import("node:util");
    try {
      return { result: await run() };
    } catch (escaped) {
      console.error(inspect(escaped, { depth: 5 }));
      return { escaped };
    }
  }

  /** Every envelope the real server SDK, with our options and the cause chain on, sends for what `capture` reports. */
  async function sentryTransport(capture: (sdk: typeof SentrySdk) => void): Promise<string[]> {
    type Client = {
      init(): void;
      flush(timeout?: number): PromiseLike<boolean>;
      close(timeout?: number): PromiseLike<boolean>;
    };
    const require = createRequire(import.meta.url);
    const root = path.dirname(require.resolve("@sentry/nextjs/package.json"));
    const sdk = require(path.join(root, "build/cjs/index.server.js")) as typeof SentrySdk;
    const sent: string[] = [];
    const NodeClient = sdk.NodeClient as unknown as new (options: Record<string, unknown>) => Client;
    const client = new NodeClient({
      dsn: DSN,
      stackParser: sdk.defaultStackParser,
      integrations: [sdk.linkedErrorsIntegration(), sdk.requestDataIntegration()],
      transport: (options: Parameters<typeof sdk.createTransport>[0]) =>
        sdk.createTransport(options, async (request) => {
          sent.push(
            typeof request.body === "string" ? request.body : new TextDecoder().decode(request.body),
          );
          return { statusCode: 200 };
        }),
      ...sentryPrivacyOptions(sdk.withStaticSpan),
    });
    sdk.getCurrentScope().setClient(client as unknown as SentrySdk.NodeClient);
    client.init();
    try {
      capture(sdk);
      await client.flush(2000);
    } finally {
      await client.close(0);
      sdk.getCurrentScope().setClient(undefined);
    }
    return sent;
  }

  /** The bytes onRequestError would send for an escaped error. */
  async function sentryBytes(escaped: unknown, requestPath: string, routePath: string) {
    const sent = await sentryTransport((sdk) =>
      sdk.captureRequestError(
        escaped,
        { path: requestPath, method: "POST", headers: {} },
        { routerKind: "App Router", routePath, routeType: "route" },
      ),
    );
    expect(sent).toHaveLength(1); // the escaped error did go out
    return sent[0];
  }

  /**
   * The bytes the real SDK sends for every error the code under test handed
   * to Sentry.captureException — with its context, inside the request it
   * served (the URL, query string included, as the SDK records it).
   */
  async function reportedBytes(requestUrl: string) {
    const calls = sentryException.mock.calls;
    expect(calls.length).toBeGreaterThan(0);
    const sent = await sentryTransport((sdk) => {
      for (const [error, context] of calls) {
        sdk.withScope((scope) => {
          scope.setSDKProcessingMetadata({
            normalizedRequest: { url: requestUrl, method: "POST", headers: {} },
          });
          sdk.captureException(error, context);
        });
      }
    });
    expect(sent).toHaveLength(calls.length); // every report did go out
    return sent.join("\n");
  }

  /**
   * What the code under test handed to Sentry, as the call carries it. An
   * exception is read by its message and stack only: the SDK does not send
   * the object as it is handed over — its own properties and `cause` chain
   * go out through the privacy hooks, and reportedBytes() audits THOSE bytes.
   */
  function sentryMessages() {
    const shallow = (value: unknown) =>
      value instanceof Error ? `${value.message} ${value.stack ?? ""}` : render(value);
    return [
      ...sentryMessage.mock.calls.map(render),
      ...sentryException.mock.calls.map((call) => call.map(shallow).join(" ")),
    ].join("\n");
  }

  function expectNoMarker(...sinks: string[]) {
    for (const sink of sinks) {
      for (const marker of MARKERS) expect(sink).not.toContain(marker);
    }
  }

  // The reminder DELETE fails, or — once it went through — the ideas' opt-out
  // UPDATE does. Either way the address is still on a list.
  function unsubscribeFailsAt(table: "show_reminders" | "idea_submissions") {
    if (table === "show_reminders") {
      del.mockImplementation(() => ({
        where: () => ({
          returning: async () => {
            throw refusal("show_reminders");
          },
        }),
      }));
      return;
    }
    del.mockImplementation(() => ({ where: () => ({ returning: async () => [{ id: "rem_1" }] }) }));
    update.mockImplementation(() => ({
      set: () => ({
        where: async () => {
          throw refusal("idea_submissions", "update");
        },
      }),
    }));
  }

  async function link() {
    const { unsubscribeToken } = await import("@/lib/email-unsubscribe");
    return { e: E, t: unsubscribeToken(MARKER_EMAIL) };
  }

  it("backstop: even the raw driver error, had it escaped, reaches the Sentry transport without the address — the runtime log was the leak", async () => {
    // The address in all three places the driver can put it: the wrapper's
    // `params:` (cut by stripQueryParams), the cause's OWN message (no
    // `params:` there — only redactEmails on the linked chain holds it) and
    // `detail`. Only the address: a non-email value quoted in a cause's own
    // message is NOT cut (registry, #326).
    const raw = Object.assign(
      new Error(`Failed query: delete from "show_reminders" where "show_reminders"."email" = $1\nparams: ${MARKER_EMAIL}`),
      {
        name: "DrizzleQueryError",
        cause: Object.assign(
          new Error(`terminating connection due to administrator command while deleting ${MARKER_EMAIL}`),
          { name: "PostgresError", code: "57P01", detail: `Key (email)=(${MARKER_EMAIL})` },
        ),
      },
    );
    const { t } = await link();

    const sent = await sentryBytes(raw, `/api/email/unsubscribe?e=${E}&t=${t}`, "/api/email/unsubscribe");

    expect(sent).toContain("DrizzleQueryError");
    // The cause did go out (the linked chain) — with the address cut from it.
    expect(sent).toContain("terminating connection due to administrator command while deleting");
    expectNoMarker(sent);
  });

  it.each(["show_reminders", "idea_submissions"] as const)(
    "one-click (RFC 8058): a failed %s statement answers 500 — never a 2xx — logged by class and SQLSTATE only, reported with its stack and no address",
    async (table) => {
      unsubscribeFailsAt(table);
      const { e, t } = await link();
      const { POST: oneClick } = await import("@/app/api/email/unsubscribe/route");
      const logged = captureConsole();

      const { result: res, escaped } = await underNext(() =>
        oneClick({
          nextUrl: new URL(`https://matio.tv/api/email/unsubscribe?e=${e}&t=${t}`),
        } as unknown as Parameters<typeof oneClick>[0]),
      );

      expect(escaped).toBeUndefined();
      expect(res?.status).toBe(500);
      const body = JSON.stringify(await res!.json());
      expect(body).toBe('{"error":"server_error"}');
      expectNoMarker(logged(), body, sentryMessages());
      expect(logged()).toContain("email unsubscribe (one-click): failed");
      expect(logged()).toContain('"code":"57P01"');
      expect(logged()).toContain("DrizzleQueryError");
      expect(sentryMessages()).toContain('"code":"57P01"');
      // What actually leaves for Sentry: the redacted error with its stack,
      // the tags, the request — the link's query string (the address,
      // base64url) stripped.
      const sent = await reportedBytes(`https://matio.tv/api/email/unsubscribe?e=${e}&t=${t}`);
      expectNoMarker(sent);
      expect(sent).not.toContain(t);
      expect(sent).toContain("by address failed");
      expect(sent).toContain('"function":"withRedactedFailure"'); // the stack went out
      expect(sent).toContain('"tags":{"code":"57P01","name":"DrizzleQueryError"}');
      expect(sent).toContain('"url":"https://matio.tv/api/email/unsubscribe"');
    },
  );

  it("confirm page: a failed unsubscribe never reaches the done page — it escapes to the error page as class and SQLSTATE, the address nowhere", async () => {
    unsubscribeFailsAt("show_reminders");
    const { e, t } = await link();
    const { confirmUnsubscribe } = await import("@/app/(public)/unsubscribe/actions");
    const logged = captureConsole();

    const { escaped } = await underNext(() => confirmUnsubscribe(e, t));

    // An error, not the redirect to `?done=1` (Next's redirect is a throw too).
    expect(escaped).toBeInstanceOf(Error);
    expect((escaped as { digest?: string }).digest).toBeUndefined();
    expect((escaped as Error).message).toBe("confirmUnsubscribe: failed (DrizzleQueryError, 57P01)");
    const sent = await sentryBytes(escaped, `/unsubscribe?e=${e}&t=${t}`, "/unsubscribe");
    expectNoMarker(logged(), sent, sentryMessages());
    expect(logged()).toContain("confirmUnsubscribe: failed");
    expect(sent).toContain("confirmUnsubscribe: failed");
  });

  describe("erasure", () => {
    beforeEach(() => {
      vi.stubEnv("POSTHOG_PERSONAL_API_KEY", "");
      vi.stubEnv("POSTHOG_PROJECT_ID", "");
      accountAudit.clerkGetUser.mockReset();
      accountAudit.clerkDelete.mockReset().mockResolvedValue({ id: "user_1" });
    });

    function selectChain(rows: unknown[]) {
      const chain = { from: () => chain, where: () => chain, limit: async () => rows };
      return chain;
    }

    /** The users row eraseUser reads (the address in it), no live subscription, the tombstone goes in — then a by-address DELETE fails. */
    function erasureFailsAt(table: "show_reminders" | "idea_submissions") {
      select
        .mockImplementationOnce(() =>
          selectChain([{ email: MARKER_EMAIL, stripeCustomerId: "cus_dummy" }]),
        )
        .mockImplementation(() => selectChain([]));
      insert.mockImplementation(() => ({
        values: () => ({ onConflictDoNothing: async () => undefined }),
      }));
      del.mockImplementation((t: PgTable) => ({
        where: () => ({
          returning: async () => {
            if (getTableName(t) === table) throw refusal(table);
            return [];
          },
        }),
      }));
    }

    function userDeleted() {
      clerkVerify.mockResolvedValue({
        type: "user.deleted",
        object: "event",
        data: { id: USER_ID, object: "user", deleted: true },
      });
    }

    it.each(["show_reminders", "idea_submissions"] as const)(
      "Clerk user.deleted: a failed %s DELETE answers 500 (Clerk retries), logged by id, class and SQLSTATE only, reported with its stack and no address",
      async (table) => {
        erasureFailsAt(table);
        userDeleted();
        const logged = captureConsole();

        const { result: res, escaped } = await underNext(() =>
          clerkWebhook(new Request("https://matio.tv/api/webhooks/clerk", { method: "POST" }) as never),
        );

        expect(escaped).toBeUndefined();
        expect(res?.status).toBe(500);
        const body = await res!.text();
        expectNoMarker(logged(), body, sentryMessages());
        expect(logged()).toContain("user.deleted: erasure failed");
        expect(logged()).toContain(USER_ID);
        expect(logged()).toContain('"code":"57P01"');
        expect(sentryMessages()).toContain(USER_ID);
        const sent = await reportedBytes("https://matio.tv/api/webhooks/clerk");
        expectNoMarker(sent);
        expect(sent).toContain(`erase user: delete ${table} by address failed`);
        expect(sent).toContain('"function":"eraseUser"'); // the stack went out
        expect(sent).toContain(`"userId":"${USER_ID}"`);
      },
    );

    it("Clerk user.deleted: a failure NOT redacted at the source — the tombstone write — goes to Sentry with its cause and stack, the address still cut", async () => {
      // Whatever else eraseUser throws binds ids only; this one's cause quotes
      // the address anyway, to prove the scrubbers hold on the raw chain the
      // route now hands to captureException.
      select
        .mockImplementationOnce(() =>
          selectChain([{ email: MARKER_EMAIL, stripeCustomerId: "cus_dummy" }]),
        )
        .mockImplementation(() => selectChain([]));
      insert.mockImplementation(() => ({
        values: () => ({
          onConflictDoNothing: async () => {
            throw Object.assign(
              new Error(`Failed query: insert into "erased_customers" ("stripe_customer_id") values ($1)\nparams: cus_dummy`),
              {
                name: "DrizzleQueryError",
                cause: Object.assign(new Error(`connection reset while erasing ${MARKER_EMAIL}`), {
                  name: "PostgresError",
                  code: "08006",
                  detail: `Key (email)=(${MARKER_EMAIL})`,
                }),
              },
            );
          },
        }),
      }));
      userDeleted();
      const logged = captureConsole();

      const { result: res, escaped } = await underNext(() =>
        clerkWebhook(new Request("https://matio.tv/api/webhooks/clerk", { method: "POST" }) as never),
      );

      expect(escaped).toBeUndefined();
      expect(res?.status).toBe(500);
      expect(del).not.toHaveBeenCalled(); // nothing goes before the tombstone
      expectNoMarker(logged(), sentryMessages());
      expect(logged()).toContain('"code":"08006"');
      const sent = await reportedBytes("https://matio.tv/api/webhooks/clerk");
      expectNoMarker(sent);
      expect(sent).toContain("connection reset while erasing"); // the cause did go out
      expect(sent).toContain('"function":"eraseUser"');
      expect(sent).toContain('"code":"08006"');
    });

    it("users mirror (#380): a late erasure whose DELETE fails escapes the user.created webhook as class and SQLSTATE — the address nowhere", async () => {
      const NEW_ID = "user_new_marker";
      const STALE_ID = "user_stale_marker";
      clerkVerify.mockResolvedValue({
        type: "user.created",
        object: "event",
        data: {
          id: NEW_ID,
          object: "user",
          primary_email_address_id: "idn_1",
          email_addresses: [{ id: "idn_1", email_address: MARKER_EMAIL }],
        },
      });
      // The new account is alive; the row holding its address belongs to one
      // Clerk no longer knows — so the mirror erases it, late.
      accountAudit.clerkGetUser.mockImplementation(async (id: string) => {
        if (id === STALE_ID) {
          throw Object.assign(new Error("not found"), { name: "ClerkAPIResponseError", status: 404 });
        }
        return { primaryEmailAddress: { emailAddress: MARKER_EMAIL }, emailAddresses: [] };
      });
      insert.mockImplementationOnce(() => ({
        values: () => ({
          onConflictDoNothing: async () => {
            throw Object.assign(new Error(`Failed query: insert into "users"\nparams: ${NEW_ID},${MARKER_EMAIL}`), {
              cause: Object.assign(new Error("duplicate key"), {
                code: "23505",
                constraint_name: "users_email_unique",
              }),
            });
          },
        }),
      }));
      select.mockImplementationOnce(() => selectChain([{ id: STALE_ID }]));
      erasureFailsAt("show_reminders");
      const logged = captureConsole();

      const { escaped } = await underNext(() =>
        clerkWebhook(new Request("https://matio.tv/api/webhooks/clerk", { method: "POST" }) as never),
      );

      // Escapes by design (500 → Svix redelivers), and carries nothing of the address.
      expect(escaped).toMatchObject({
        name: "DrizzleQueryError",
        code: "57P01",
        message: "erase user: delete show_reminders by address failed",
      });
      const sent = await sentryBytes(escaped, "/api/webhooks/clerk", "/api/webhooks/clerk");
      expectNoMarker(logged(), sent, sentryMessages());
    });

    it("app «Delete account» (#309): a failed by-address DELETE answers 500 with the SQLSTATE through Drizzle's wrapper, the address nowhere", async () => {
      erasureFailsAt("idea_submissions");
      const logged = captureConsole();

      const { result: res, escaped } = await underNext(() =>
        deleteAccount(
          new Request("https://matio.tv/api/v1/account/delete", {
            method: "POST",
            headers: { authorization: "Bearer sess_dummy" },
          }) as never,
        ),
      );

      expect(escaped).toBeUndefined();
      expect(res?.status).toBe(500);
      expect(accountAudit.clerkDelete).not.toHaveBeenCalled();
      const body = JSON.stringify(await res!.json());
      expectNoMarker(logged(), body, sentryMessages());
      expect(logged()).toContain("account delete: erasure FAILED");
      expect(logged()).toContain('"code":"57P01"');
    });
  });

  describe("the rest of them (#425) — the users mirror, the reminder capture, the pay-first claim", () => {
    // The same failure on the address-binding statements #350 left: the users
    // mirror's own four (the Clerk user.created webhook lets the failure
    // escape — Next answers 500, Svix redelivers), the series-end overlay's
    // reminder upsert (answered as a typed server_error) and the pay-first
    // claim's users upsert and its lookup by address (still thrown — the
    // Stripe webhook rolls its event claim back on it, Stripe retries).
    const NEW_ID = "user_new_marker";
    const STALE_ID = "user_stale_marker";
    const MOVED = "moved.leak.marker@example.invalid";

    /** A select answering `rows` whether it ends in .limit() or is awaited as it is (a count). */
    function rowsOf(rows: unknown[]) {
      const chain = {
        from: () => chain,
        where: () => chain,
        limit: async () => rows,
        then: (resolve: (value: unknown[]) => unknown, reject?: (reason: unknown) => unknown) =>
          Promise.resolve(rows).then(resolve, reject),
      };
      return chain;
    }

    function failingSelect(error: Error) {
      const chain = {
        from: () => chain,
        where: () => chain,
        limit: async () => {
          throw error;
        },
      };
      return chain;
    }

    /** The insert losing to users_email_unique — the address in the params and the detail. */
    function emailTaken() {
      return Object.assign(
        new Error(
          `Failed query: insert into "users" ("id", "email") values ($1, $2)\nparams: ${NEW_ID},${MARKER_EMAIL}`,
        ),
        {
          name: "DrizzleQueryError",
          cause: Object.assign(
            new Error('duplicate key value violates unique constraint "users_email_unique"'),
            {
              name: "PostgresError",
              code: "23505",
              constraint_name: "users_email_unique",
              detail: `Key (email)=(${MARKER_EMAIL}) already exists.`,
            },
          ),
        },
      );
    }

    describe("users mirror (#380) behind the Clerk user.created webhook", () => {
      function userCreated() {
        clerkVerify.mockResolvedValue({
          type: "user.created",
          object: "event",
          data: {
            id: NEW_ID,
            object: "user",
            created_at: Date.parse("2026-10-01T05:56:00Z"),
            primary_email_address_id: "idn_1",
            email_addresses: [{ id: "idn_1", email_address: MARKER_EMAIL }],
          },
        });
        // The new account is alive (#336); the holder of the address, when
        // asked, has moved on to another one.
        accountAudit.clerkGetUser.mockReset().mockImplementation(async (id: string) => {
          const address = id === NEW_ID ? MARKER_EMAIL : MOVED;
          return {
            primaryEmailAddress: { emailAddress: address },
            emailAddresses: [{ emailAddress: address }],
          };
        });
      }

      /** The users inserts, in order: an error is thrown, undefined goes through. */
      function usersInserts(...answers: (Error | undefined)[]) {
        insert.mockImplementation(() => ({
          values: () => ({
            onConflictDoNothing: async () => {
              const answer = answers.shift();
              if (answer) throw answer;
            },
          }),
        }));
      }

      it.each([
        [
          "the insert",
          "users mirror: insert users row",
          () => usersInserts(refusal("users", "insert into")),
        ],
        [
          "the lookup of the row holding the address",
          "users mirror: find the users row by address",
          () => {
            usersInserts(emailTaken());
            select.mockImplementation(() => failingSelect(refusal("users", "select from")));
          },
        ],
        [
          "the correction of the holder's stale address",
          "users mirror: correct users.email by address",
          () => {
            usersInserts(emailTaken());
            select.mockImplementation(() => rowsOf([{ id: STALE_ID }]));
            update.mockImplementation(() => ({
              set: () => ({
                where: async () => {
                  // Both addresses are this statement's params.
                  throw Object.assign(refusal("users", "update"), {
                    message: `Failed query: update "users" set "email" = $1 where ("users"."id" = $2 and "users"."email" = $3)\nparams: ${MOVED},${STALE_ID},${MARKER_EMAIL}`,
                  });
                },
              }),
            }));
          },
        ],
        [
          "the repeated insert",
          "users mirror: insert users row again",
          () => {
            // The holder left between the two statements; the repeat fails.
            usersInserts(emailTaken(), refusal("users", "insert into"));
            select.mockImplementation(() => rowsOf([]));
          },
        ],
      ])(
        "%s fails: it escapes the webhook (500, Svix redelivers) as the statement's name, class and SQLSTATE — the address nowhere",
        async (_label, statement, arrange) => {
          userCreated();
          arrange();
          const logged = captureConsole();

          const { escaped } = await underNext(() =>
            clerkWebhook(new Request("https://matio.tv/api/webhooks/clerk", { method: "POST" }) as never),
          );

          expect(escaped).toMatchObject({
            name: "DrizzleQueryError",
            code: "57P01",
            message: `${statement} failed`,
          });
          expect((escaped as { cause?: unknown }).cause).toBeUndefined();
          const sent = await sentryBytes(escaped, "/api/webhooks/clerk", "/api/webhooks/clerk");
          expectNoMarker(logged(), sent, sentryMessages());
          for (const sink of [logged(), sent]) expect(sink).not.toContain(MOVED);
          expect(sent).toContain(`${statement} failed`);
          expect(sent).toContain('"function":"withRedactedFailure"'); // the stack went out
        },
      );
    });

    it("reminder capture: a failed upsert answers server_error — the overlay's generic error — logged by show id, class and SQLSTATE, reported with its stack and no address", async () => {
      select
        // The show is published…
        .mockImplementationOnce(() => rowsOf([{ id: "show_marker" }]))
        // …and the brake has counted no recent rows.
        .mockImplementation(() => rowsOf([{ n: 0 }]));
      insert.mockImplementation(() => ({
        values: () => ({
          onConflictDoUpdate: async () => {
            throw refusal("show_reminders", "insert into");
          },
        }),
      }));
      const { subscribeToShowReminder } = await import("@/app/watch/actions");
      const logged = captureConsole();

      const { result, escaped } = await underNext(() =>
        // A uuid, as the overlay sends; the log names the id of the row found.
        subscribeToShowReminder({
          showId: "5b0e7d1c-4a2f-4c3e-8d9b-0a1b2c3d4e5f",
          email: MARKER_EMAIL,
        }),
      );

      expect(escaped).toBeUndefined();
      expect(result).toEqual({ ok: false, reason: "server_error" });
      expectNoMarker(logged(), sentryMessages());
      expect(logged()).toContain("subscribeToShowReminder: failed");
      expect(logged()).toContain('"showId":"show_marker"');
      expect(logged()).toContain('"code":"57P01"');
      const sent = await reportedBytes("https://matio.tv/watch/some-show");
      expectNoMarker(sent);
      expect(sent).toContain("reminder capture: upsert show_reminders by address failed");
      expect(sent).toContain('"function":"withRedactedFailure"'); // the stack went out
      expect(sent).toContain('"showId":"show_marker"');
    });

    describe("pay-first claim (#385)", () => {
      const LIVE_ID = "user_live_marker";
      const CUSTOMER_ID = "cus_marker";
      const guestSub = {
        id: "sub_marker",
        object: "subscription",
        status: "active",
        metadata: { guest: "1" },
        customer: CUSTOMER_ID,
        items: { data: [] },
      };

      async function realClaim() {
        const actual = await vi.importActual<typeof import("@/lib/guest-checkout")>(
          "@/lib/guest-checkout",
        );
        return actual.claimGuestCheckout;
      }

      /** The event claim goes in; the buyer's users row does not. */
      function usersUpsertRefused() {
        const refused = async () => {
          throw refusal("users", "insert into");
        };
        insert.mockImplementation((table: unknown) =>
          table === stripeEvents
            ? {
                values: () => ({
                  onConflictDoNothing: () => ({
                    returning: async () => [{ eventId: "evt_marker" }],
                  }),
                }),
              }
            : { values: () => ({ onConflictDoUpdate: refused, onConflictDoNothing: refused }) },
        );
      }

      beforeEach(() => {
        // Clerk knows the address under the live id; no row is bound to the
        // customer, none to the live id, none holds the address.
        guestClaimAudit.getUserList.mockResolvedValue({ data: [{ id: LIVE_ID }] });
        select.mockImplementation(() => rowsOf([]));
        usersUpsertRefused();
      });

      it("Stripe webhook: the failure still rolls the event claim back (500, Stripe retries) and is printed without the address the customer carries", async () => {
        vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_dummy");
        guestClaimAudit.claim.mockImplementation(
          (await realClaim()) as (...args: unknown[]) => Promise<unknown>,
        );
        guestClaimAudit.customerRetrieve.mockResolvedValue({
          id: CUSTOMER_ID,
          object: "customer",
          email: MARKER_EMAIL,
          name: MARKER_NAME,
        });
        guestClaimAudit.constructEvent.mockReturnValue({
          id: "evt_marker",
          type: "customer.subscription.created",
          data: { object: guestSub },
        });
        stripeRetrieve.mockResolvedValue(guestSub);
        del.mockImplementation(() => ({ where: async () => undefined }));
        const logged = captureConsole();

        const res = await stripeWebhook(
          new Request("https://matio.test/api/webhooks/stripe", {
            method: "POST",
            headers: { "stripe-signature": "t=1,v1=dummy" },
            body: "{}",
          }) as never,
        );

        expect(res.status).toBe(500);
        expect(del).toHaveBeenCalledTimes(1); // the event claim is rolled back
        // The address did flow through the real claim.
        expect(guestClaimAudit.getUserList).toHaveBeenCalledWith({ emailAddress: [MARKER_EMAIL] });
        // What Node prints for the route's `console.error("…", err)`: the
        // error with its own properties and its cause chain.
        const { inspect } = await import("node:util");
        const printed = vi
          .mocked(console.error)
          .mock.calls.flat()
          .map((arg) => inspect(arg, { depth: 5 }))
          .join("\n");
        expect(printed).toContain("Stripe webhook handler error");
        expect(printed).toContain("guest checkout: upsert users row failed");
        expect(printed).toContain("57P01");
        expectNoMarker(logged(), printed, sentryMessages());
      });

      it("/welcome's path: the lookup by address after the failed upsert fails too — the claim throws that statement, redacted", async () => {
        select
          .mockImplementationOnce(() => rowsOf([])) // the row bound to the customer
          .mockImplementationOnce(() => rowsOf([])) // the live id's own row
          .mockImplementation(() => failingSelect(refusal("users", "select from")));
        const claim = await realClaim();

        const error = await claim(guestSub as never, { emailHint: MARKER_EMAIL }).then(
          () => null,
          (e: unknown) => e,
        );

        expect(error).toMatchObject({
          name: "DrizzleQueryError",
          code: "57P01",
          message: "guest checkout: find the users row by address failed",
        });
        const { inspect } = await import("node:util");
        expectNoMarker(inspect(error, { depth: 5 }));
      });
    });
  });
});
