/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Subscription } from "@/db/schema";
import { en } from "@/lib/i18n/dictionaries";
import { isNextLink, prefetchOf } from "@/tools/test/next-link-probe";

// The REAL page, rendered for an existing subscriber — the only branch that
// shows "Manage subscription". Everything it awaits before the JSX (user
// sync, trial linking, attribution, the subscriptions read) is stubbed at the
// module boundary; the markup under test is the page's own.
vi.mock("next/link", async () => await import("@/tools/test/next-link-probe"));

// `rows` may be a function of the WHERE the page built (#515 №108 below).
const h = vi.hoisted(() => ({
  rows: [] as unknown[] | ((where: unknown) => unknown[]),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  },
}));
vi.mock("@/db", () => ({
  db: {
    select: () => ({
      from: () => ({
        where: (where: unknown) => ({
          orderBy: () => ({
            limit: async () =>
              typeof h.rows === "function" ? h.rows(where) : h.rows,
          }),
        }),
      }),
    }),
  },
}));
vi.mock("@/lib/admin", () => ({
  getOrSyncCurrentUser: async () => ({ id: "user_test" }),
}));
vi.mock("@/lib/trial", () => ({
  linkTrialSessionsToCurrentUser: async () => undefined,
}));
vi.mock("@/lib/attribution", () => ({
  applyUserAttribution: async () => undefined,
  readAttributionCookies: async () => ({ first: {}, last: {} }),
}));
vi.mock("@/lib/free-mode", () => ({ paymentsEnabled: () => true }));
vi.mock("@/lib/i18n/server", () => ({
  getDict: async () => ({ locale: "en", t: en }),
}));

import SubscribePage from "./page";

afterEach(cleanup);

const activeSub = { plan: "monthly", status: "active" } as Subscription;

describe("/subscribe for an existing subscriber — the portal button (#259)", () => {
  it("links to the billing portal with a plain <a>, never next/link", async () => {
    // /api/billing-portal is a route handler: every GET creates a Stripe
    // portal session and answers 302. next/link would prefetch it as soon as
    // the button is on screen — i.e. on every visit to this page.
    h.rows = [activeSub];
    render(await SubscribePage({ searchParams: Promise.resolve({}) }));

    const manage = screen.getByRole("link", {
      name: en.subscribe.manageSubscription,
    });
    expect(manage.tagName).toBe("A");
    expect(manage.getAttribute("href")).toBe("/api/billing-portal");
    expect(isNextLink(manage)).toBe(false);
  });

  it("keeps the neighbouring page link on next/link's default prefetch", async () => {
    // The control: the rule is about the route handler, not about this page.
    h.rows = [activeSub];
    render(await SubscribePage({ searchParams: Promise.resolve({}) }));

    const back = screen.getByRole("link", { name: en.subscribe.backToBrowse });
    expect(back.getAttribute("href")).toBe("/");
    expect(isNextLink(back)).toBe(true);
    expect(prefetchOf(back)).toBe("default");
  });
});

describe("/subscribe for the owner of a STALE row (#515 №108)", () => {
  it("shows the membership card, not «You're subscribed», when the row's period is over", async () => {
    // The played database returns the row only to a query that does not ask
    // for a running period — an "active" row whose term has ended.
    h.rows = (where) =>
      /"current_period_end" > \$\d+/.test(
        new PgDialect().sqlToQuery(where as SQL).sql,
      )
        ? []
        : [activeSub];
    render(await SubscribePage({ searchParams: Promise.resolve({}) }));

    expect(
      screen.queryByRole("link", { name: en.subscribe.manageSubscription }),
    ).toBeNull();
    expect(
      screen
        .getAllByRole("link")
        .some((a) => a.getAttribute("href")?.startsWith("/checkout")),
    ).toBe(true);
  });
});

// #537: a tier chosen elsewhere rides on to /checkout — only an OFFERED tier
// other than the default, so with only the Premium price configured (today)
// the link is byte-identical to the tier-less one.
describe("/subscribe — the tier on the way to /checkout (#537)", () => {
  const checkoutHref = () =>
    screen
      .getAllByRole("link")
      .map((a) => a.getAttribute("href"))
      .find((href) => href?.startsWith("/checkout"));

  async function renderWith(tier: string) {
    h.rows = [];
    render(
      await SubscribePage({
        searchParams: Promise.resolve({ show: "the-scarlet-oath", tier }),
      }),
    );
  }

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("forwards an offered tier", async () => {
    vi.stubEnv("STRIPE_PRICE_MONTHLY", "price_monthly");
    vi.stubEnv("STRIPE_PRICE_SUPERFAN", "price_dummy_superfan");
    await renderWith("superfan");

    expect(checkoutHref()).toBe("/checkout?show=the-scarlet-oath&tier=superfan");
  });

  it.each([["premium"], ["superfan"], ["Superfan"], ["gold"]])(
    "drops %s when it is the default or not offered",
    async (tier) => {
      vi.stubEnv("STRIPE_PRICE_MONTHLY", "price_monthly");
      vi.stubEnv("STRIPE_PRICE_SUPERFAN", "");
      await renderWith(tier);

      expect(checkoutHref()).toBe("/checkout?show=the-scarlet-oath");
    },
  );
});
