/** @vitest-environment jsdom */
import { cleanup, render, screen, within } from "@testing-library/react";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Subscription } from "@/db/schema";
import { en } from "@/lib/i18n/dictionaries";
import { tiersEn } from "@/lib/i18n/tiers-dictionaries";
import { isNextLink, prefetchOf } from "@/tools/test/next-link-probe";

// The REAL page, rendered for an existing subscriber — the only branch that
// shows "Manage subscription". Everything it awaits before the JSX (user
// sync, trial linking, attribution, the subscriptions read) is stubbed at the
// module boundary; the markup under test is the page's own.
vi.mock("next/link", async () => await import("@/tools/test/next-link-probe"));

// `rows` may be a function of the WHERE the page built (#515 №108 below).
const h = vi.hoisted(() => ({
  rows: [] as unknown[] | ((where: unknown) => unknown[]),
  payments: true,
  dbCalls: 0,
}));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  },
}));
vi.mock("@/db", () => ({
  db: {
    select: () => {
      h.dbCalls++;
      return {
        from: () => ({
          where: (where: unknown) => ({
            orderBy: () => ({
              limit: async () =>
                typeof h.rows === "function" ? h.rows(where) : h.rows,
            }),
          }),
        }),
      };
    },
  },
}));
vi.mock("@/lib/admin", () => ({
  getOrSyncCurrentUser: async () => {
    h.dbCalls++;
    return { id: "user_test" };
  },
}));
vi.mock("@/lib/trial", () => ({
  linkTrialSessionsToCurrentUser: async () => undefined,
}));
vi.mock("@/lib/attribution", () => ({
  applyUserAttribution: async () => undefined,
  readAttributionCookies: async () => ({ first: {}, last: {} }),
}));
vi.mock("@/lib/free-mode", () => ({ paymentsEnabled: () => h.payments }));
vi.mock("@/lib/i18n/server", () => ({
  getDict: async () => ({ locale: "en", t: en }),
}));

import SubscribePage from "./page";

// One tier on sale unless a test says otherwise — what production runs
// until the tier launch (#537).
beforeEach(() => {
  h.payments = true;
  h.dbCalls = 0;
  vi.stubEnv("STRIPE_PRICE_MONTHLY", "price_dummy_monthly");
  vi.stubEnv("STRIPE_PRICE_STANDARD", "");
  vi.stubEnv("STRIPE_PRICE_SUPERFAN", "");
  vi.stubEnv("STRIPE_PORTAL_CONFIGURATION", "");
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

const activeSub = {
  plan: "monthly",
  tier: "premium",
  status: "active",
  cancelAtPeriodEnd: false,
  currentPeriodEnd: new Date("2027-01-09T12:00:00Z"),
} as Subscription;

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

const PLANS_ON_SALE = () => {
  vi.stubEnv("STRIPE_PRICE_STANDARD", "price_dummy_standard");
  vi.stubEnv("STRIPE_PRICE_SUPERFAN", "price_dummy_superfan");
};

describe("/subscribe with payments off", () => {
  it("redirects home before any read or write", async () => {
    h.payments = false;
    await expect(
      SubscribePage({ searchParams: Promise.resolve({}) }),
    ).rejects.toThrow("NEXT_REDIRECT /");
    expect(h.dbCalls).toBe(0);
  });
});

describe("/subscribe for a buyer — one plan on sale (production today)", () => {
  it("shows the price from the tier table and today's single CTA", async () => {
    h.rows = [];
    render(
      await SubscribePage({
        searchParams: Promise.resolve({
          show: "the-scarlet-oath",
          ep: "ep-3",
          resume: "128",
        }),
      }),
    );

    expect(screen.getByText("$25")).toBeTruthy();
    expect(screen.getByText(/\/ month/)).toBeTruthy();
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.queryByText(/Standard/)).toBeNull();
    expect(screen.queryByText(/Superfan/)).toBeNull();
    expect(screen.getByText(en.subscribe.fourKWhenAvailable)).toBeTruthy();
    const cta = screen.getByRole("link", {
      name: en.subscribe.continueSubscribe,
    });
    expect(cta.getAttribute("href")).toBe(
      "/checkout?show=the-scarlet-oath&ep=ep-3&resume=128",
    );
    expect(prefetchOf(cta)).toBe("false");
  });
});

describe("/subscribe for a buyer — plans on sale (#537)", () => {
  it("shows the plan chooser with the default plan selected", async () => {
    PLANS_ON_SALE();
    h.rows = [];
    render(await SubscribePage({ searchParams: Promise.resolve({}) }));

    const groups = screen.getAllByRole("radiogroup");
    expect(groups).toHaveLength(1);
    const radios = within(groups[0]).getAllByRole("radio") as HTMLInputElement[];
    expect(radios.map((r) => r.value)).toEqual([
      "standard",
      "premium",
      "superfan",
    ]);
    expect(radios.find((r) => r.checked)?.value).toBe("premium");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain(
      "Choose your plan.",
    );
    expect(screen.queryByText(en.subscribe.fourKWhenAvailable)).toBeNull();
    expect(
      screen.queryByRole("link", { name: en.subscribe.continueSubscribe }),
    ).toBeNull();
  });

  it("greeting perks off while TIER_GREETINGS_ENABLED is unset: no greeting anywhere", async () => {
    PLANS_ON_SALE();
    vi.stubEnv("TIER_GREETINGS_ENABLED", undefined);
    h.rows = [];
    const { container } = render(
      await SubscribePage({ searchParams: Promise.resolve({}) }),
    );

    expect(screen.getAllByRole("radio")).toHaveLength(3);
    expect(container.textContent).not.toMatch(/greeting/i);
  });

  it('greeting perks on with TIER_GREETINGS_ENABLED="1": Premium promises the monthly greeting', async () => {
    PLANS_ON_SALE();
    vi.stubEnv("TIER_GREETINGS_ENABLED", "1");
    h.rows = [];
    render(await SubscribePage({ searchParams: Promise.resolve({}) }));

    const premiumCard = within(
      screen.getByTestId("tier-cards"),
    ).getByRole("region", { name: "Premium" });
    expect(
      within(premiumCard).getByText(tiersEn.perk.monthlyGreeting),
    ).toBeTruthy();
  });

  it("preselects the plan named in ?tier", async () => {
    PLANS_ON_SALE();
    h.rows = [];
    render(
      await SubscribePage({ searchParams: Promise.resolve({ tier: "superfan" }) }),
    );

    const checked = (
      screen.getAllByRole("radio") as HTMLInputElement[]
    ).find((r) => r.checked);
    expect(checked?.value).toBe("superfan");
  });
});

describe("/subscribe for a member — the status card (#537)", () => {
  const changePlan = () =>
    screen.queryByRole("link", { name: tiersEn.status.changePlan });

  it("one plan on sale: a status line, no plan name, no Change plan — even with the portal configuration set", async () => {
    vi.stubEnv("STRIPE_PORTAL_CONFIGURATION", "bpc_dummy");
    h.rows = [activeSub];
    render(await SubscribePage({ searchParams: Promise.resolve({}) }));

    expect(
      screen.getByText("Active · next billing date January 9, 2027"),
    ).toBeTruthy();
    expect(screen.queryByText(/Your plan/)).toBeNull();
    expect(changePlan()).toBeNull();
  });

  it.each([
    ["premium", "Your plan: Premium"],
    ["standard", "Your plan: Standard"],
  ])(
    "plans on sale + portal configuration: names the %s plan and offers Change plan",
    async (tier, line) => {
      PLANS_ON_SALE();
      vi.stubEnv("STRIPE_PORTAL_CONFIGURATION", "bpc_dummy");
      h.rows = [{ ...activeSub, tier }];
      render(await SubscribePage({ searchParams: Promise.resolve({}) }));

      expect(screen.getByText(line)).toBeTruthy();
      const link = changePlan();
      expect(link?.tagName).toBe("A");
      expect(link?.getAttribute("href")).toBe("/api/billing-portal?flow=plan");
      expect(link && isNextLink(link)).toBe(false);
    },
  );

  it("plans on sale but no portal configuration: no Change plan", async () => {
    PLANS_ON_SALE();
    h.rows = [activeSub];
    render(await SubscribePage({ searchParams: Promise.resolve({}) }));

    expect(screen.getByText("Your plan: Premium")).toBeTruthy();
    expect(changePlan()).toBeNull();
  });

  it("a cancellation already scheduled: the access date, no Change plan", async () => {
    PLANS_ON_SALE();
    vi.stubEnv("STRIPE_PORTAL_CONFIGURATION", "bpc_dummy");
    h.rows = [{ ...activeSub, cancelAtPeriodEnd: true }];
    render(await SubscribePage({ searchParams: Promise.resolve({}) }));

    expect(
      screen.getByText(tiersEn.status.cancellationScheduled("January 9, 2027")),
    ).toBeTruthy();
    expect(changePlan()).toBeNull();
  });

  it("past due: the update-card sentence, no Change plan", async () => {
    PLANS_ON_SALE();
    vi.stubEnv("STRIPE_PORTAL_CONFIGURATION", "bpc_dummy");
    h.rows = [{ ...activeSub, status: "past_due" }];
    render(await SubscribePage({ searchParams: Promise.resolve({}) }));

    expect(screen.getByText(tiersEn.status.pastDue)).toBeTruthy();
    expect(changePlan()).toBeNull();
  });
});
