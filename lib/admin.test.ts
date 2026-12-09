import { inspect } from "node:util";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));

// getOrSyncCurrentUser through the real users-mirror write (lib/user-mirror.ts,
// #380): Clerk (the session, the signed-in user, the Backend API) and the
// database are faked at their boundaries; the erasure is a spy — its own steps
// are pinned by lib/erase-user.test.ts and the Clerk webhook's suite. What is
// under test is what the helper RETURNS for each answer, and that it never
// erases on a guess.
const h = vi.hoisted(() => ({
  sessionUserId: "user_new" as string | null,
  clerkUser: null as unknown,
  /** The caller's own row — appears once an insert of it goes through. */
  ownRow: undefined as Record<string, unknown> | undefined,
  holder: undefined as { id: string } | undefined,
  insertResults: [] as (Error | undefined)[],
  writes: [] as string[],
  getUser: vi.fn(),
  eraseUser: vi.fn(),
}));

vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({ userId: h.sessionUserId }),
  currentUser: async () => h.clerkUser,
  clerkClient: async () => ({ users: { getUser: h.getUser } }),
}));

vi.mock("@/db", () => {
  const byEmail = (where: unknown) =>
    new PgDialect().sqlToQuery(where as SQL).sql === '"users"."email" = $1';
  return {
    db: {
      select: () => ({
        from: () => ({
          where: (where: unknown) => ({
            limit: async () => {
              if (byEmail(where)) return h.holder ? [h.holder] : [];
              return h.ownRow ? [h.ownRow] : [];
            },
          }),
        }),
      }),
      insert: () => ({
        values: (values: Record<string, unknown>) => ({
          onConflictDoNothing: async () => {
            const fails = h.insertResults.shift();
            if (fails) throw fails;
            h.writes.push("insert users");
            h.ownRow = { ...values, role: "user", stripeCustomerId: null };
          },
        }),
      }),
      update: () => ({
        set: () => ({
          where: async () => {
            h.writes.push("update users");
          },
        }),
      }),
    },
  };
});

vi.mock("@/lib/erase-user", () => ({
  eraseUser: async (...args: unknown[]) => {
    h.writes.push(`erase ${String(args[0])}`);
    return h.eraseUser(...args);
  },
}));
vi.mock("@/lib/stripe", () => ({ getStripe: () => ({}) }));
vi.mock("@sentry/nextjs", () => ({ captureMessage: vi.fn() }));

import { redirect } from "next/navigation";
import { getCurrentAdmin, getOrSyncCurrentUser, requireAdmin } from "./admin";

const USER_ID = "user_new";
const STALE_ID = "user_stale";
const EMAIL = "someone@example.invalid";

const emailTaken = () =>
  Object.assign(new Error('Failed query: insert into "users" …'), {
    cause: Object.assign(
      new Error('duplicate key value violates unique constraint "users_email_unique"'),
      { code: "23505", constraint_name: "users_email_unique" },
    ),
  });

/** When Clerk created the signed-in (new) account, ms — Backend `User.createdAt`. */
const CREATED_MS = Date.parse("2026-10-01T05:56:00Z");

const signedIn = (email: string) => ({
  createdAt: CREATED_MS,
  primaryEmailAddress: { emailAddress: email },
  emailAddresses: [{ emailAddress: email }],
});

beforeEach(() => {
  h.sessionUserId = USER_ID;
  h.clerkUser = signedIn(EMAIL);
  h.ownRow = undefined;
  h.holder = undefined;
  h.insertResults.length = 0;
  h.writes.length = 0;
  h.getUser.mockReset();
  h.eraseUser.mockReset().mockResolvedValue({ status: "erased" });
  vi.stubEnv("POSTHOG_PERSONAL_API_KEY", "");
  vi.stubEnv("POSTHOG_PROJECT_ID", "");
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("getOrSyncCurrentUser", () => {
  it("returns null for a signed-out caller and touches nothing", async () => {
    h.sessionUserId = null;

    expect(await getOrSyncCurrentUser()).toBeNull();
    expect(h.writes).toEqual([]);
  });

  it("returns the existing row without writing or asking Clerk", async () => {
    h.ownRow = { id: USER_ID, email: EMAIL };

    expect(await getOrSyncCurrentUser()).toEqual({ id: USER_ID, email: EMAIL });
    expect(h.writes).toEqual([]);
    expect(h.getUser).not.toHaveBeenCalled();
  });

  it("mirrors a missing row from Clerk and returns it", async () => {
    const user = await getOrSyncCurrentUser();

    expect(user).toMatchObject({ id: USER_ID, email: EMAIL });
    expect(h.writes).toEqual(["insert users"]);
    expect(h.getUser).not.toHaveBeenCalled();
  });

  it("returns null when Clerk knows no address for the caller", async () => {
    h.clerkUser = { primaryEmailAddress: null, emailAddresses: [] };

    expect(await getOrSyncCurrentUser()).toBeNull();
    expect(h.writes).toEqual([]);
  });

  it("a failing mirror write still throws — the page's error page, the app's 503 — but carries no address (#425)", async () => {
    h.insertResults.push(
      Object.assign(
        new Error(`Failed query: insert into "users" ("id", "email") values ($1, $2)\nparams: ${USER_ID},${EMAIL}`),
        {
          name: "DrizzleQueryError",
          cause: Object.assign(new Error(`connection lost writing ${EMAIL}`), {
            code: "57P01",
            detail: `Key (email)=(${EMAIL})`,
          }),
        },
      ),
    );

    const error = await getOrSyncCurrentUser().then(
      () => null,
      (e: unknown) => e,
    );

    expect(error).toMatchObject({
      message: "users mirror: insert users row failed",
      name: "DrizzleQueryError",
      code: "57P01",
    });
    expect(inspect(error, { depth: 5 })).not.toContain(EMAIL);
    expect(h.writes).toEqual([]);
  });
});

describe("getOrSyncCurrentUser × the address held by another row (#380)", () => {
  beforeEach(() => {
    h.insertResults.push(emailTaken());
    h.holder = { id: STALE_ID };
  });

  it("Clerk 404 for the holder → eraseUser(holder) as a late erasure from this account's creation, then the row is inserted and returned", async () => {
    h.getUser.mockRejectedValue(
      Object.assign(new Error("Not Found"), { name: "ClerkAPIResponseError", status: 404 }),
    );

    const user = await getOrSyncCurrentUser();

    expect(user).toMatchObject({ id: USER_ID, email: EMAIL });
    expect(h.getUser).toHaveBeenCalledWith(STALE_ID);
    expect(h.writes).toEqual([`erase ${STALE_ID}`, "insert users"]);
    // The address is this account's since Clerk created it — the bound the
    // erasure applies to everything it matches by address.
    expect(h.eraseUser.mock.calls[0][2]).toEqual({
      addressReassignedAt: new Date(CREATED_MS),
    });
  });

  it("alive with another address → the stale row is corrected, then the row is inserted and returned", async () => {
    h.getUser.mockResolvedValue(signedIn("moved@example.invalid"));

    const user = await getOrSyncCurrentUser();

    expect(user).toMatchObject({ id: USER_ID, email: EMAIL });
    expect(h.writes).toEqual(["update users", "insert users"]);
    expect(h.eraseUser).not.toHaveBeenCalled();
  });

  it("alive and still holding the address → nothing erased or written, returns null", async () => {
    h.getUser.mockResolvedValue(signedIn(EMAIL));

    expect(await getOrSyncCurrentUser()).toBeNull();
    expect(h.writes).toEqual([]);
    expect(h.eraseUser).not.toHaveBeenCalled();
  });

  it("Clerk failing with anything but 404 → nothing erased or written, throws so the next request retries", async () => {
    h.getUser.mockRejectedValue(
      Object.assign(new Error("Service Unavailable"), {
        name: "ClerkAPIResponseError",
        status: 503,
      }),
    );

    await expect(getOrSyncCurrentUser()).rejects.toThrow("Clerk unavailable");
    expect(h.writes).toEqual([]);
    expect(h.eraseUser).not.toHaveBeenCalled();
  });
});

// The admin gate itself. getCurrentAdmin is the only guard of the artwork
// upload-token route (/api/admin/upload-image sits outside proxy.ts's
// /admin(.*) matcher) and requireAdmin the first statement of every admin
// server action: the role is read from OUR users row, never from Clerk, and
// anything short of `role = 'admin'` is refused.
describe("getCurrentAdmin", () => {
  it("is null for a signed-out caller", async () => {
    h.sessionUserId = null;
    h.ownRow = { id: USER_ID, role: "admin" };
    expect(await getCurrentAdmin()).toBeNull();
  });

  it("is null for a signed-in caller with no users row", async () => {
    expect(await getCurrentAdmin()).toBeNull();
  });

  it.each([["user"], [null], ["Admin"], ["admin "]])(
    "is null for a users row whose role is %j",
    async (role) => {
      h.ownRow = { id: USER_ID, role };
      expect(await getCurrentAdmin()).toBeNull();
    },
  );

  it("is the row for an admin", async () => {
    h.ownRow = { id: USER_ID, role: "admin" };
    expect(await getCurrentAdmin()).toEqual({ id: USER_ID, role: "admin" });
  });

  it("never creates or changes a row on the way", async () => {
    await getCurrentAdmin();
    expect(h.writes).toEqual([]);
  });
});

describe("requireAdmin", () => {
  beforeEach(() => {
    // The real redirect() throws NEXT_REDIRECT — nothing after it runs.
    vi.mocked(redirect).mockReset().mockImplementation((to: string) => {
      throw new Error(`NEXT_REDIRECT ${to}`);
    });
  });

  it.each([
    ["a signed-out caller", null, undefined],
    ["a caller with no users row", USER_ID, undefined],
    ["a plain account", USER_ID, { id: USER_ID, role: "user" }],
  ])("sends %s home", async (_label, sessionUserId, row) => {
    h.sessionUserId = sessionUserId;
    h.ownRow = row;
    await expect(requireAdmin()).rejects.toThrow("NEXT_REDIRECT /");
    expect(redirect).toHaveBeenCalledWith("/");
  });

  it("hands an admin their row and redirects nowhere", async () => {
    h.ownRow = { id: USER_ID, role: "admin" };
    await expect(requireAdmin()).resolves.toEqual({ id: USER_ID, role: "admin" });
    expect(redirect).not.toHaveBeenCalled();
  });
});
