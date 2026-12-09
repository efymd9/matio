import crypto from "node:crypto";
import { is, type SQL } from "drizzle-orm";
import { getTableConfig, PgDialect, PgTable } from "drizzle-orm/pg-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

// The database is faked at the query-builder boundary and everything else is
// real: the Svix signature check runs for real against a fake secret, the
// Drizzle schema is the real one (its FK actions are the cascade), and the
// predicates the handler hands the driver are rendered to SQL and asserted —
// what is under test is WHICH rows the handler asks Postgres to touch, and
// that an unsigned request touches none. Stripe is a spy: what matters is
// which subscription the handler asks Stripe to cancel, and that Stripe
// failing changes nothing about the erasure.
const h = vi.hoisted(() => ({
  userRow: undefined as
    | { email: string; stripeCustomerId: string | null }
    | undefined,
  liveSub: undefined as { stripeSubscriptionId: string } | undefined,
  selects: [] as { table: string; where: unknown }[],
  deletes: [] as { table: string; where: unknown }[],
  inserts: [] as { table: string; values: unknown }[],
  // Every write in the order the handler issued it — the tombstone has to
  // land BEFORE the users row goes.
  writes: [] as string[],
  insertFails: undefined as Error | undefined,
  // user.created × an address held by another row (#380): the users insert's
  // answers in order (undefined = it goes through), the row the address
  // lookup finds, the mirror correction's writes, and Clerk's answer about
  // the holder.
  usersInsertResults: [] as (Error | undefined)[],
  holderRow: undefined as { id: string } | undefined,
  updates: [] as { table: string; set: unknown; where: unknown }[],
  clerkGetUser: vi.fn(),
  stripeUpdate: vi.fn(),
  stripeSearch: vi.fn(),
  sentryMessage: vi.fn(),
  sentryException: vi.fn(),
}));

vi.mock("@/db", async () => {
  const { getTableName } = await import("drizzle-orm");
  const { PgDialect } = await import("drizzle-orm/pg-core");
  type Table = Parameters<typeof getTableName>[0];
  const byEmail = (where: unknown) =>
    new PgDialect().sqlToQuery(where as SQL).sql === '"users"."email" = $1';
  return {
    db: {
      select: () => ({
        from: (table: Table) => ({
          where: (where: unknown) => ({
            limit: async () => {
              const name = getTableName(table);
              h.selects.push({ table: name, where });
              if (name === "users" && byEmail(where)) {
                return h.holderRow ? [h.holderRow] : [];
              }
              if (name === "users") return h.userRow ? [h.userRow] : [];
              if (name === "subscriptions") return h.liveSub ? [h.liveSub] : [];
              throw new Error(`unexpected select from ${name}`);
            },
          }),
        }),
      }),
      delete: (table: Table) => ({
        where: (where: unknown) => {
          const name = getTableName(table);
          h.deletes.push({ table: name, where });
          h.writes.push(`delete ${name}`);
          return Object.assign(Promise.resolve(undefined), {
            returning: async () =>
              name === "show_reminders"
                ? [{ id: "rem_1" }, { id: "rem_2" }]
                : name === "idea_submissions"
                  ? [{ id: "idea_1" }]
                  : name === "job_applications"
                    ? [{ id: "job_1" }]
                    : [],
          });
        },
      }),
      insert: (table: Table) => ({
        values: (values: unknown) => ({
          onConflictDoNothing: async () => {
            if (h.insertFails) throw h.insertFails;
            const name = getTableName(table);
            const fails = name === "users" ? h.usersInsertResults.shift() : undefined;
            if (fails) throw fails;
            h.inserts.push({ table: name, values });
            h.writes.push(`insert ${name}`);
          },
        }),
      }),
      update: (table: Table) => ({
        set: (set: unknown) => ({
          where: async (where: unknown) => {
            const name = getTableName(table);
            h.updates.push({ table: name, set, where });
            h.writes.push(`update ${name}`);
          },
        }),
      }),
    },
  };
});

vi.mock("@clerk/nextjs/server", () => ({
  clerkClient: async () => ({ users: { getUser: h.clerkGetUser } }),
}));

vi.mock("@/lib/stripe", () => ({
  getStripe: () => ({
    subscriptions: { update: h.stripeUpdate },
    customers: { search: h.stripeSearch },
  }),
}));

vi.mock("@sentry/nextjs", () => ({
  captureMessage: h.sentryMessage,
  captureException: h.sentryException,
}));

import * as schema from "@/db/schema";
import { POST } from "./route";

// Obviously fake, and shaped like the real thing (`whsec_` + base64) so the
// verifier's secret parsing runs the same code path as production.
const SIGNING_SECRET = `whsec_${Buffer.from("dummy-clerk-webhook-secret").toString("base64")}`;
const USER_ID = "user_2abc";
const EMAIL = "someone@example.invalid";

/** A request signed the way Clerk (Svix / Standard Webhooks) signs it. */
function signed(
  event: unknown,
  opts: { headers?: Record<string, string>; tamper?: boolean } = {},
) {
  const body = JSON.stringify(event);
  const id = "msg_test";
  const ts = String(Math.floor(Date.now() / 1000));
  const key = Buffer.from(SIGNING_SECRET.slice("whsec_".length), "base64");
  const signature = crypto
    .createHmac("sha256", key)
    .update(`${id}.${ts}.${body}`)
    .digest("base64");
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "svix-id": id,
    "svix-timestamp": ts,
    "svix-signature": `v1,${signature}`,
    ...opts.headers,
  };
  return new Request("https://matio.tv/api/webhooks/clerk", {
    method: "POST",
    headers,
    body: opts.tamper ? body.replace(USER_ID, "user_other") : body,
  }) as unknown as Parameters<typeof POST>[0];
}

const userDeleted = (id?: string) => ({
  type: "user.deleted",
  object: "event",
  data: { object: "user", deleted: true, ...(id ? { id } : {}) },
});

const userCreated = (
  emails: { id: string; email_address: string }[],
  extra: Record<string, unknown> = {},
) => ({
  type: "user.created",
  object: "event",
  data: {
    id: USER_ID,
    object: "user",
    primary_email_address_id: emails[0]?.id ?? null,
    email_addresses: emails,
    ...extra,
  },
});

/** Render a Drizzle predicate the way the driver would see it. */
function render(where: unknown) {
  return new PgDialect().sqlToQuery(where as SQL);
}

beforeEach(() => {
  h.userRow = { email: EMAIL, stripeCustomerId: null };
  h.liveSub = undefined;
  h.selects.length = 0;
  h.deletes.length = 0;
  h.inserts.length = 0;
  h.writes.length = 0;
  h.insertFails = undefined;
  h.usersInsertResults.length = 0;
  h.holderRow = undefined;
  h.updates.length = 0;
  h.clerkGetUser.mockReset();
  h.stripeUpdate.mockReset().mockResolvedValue({ id: "sub_dummy" });
  // Stripe knows no customer for the address unless a case says otherwise.
  h.stripeSearch.mockReset().mockResolvedValue({ data: [], has_more: false });
  h.sentryMessage.mockReset();
  h.sentryException.mockReset();
  vi.stubEnv("CLERK_WEBHOOK_SIGNING_SECRET", SIGNING_SECRET);
  // PostHog is off unless a case turns it on: with credentials in the
  // shell the erasure would otherwise reach the real persons endpoint.
  vi.stubEnv("POSTHOG_PERSONAL_API_KEY", "");
  vi.stubEnv("POSTHOG_PROJECT_ID", "");
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Clerk webhook · signature", () => {
  it("refuses an unsigned request and touches nothing", async () => {
    const res = await POST(
      signed(userDeleted(USER_ID), {
        headers: { "svix-signature": "", "svix-id": "", "svix-timestamp": "" },
      }),
    );

    expect(res.status).toBe(400);
    expect(h.selects).toEqual([]);
    expect(h.deletes).toEqual([]);
  });

  it("refuses a payload whose body no longer matches its signature", async () => {
    const res = await POST(signed(userDeleted(USER_ID), { tamper: true }));

    expect(res.status).toBe(400);
    expect(h.deletes).toEqual([]);
  });

  it("refuses a signature made with another secret", async () => {
    vi.stubEnv(
      "CLERK_WEBHOOK_SIGNING_SECRET",
      `whsec_${Buffer.from("some-other-dummy-secret").toString("base64")}`,
    );

    const res = await POST(signed(userDeleted(USER_ID)));

    expect(res.status).toBe(400);
    expect(h.deletes).toEqual([]);
  });
});

describe("Clerk webhook · user.deleted", () => {
  it("erases the reminder rows, the story ideas, the job applications and the mirror row, in that order", async () => {
    const res = await POST(signed(userDeleted(USER_ID)));

    expect(res.status).toBe(200);
    expect(h.deletes.map((d) => d.table)).toEqual([
      "show_reminders",
      "idea_submissions",
      "job_applications",
      "users",
    ]);

    // Reminder rows: every row for the account's address OR linked to the
    // account — erased BEFORE the users row, while the user_id link exists.
    const reminders = render(h.deletes[0].where);
    expect(reminders.sql).toBe(
      '("show_reminders"."email" = $1 or "show_reminders"."user_id" = $2)',
    );
    expect(reminders.params).toEqual([EMAIL, USER_ID]);

    // Story ideas (#297): by the account's address alone — the table has no
    // user_id and no FK on users, so no cascade would ever reach it; erased
    // BEFORE the users row, while the address is still readable.
    const ideas = render(h.deletes[1].where);
    expect(ideas.sql).toBe('"idea_submissions"."email" = $1');
    expect(ideas.params).toEqual([EMAIL]);

    // Job applications (#376): the same shape and the same reason — by the
    // address alone, before the users row.
    const applications = render(h.deletes[2].where);
    expect(applications.sql).toBe('"job_applications"."email" = $1');
    expect(applications.params).toEqual([EMAIL]);

    // The users row: one DELETE by Clerk id; the cascades take the rest.
    const user = render(h.deletes[3].where);
    expect(user.sql).toBe('"users"."id" = $1');
    expect(user.params).toEqual([USER_ID]);
  });

  it("matches reminder rows by the lowercased address", async () => {
    h.userRow = { email: "Someone@Example.INVALID", stripeCustomerId: null };

    await POST(signed(userDeleted(USER_ID)));

    expect(render(h.deletes[0].where).params[0]).toBe("someone@example.invalid");
  });

  it("matches story idea and job application rows by the lowercased address too (#297, #376) — they are stored lowercased", async () => {
    h.userRow = { email: "Someone@Example.INVALID", stripeCustomerId: null };

    await POST(signed(userDeleted(USER_ID)));

    const ideas = h.deletes.find((d) => d.table === "idea_submissions");
    expect(render(ideas?.where).params).toEqual(["someone@example.invalid"]);
    const applications = h.deletes.find((d) => d.table === "job_applications");
    expect(render(applications?.where).params).toEqual(["someone@example.invalid"]);
  });

  it("is idempotent: a redelivery for an already-erased user is a 200 no-op", async () => {
    h.userRow = undefined;

    const res = await POST(signed(userDeleted(USER_ID)));

    expect(res.status).toBe(200);
    expect(h.deletes).toEqual([]);
    expect(h.inserts).toEqual([]);
    expect(h.stripeUpdate).not.toHaveBeenCalled();
  });

  it("stays quiet about a legacy Stripe customer without a live subscription", async () => {
    h.userRow = { email: EMAIL, stripeCustomerId: "cus_dummy" };
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await POST(signed(userDeleted(USER_ID)));

    expect(res.status).toBe(200);
    expect(error).not.toHaveBeenCalled();
    expect(h.stripeUpdate).not.toHaveBeenCalled();
    expect(h.sentryMessage).not.toHaveBeenCalled();
    expect(h.deletes.map((d) => d.table)).toEqual([
      "show_reminders",
      "idea_submissions",
      "job_applications",
      "users",
    ]);
  });

  it("acknowledges a payload without an id and touches nothing", async () => {
    const res = await POST(signed(userDeleted()));

    expect(res.status).toBe(200);
    expect(h.selects).toEqual([]);
    expect(h.deletes).toEqual([]);
  });
});

describe("Clerk webhook · user.deleted × a live Stripe subscription (#164)", () => {
  beforeEach(() => {
    h.userRow = { email: EMAIL, stripeCustomerId: "cus_dummy" };
    h.liveSub = { stripeSubscriptionId: "sub_dummy" };
  });

  it("asks Stripe to cancel it at period end, then erases", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await POST(signed(userDeleted(USER_ID)));

    expect(res.status).toBe(200);
    expect(h.stripeUpdate).toHaveBeenCalledTimes(1);
    expect(h.stripeUpdate).toHaveBeenCalledWith(
      "sub_dummy",
      { cancel_at_period_end: true },
      { timeout: 5_000, maxNetworkRetries: 2 },
    );
    expect(h.deletes.map((d) => d.table)).toEqual([
      "show_reminders",
      "idea_submissions",
      "job_applications",
      "users",
    ]);

    // Nothing left for a human to do at Stripe → no error-level noise, but
    // the ids are on record (info + a Sentry audit line).
    expect(error).not.toHaveBeenCalled();
    expect(info.mock.calls[0][0]).toContain("cancel at period end");
    expect(info.mock.calls[0][1]).toEqual({
      userId: USER_ID,
      stripeCustomerId: "cus_dummy",
      stripeSubscriptionId: "sub_dummy",
    });
    expect(h.sentryMessage).toHaveBeenCalledTimes(1);
    expect(h.sentryMessage.mock.calls[0][1]).toMatchObject({
      level: "info",
      tags: { userId: USER_ID, stripeSubscriptionId: "sub_dummy" },
    });
    expect(info.mock.calls.at(-1)?.[1]).toMatchObject({ cancelRequested: true });
  });

  it("still erases when Stripe refuses, and says so by id — never throws", async () => {
    const stripeError = Object.assign(new Error("No such subscription"), {
      name: "StripeInvalidRequestError",
      code: "resource_missing",
      statusCode: 404,
    });
    h.stripeUpdate.mockRejectedValue(stripeError);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await POST(signed(userDeleted(USER_ID)));

    expect(res.status).toBe(200);
    expect(h.deletes.map((d) => d.table)).toEqual([
      "show_reminders",
      "idea_submissions",
      "job_applications",
      "users",
    ]);
    expect(error).toHaveBeenCalledTimes(1);
    const [message, details] = error.mock.calls[0];
    expect(message).toContain("cancel it at Stripe by hand");
    expect(details).toEqual({
      userId: USER_ID,
      stripeCustomerId: "cus_dummy",
      stripeSubscriptionId: "sub_dummy",
      error: {
        name: "StripeInvalidRequestError",
        code: "resource_missing",
        statusCode: 404,
      },
    });
    expect(h.sentryMessage.mock.calls[0][0]).toContain("NOT cancelled");
    expect(h.sentryMessage.mock.calls[0][1]).toMatchObject({
      level: "error",
      tags: { cancelRequested: "false" },
    });
  });

  it("survives a Stripe failure that is not an Error at all", async () => {
    h.stripeUpdate.mockRejectedValue("socket hang up");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await POST(signed(userDeleted(USER_ID)));

    expect(res.status).toBe(200);
    expect(error.mock.calls[0][1]).toMatchObject({
      error: { name: "unknown", code: undefined, statusCode: undefined },
    });
    expect(h.deletes.map((d) => d.table)).toEqual([
      "show_reminders",
      "idea_submissions",
      "job_applications",
      "users",
    ]);
  });

  it("a retry that finds the row still there repeats the same harmless request", async () => {
    // A crash after the Stripe call but before the DELETEs (the 500 makes
    // Clerk redeliver) — the second run sets the same flag again; Stripe
    // treats cancel_at_period_end: true as idempotent.
    await POST(signed(userDeleted(USER_ID)));
    await POST(signed(userDeleted(USER_ID)));

    expect(h.stripeUpdate).toHaveBeenCalledTimes(2);
    expect(h.stripeUpdate.mock.calls[0]).toEqual(h.stripeUpdate.mock.calls[1]);
  });
});

describe("Clerk webhook · user.deleted × the erased-customer tombstone (#164)", () => {
  it("tombstones the Stripe customer BEFORE the users row goes", async () => {
    h.userRow = { email: EMAIL, stripeCustomerId: "cus_dummy" };

    const res = await POST(signed(userDeleted(USER_ID)));

    expect(res.status).toBe(200);
    expect(h.writes).toEqual([
      "insert erased_customers",
      "delete show_reminders",
      "delete idea_submissions",
      "delete job_applications",
      "delete users",
    ]);
    expect(h.inserts).toEqual([
      { table: "erased_customers", values: [{ stripeCustomerId: "cus_dummy" }] },
    ]);
  });

  it("tombstones the second customer Stripe finds for the address too (#223) — both ids, one insert, before the users row goes", async () => {
    // A guest checkout minted cus_older from the address typed on the form;
    // the later signed-in purchase overwrote users.stripe_customer_id with
    // cus_dummy. Only Stripe still knows cus_older — asked by the address
    // while the row still has one.
    h.userRow = { email: EMAIL, stripeCustomerId: "cus_dummy" };
    h.stripeSearch.mockResolvedValue({
      data: [
        { id: "cus_older", email: EMAIL },
        { id: "cus_dummy", email: EMAIL },
        // `:` on a string field also matches a superstring — not ours.
        { id: "cus_stranger", email: `${EMAIL}.mx` },
      ],
      has_more: false,
    });
    const info = vi.spyOn(console, "info").mockImplementation(() => {});

    const res = await POST(signed(userDeleted(USER_ID)));

    expect(res.status).toBe(200);
    expect(h.stripeSearch).toHaveBeenCalledTimes(1);
    expect(h.stripeSearch).toHaveBeenCalledWith(
      { query: `email:'${EMAIL}'`, limit: 100 },
      { timeout: 5_000, maxNetworkRetries: 0 },
    );
    expect(h.writes).toEqual([
      "insert erased_customers",
      "delete show_reminders",
      "delete idea_submissions",
      "delete job_applications",
      "delete users",
    ]);
    expect(h.inserts).toEqual([
      {
        table: "erased_customers",
        values: [{ stripeCustomerId: "cus_dummy" }, { stripeCustomerId: "cus_older" }],
      },
    ]);
    expect(info.mock.calls.at(-1)?.[1]).toMatchObject({
      stripeSearch: "ok",
      stripeCustomersTombstoned: ["cus_dummy", "cus_older"],
      stripeCustomersSkipped: 1,
    });
    expect(h.sentryMessage).not.toHaveBeenCalled();
  });

  it("does not ask Stripe about an account that never had a Stripe footprint — no customer id, no subscriptions row (#223)", async () => {
    h.userRow = { email: EMAIL, stripeCustomerId: null };
    h.liveSub = undefined;

    const res = await POST(signed(userDeleted(USER_ID)));

    expect(res.status).toBe(200);
    expect(h.stripeSearch).not.toHaveBeenCalled();
    expect(h.inserts).toEqual([]);
    expect(h.writes).toEqual([
      "delete show_reminders",
      "delete idea_submissions",
      "delete job_applications",
      "delete users",
    ]);
    // The footprint probe: any subscriptions row by user_id, after the
    // live-subscription probe and the stored-as-canceled probe.
    const probes = h.selects
      .filter((s) => s.table === "subscriptions")
      .map((s) => render(s.where).sql);
    expect(probes).toEqual([
      '("subscriptions"."user_id" = $1 and "subscriptions"."status" in ($2, $3, $4) and "subscriptions"."current_period_end" > $5)',
      '("subscriptions"."user_id" = $1 and "subscriptions"."status" = $2 and "subscriptions"."current_period_end" > $3)',
      '"subscriptions"."user_id" = $1',
    ]);
  });

  it("writes the tombstone with or without a live subscription", async () => {
    h.userRow = { email: EMAIL, stripeCustomerId: "cus_dummy" };
    h.liveSub = { stripeSubscriptionId: "sub_dummy" };

    await POST(signed(userDeleted(USER_ID)));

    expect(h.inserts.map((i) => i.table)).toEqual(["erased_customers"]);
  });

  it("writes no tombstone for an account that never had a Stripe customer", async () => {
    h.userRow = { email: EMAIL, stripeCustomerId: null };

    await POST(signed(userDeleted(USER_ID)));

    expect(h.inserts).toEqual([]);
    expect(h.writes).toEqual([
      "delete show_reminders",
      "delete idea_submissions",
      "delete job_applications",
      "delete users",
    ]);
  });

  it("holds the erasure back (500 → Clerk retries) when the tombstone cannot be written", async () => {
    // The Stripe call is best-effort; the tombstone is not — without it the
    // customer's next webhook resurrects the account. Nothing may be deleted
    // before it is on disk.
    h.userRow = { email: EMAIL, stripeCustomerId: "cus_dummy" };
    h.insertFails = Object.assign(new Error("connection reset"), {
      name: "PostgresError",
      code: "08006",
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await POST(signed(userDeleted(USER_ID)));

    // Answered, not thrown (#350): the 500 is what makes Svix redeliver, and
    // the log names the failure by id, class and SQLSTATE — never by its
    // text. Sentry gets the error itself (its stack), tagged the same way.
    expect(res.status).toBe(500);
    expect(h.deletes).toEqual([]);
    expect(error).toHaveBeenCalledWith(
      "user.deleted: erasure failed — 500, Clerk retries",
      { userId: USER_ID, name: "PostgresError", code: "08006" },
    );
    expect(h.sentryException).toHaveBeenCalledTimes(1);
    expect(h.sentryException).toHaveBeenCalledWith(h.insertFails, {
      level: "error",
      tags: { userId: USER_ID, code: "08006", name: "PostgresError" },
    });
    expect(h.sentryMessage).not.toHaveBeenCalled();
  });

  it("looks for a live subscription with the access-granting predicate", async () => {
    await POST(signed(userDeleted(USER_ID)));

    const sub = h.selects.find((s) => s.table === "subscriptions");
    const q = render(sub?.where);
    expect(q.sql).toBe(
      '("subscriptions"."user_id" = $1 and "subscriptions"."status" in ($2, $3, $4) and "subscriptions"."current_period_end" > $5)',
    );
    expect(q.params.slice(0, 4)).toEqual([
      USER_ID,
      "active",
      "trialing",
      "past_due",
    ]);
  });

});

describe("Clerk webhook · user.deleted × PostHog (#180)", () => {
  // The processor step is best-effort like the Stripe cancellation: what
  // PostHog answers never changes the 200, the local DELETEs or the order
  // they run in — it changes what is said, by id, for the hand path.
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    vi.stubEnv("POSTHOG_PERSONAL_API_KEY", "phx_dummy");
    vi.stubEnv("POSTHOG_PROJECT_ID", "190233");
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  it("a PostHog failure changes nothing about the 200 or the erasure — it is reported by id", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await POST(signed(userDeleted(USER_ID)));

    expect(res.status).toBe(200);
    expect(h.deletes.map((d) => d.table)).toEqual([
      "show_reminders",
      "idea_submissions",
      "job_applications",
      "users",
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain(
      `/api/projects/190233/persons/?distinct_id=${USER_ID}`,
    );
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0][0]).toContain("PostHog person NOT erased");
    expect(error.mock.calls[0][1]).toMatchObject({
      userId: USER_ID,
      posthog: "failed",
      error: { name: "TypeError" },
    });
    expect(h.sentryMessage).toHaveBeenCalledTimes(1);
    expect(h.sentryMessage.mock.calls[0][1]).toMatchObject({
      level: "error",
      tags: { userId: USER_ID, posthogStatus: "failed" },
    });
  });

  it("a person found is deleted with its events, AFTER the local rows are gone", async () => {
    const order: string[] = [];
    fetchMock.mockImplementation(async (_url, init) => {
      order.push(`posthog ${init?.method ?? "GET"}`);
      return init?.method === "DELETE"
        ? new Response(null, { status: 204 })
        : new Response(JSON.stringify({ results: [{ id: 42 }] }), { status: 200 });
    });
    const info = vi.spyOn(console, "info").mockImplementation(() => {});

    const res = await POST(signed(userDeleted(USER_ID)));

    expect(res.status).toBe(200);
    expect(order).toEqual(["posthog GET", "posthog DELETE"]);
    expect(String(fetchMock.mock.calls[1][0])).toContain(
      "/persons/42/?delete_events=true&delete_recordings=true",
    );
    expect(h.writes).toEqual([
      "delete show_reminders",
      "delete idea_submissions",
      "delete job_applications",
      "delete users",
    ]);
    expect(info.mock.calls.at(-1)?.[1]).toMatchObject({
      posthog: "deleted",
      posthogPersons: 1,
    });
    expect(h.sentryMessage).not.toHaveBeenCalled();
  });

  it("without credentials no request leaves the process", async () => {
    vi.stubEnv("POSTHOG_PERSONAL_API_KEY", "");

    const res = await POST(signed(userDeleted(USER_ID)));

    expect(res.status).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.deletes.map((d) => d.table)).toEqual([
      "show_reminders",
      "idea_submissions",
      "job_applications",
      "users",
    ]);
  });
});

describe("Clerk webhook · user.created × the address held by another row (#380)", () => {
  // A row under ANOTHER Clerk id already holds the new account's address —
  // an account deleted at Clerk without our erasure (#172), or an address
  // changed at Clerk that the mirror never heard of. Clerk decides which.
  const STALE_ID = "user_stale";
  const emailTaken = () =>
    Object.assign(new Error('Failed query: insert into "users" …'), {
      cause: Object.assign(
        new Error('duplicate key value violates unique constraint "users_email_unique"'),
        { code: "23505", constraint_name: "users_email_unique" },
      ),
    });
  // When Clerk created the NEW account (user.created's created_at, ms).
  const CREATED_MS = Date.parse("2026-10-01T05:56:00Z");
  const created = () =>
    signed(userCreated([{ id: "idn_1", email_address: EMAIL }], { created_at: CREATED_MS }));

  beforeEach(() => {
    h.usersInsertResults.push(emailTaken());
    h.holderRow = { id: STALE_ID };
    // What eraseUser reads for the stale id: the row with the address.
    h.userRow = { email: EMAIL, stripeCustomerId: null };
  });

  // Clerk's answer about the HOLDER. The new account itself is alive: the
  // webhook asks about it first (#336), before the insert meets the address.
  function holderIs(answer: { rejects: unknown } | { resolves: unknown }) {
    h.clerkGetUser.mockImplementation(async (id: string) => {
      if (id !== STALE_ID) {
        return {
          primaryEmailAddress: { emailAddress: EMAIL },
          emailAddresses: [{ emailAddress: EMAIL }],
        };
      }
      if ("rejects" in answer) throw answer.rejects;
      return answer.resolves;
    });
  }
  const notFound = () =>
    Object.assign(new Error("Not Found"), { name: "ClerkAPIResponseError", status: 404 });

  it("Clerk 404 for the holder → its row is erased as a LATE erasure, then the new row is inserted", async () => {
    // The stale row had paid once — the very case where a Stripe search by
    // the address would run on user.deleted. The address belongs to the new
    // account now, so the late erasure must not search by it: the new
    // account's own guest-checkout customer would be tombstoned forever.
    h.userRow = { email: EMAIL, stripeCustomerId: "cus_old" };
    holderIs({ rejects: notFound() });

    const res = await POST(created());

    expect(res.status).toBe(200);
    // The new account first (#336), then the holder.
    expect(h.clerkGetUser.mock.calls).toEqual([[USER_ID], [STALE_ID]]);
    // No search by the address; the customer the OLD row names is still
    // tombstoned, before the deletes.
    expect(h.stripeSearch).not.toHaveBeenCalled();
    expect(h.writes).toEqual([
      "insert erased_customers",
      "delete show_reminders",
      "delete idea_submissions",
      "delete job_applications",
      "delete users",
      "insert users",
    ]);
    expect(h.inserts[0]).toEqual({
      table: "erased_customers",
      values: [{ stripeCustomerId: "cus_old" }],
    });
    // Address-matched rows only from before the new account existed; the
    // reminders linked to the old account by user_id regardless.
    const reminders = render(h.deletes[0].where);
    expect(reminders.sql).toBe(
      '(("show_reminders"."email" = $1 and "show_reminders"."created_at" < $2) or "show_reminders"."user_id" = $3)',
    );
    expect(reminders.params).toEqual([
      EMAIL,
      new Date(CREATED_MS).toISOString(),
      STALE_ID,
    ]);
    const ideas = render(h.deletes[1].where);
    expect(ideas.sql).toBe(
      '("idea_submissions"."email" = $1 and "idea_submissions"."created_at" < $2)',
    );
    const applications = render(h.deletes[2].where);
    expect(applications.sql).toBe(
      '("job_applications"."email" = $1 and "job_applications"."created_at" < $2)',
    );
    const erased = render(h.deletes[3].where);
    expect(erased.sql).toBe('"users"."id" = $1');
    expect(erased.params).toEqual([STALE_ID]);
    expect(h.inserts[1]).toEqual({
      table: "users",
      values: { id: USER_ID, email: EMAIL },
    });
  });

  it("alive with another address → the stale row gets that address, the new row is inserted, nothing is erased", async () => {
    holderIs({
      resolves: {
        primaryEmailAddress: { emailAddress: "moved@example.invalid" },
        emailAddresses: [{ emailAddress: "moved@example.invalid" }],
      },
    });

    const res = await POST(created());

    expect(res.status).toBe(200);
    expect(h.deletes).toEqual([]);
    expect(h.writes).toEqual(["update users", "insert users"]);
    expect(h.updates[0].set).toEqual({ email: "moved@example.invalid" });
    expect(render(h.updates[0].where).params).toEqual([STALE_ID, EMAIL]);
    expect(h.inserts).toEqual([
      { table: "users", values: { id: USER_ID, email: EMAIL } },
    ]);
  });

  it("alive and still holding the address → nothing erased or written, acknowledged with 200 (a retry would change nothing)", async () => {
    holderIs({
      resolves: {
        primaryEmailAddress: { emailAddress: EMAIL },
        emailAddresses: [{ emailAddress: EMAIL }],
      },
    });

    const res = await POST(created());

    expect(res.status).toBe(200);
    expect(await res.text()).toBe("OK (address conflict unresolved)");
    expect(h.writes).toEqual([]);
    expect(h.sentryMessage.mock.calls[0][1]).toMatchObject({
      level: "error",
      tags: { userId: USER_ID, holderId: STALE_ID, outcome: "address_still_owned" },
    });
  });

  it("Clerk failing with anything but 404 → nothing erased or written, 500 so Svix redelivers", async () => {
    holderIs({
      rejects: Object.assign(new Error("Service Unavailable"), {
        name: "ClerkAPIResponseError",
        status: 503,
      }),
    });

    const res = await POST(created());

    expect(res.status).toBe(500);
    expect(h.writes).toEqual([]);
    expect(h.deletes).toEqual([]);
  });

  it("the redelivery after a successful run is a plain ON CONFLICT (id) DO NOTHING — Clerk is not asked about the holder again", async () => {
    holderIs({ rejects: notFound() });
    await POST(created());
    h.clerkGetUser.mockClear();

    const res = await POST(created());

    expect(res.status).toBe(200);
    // Only the new account's own existence check (#336).
    expect(h.clerkGetUser.mock.calls).toEqual([[USER_ID]]);
    expect(h.writes.slice(5)).toEqual(["insert users"]);
  });
});

describe("Clerk webhook · user.created", () => {
  it("mirrors the primary email into users", async () => {
    const res = await POST(
      signed(
        userCreated([
          { id: "idn_1", email_address: EMAIL },
          { id: "idn_2", email_address: "second@example.invalid" },
        ]),
      ),
    );

    expect(res.status).toBe(200);
    expect(h.inserts).toEqual([
      { table: "users", values: { id: USER_ID, email: EMAIL } },
    ]);
  });

  it("acknowledges an emailless user (Clerk's Send Example) without inserting — and without asking Clerk", async () => {
    const res = await POST(signed(userCreated([])));

    expect(res.status).toBe(200);
    expect(h.inserts).toEqual([]);
    expect(h.clerkGetUser).not.toHaveBeenCalled();
  });
});

describe("Clerk webhook · user.created delivered after the account was deleted (#336 (b))", () => {
  // Svix redelivers a failed user.created for hours or days. By then the
  // account may have had its row healed in and been deleted — the row erased
  // with it. Clerk, asked before the insert, decides whether it still exists.
  const created = () => signed(userCreated([{ id: "idn_1", email_address: EMAIL }]));

  it("Clerk 404 for the account → nothing is written, 200, logged by id", async () => {
    h.clerkGetUser.mockRejectedValue(
      Object.assign(new Error("Not Found"), { name: "ClerkAPIResponseError", status: 404 }),
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const res = await POST(created());

    expect(res.status).toBe(200);
    expect(await res.text()).toBe("OK (account deleted, skipped)");
    expect(h.clerkGetUser.mock.calls).toEqual([[USER_ID]]);
    expect(h.inserts).toEqual([]);
    expect(h.writes).toEqual([]);
    expect(h.selects).toEqual([]);
    expect(warn).toHaveBeenCalledWith("user.created for a deleted account — skipped", {
      id: USER_ID,
    });
  });

  it("the account alive at Clerk → the row is inserted as usual", async () => {
    h.clerkGetUser.mockResolvedValue({
      primaryEmailAddress: { emailAddress: EMAIL },
      emailAddresses: [{ emailAddress: EMAIL }],
    });

    const res = await POST(created());

    expect(res.status).toBe(200);
    expect(h.clerkGetUser.mock.calls).toEqual([[USER_ID]]);
    expect(h.inserts).toEqual([
      { table: "users", values: { id: USER_ID, email: EMAIL } },
    ]);
  });

  it("Clerk failing with anything but 404 → nothing is written, 500 so Svix redelivers", async () => {
    h.clerkGetUser.mockRejectedValue(
      Object.assign(new Error("Service Unavailable"), {
        name: "ClerkAPIResponseError",
        status: 503,
      }),
    );
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await POST(created());

    expect(res.status).toBe(500);
    expect(h.inserts).toEqual([]);
    expect(h.writes).toEqual([]);
    expect(error.mock.calls[0][1]).toEqual({
      id: USER_ID,
      httpStatus: 503,
      error: { name: "ClerkAPIResponseError", code: undefined, statusCode: undefined },
    });
  });

  it("a Clerk call that fails with no HTTP status (the network) is not read as «deleted» → 500, nothing written", async () => {
    h.clerkGetUser.mockRejectedValue(new TypeError("fetch failed"));

    const res = await POST(created());

    expect(res.status).toBe(500);
    expect(h.inserts).toEqual([]);
    expect(h.writes).toEqual([]);
  });
});

describe("Clerk webhook · what DELETE FROM users takes with it", () => {
  // The handler issues one DELETE and relies on the FK actions in db/schema/*
  // for everything else. This pins the whole map: a new table referencing
  // users without an ON DELETE action would make that DELETE fail with an FK
  // violation, the webhook 500, Clerk retry until it gives up — and erasure
  // would silently stop happening. Adding a table here means having decided
  // what account deletion does to it (and saying so in the /gdpr data map).
  it("every FK to users declares cascade or set null, and the map is exactly this", () => {
    const actual: Record<string, string | undefined> = {};
    for (const value of Object.values(schema)) {
      if (!is(value, PgTable)) continue;
      const { name, foreignKeys } = getTableConfig(value);
      for (const fk of foreignKeys) {
        const ref = fk.reference();
        if (getTableConfig(ref.foreignTable).name !== "users") continue;
        actual[`${name}.${ref.columns.map((c) => c.name).join(",")}`] =
          fk.onDelete;
      }
    }

    expect(actual).toEqual({
      "subscriptions.user_id": "cascade",
      "watch_progress.user_id": "cascade",
      "watch_days.user_id": "cascade",
      "trial_sessions.user_id": "set null",
      "visitors.user_id": "set null",
      "show_reminders.user_id": "set null",
      "marketing_links.created_by": "set null",
    });
  });

  it("visitor_days follows visitors, which survives de-identified", () => {
    const [fk] = getTableConfig(schema.visitorDays).foreignKeys;
    expect(getTableConfig(fk.reference().foreignTable).name).toBe("visitors");
    expect(fk.onDelete).toBe("cascade");
  });

  it("idea_submissions has no foreign key to users — nothing above takes it, only the explicit step does (#297)", () => {
    // Anonymous by design (an idea needs no account): no user_id column and
    // no FK on users, so the map above stays as it is and cannot notice a
    // missed erasure step. The explicit by-address DELETE pinned in the
    // user.deleted suite is the whole mechanism.
    const { foreignKeys, columns } = getTableConfig(schema.ideaSubmissions);
    expect(
      foreignKeys.map((fk) => getTableConfig(fk.reference().foreignTable).name),
    ).toEqual(["shows"]);
    expect(columns.map((c) => c.name)).not.toContain("user_id");
  });

  it("job_applications has no foreign key at all — only the explicit by-address step takes it (#376)", () => {
    // Anonymous like the ideas: no user_id, no FK on users (nor on anything
    // else), so the map above cannot notice a missed erasure step — the
    // user.deleted suite pins the DELETE itself.
    const { foreignKeys, columns } = getTableConfig(schema.jobApplications);
    expect(foreignKeys).toEqual([]);
    expect(columns.map((c) => c.name)).not.toContain("user_id");
  });

  it("erased_customers has no foreign key at all — the tombstone must outlive the users row", () => {
    // Keyed on the Stripe customer id, not the user: a FK to users would be
    // cascaded away by the very DELETE the tombstone exists to survive.
    const { foreignKeys, columns } = getTableConfig(schema.erasedCustomers);
    expect(foreignKeys).toEqual([]);
    expect(columns.map((c) => c.name)).toEqual(["stripe_customer_id", "erased_at"]);
  });
});
