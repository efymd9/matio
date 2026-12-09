/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { tiersEn } from "@/lib/i18n/tiers-dictionaries";
import { isNextLink } from "@/tools/test/next-link-probe";

vi.mock("next/link", async () => await import("@/tools/test/next-link-probe"));

import {
  formatBillingDate,
  SubscriptionStatusCard,
  subscriptionStatusLine,
} from "./subscription-status-card";

afterEach(cleanup);

const END = new Date("2027-01-09T23:30:00Z");
const base = { status: "active", cancelAtPeriodEnd: false, currentPeriodEnd: END };

describe("formatBillingDate", () => {
  it("prints the UTC calendar date in English", () => {
    // 23:30 UTC on the 9th is already the 10th east of UTC — the line
    // prints the UTC date whatever the server's zone.
    expect(formatBillingDate(END)).toBe("January 9, 2027");
    expect(formatBillingDate(new Date("2026-12-31T23:59:59Z"))).toBe(
      "December 31, 2026",
    );
  });
});

describe("subscriptionStatusLine", () => {
  it("active / trialing → the next billing date", () => {
    expect(subscriptionStatusLine(base)).toBe(
      "Active · next billing date January 9, 2027",
    );
    expect(subscriptionStatusLine({ ...base, status: "trialing" })).toBe(
      "Active · next billing date January 9, 2027",
    );
  });

  it("a scheduled cancellation → the date access ends, whatever the status", () => {
    expect(subscriptionStatusLine({ ...base, cancelAtPeriodEnd: true })).toBe(
      "Cancellation scheduled · access until January 9, 2027",
    );
    expect(
      subscriptionStatusLine({
        ...base,
        status: "past_due",
        cancelAtPeriodEnd: true,
      }),
    ).toBe("Cancellation scheduled · access until January 9, 2027");
  });

  it("past due → the update-card sentence, no date", () => {
    expect(subscriptionStatusLine({ ...base, status: "past_due" })).toBe(
      tiersEn.status.pastDue,
    );
  });

  it("uses the formatter it is given", () => {
    expect(subscriptionStatusLine(base, () => "DATE")).toBe(
      "Active · next billing date DATE",
    );
  });
});

describe("SubscriptionStatusCard", () => {
  const labels = {
    kicker: "Already a member",
    title: "You're subscribed.",
    manage: "Manage subscription",
    changePlan: "Change plan",
    back: "Back to browse",
  };

  it("without a plan change: the status, Manage subscription as a plain <a>, no Change plan", () => {
    render(
      <SubscriptionStatusCard
        planName={null}
        statusLine="Active · next billing date January 9, 2027"
        changePlanHref={null}
        labels={labels}
      />,
    );

    expect(screen.getByText("Active · next billing date January 9, 2027")).toBeTruthy();
    expect(screen.queryByText(/Your plan/)).toBeNull();
    const manage = screen.getByRole("link", { name: "Manage subscription" });
    expect(manage.getAttribute("href")).toBe("/api/billing-portal");
    expect(isNextLink(manage)).toBe(false);
    expect(screen.queryByRole("link", { name: "Change plan" })).toBeNull();
    const back = screen.getByRole("link", { name: "Back to browse" });
    expect(back.getAttribute("href")).toBe("/");
  });

  it("with a plan change: names the plan and links Change plan as a plain <a>", () => {
    render(
      <SubscriptionStatusCard
        planName="Premium"
        statusLine="Active · next billing date January 9, 2027"
        changePlanHref="/api/billing-portal?flow=plan"
        labels={labels}
      />,
    );

    expect(screen.getByText("Your plan: Premium")).toBeTruthy();
    const change = screen.getByRole("link", { name: "Change plan" });
    expect(change.getAttribute("href")).toBe("/api/billing-portal?flow=plan");
    expect(isNextLink(change)).toBe(false);
  });

  it("shows no price", () => {
    const { container } = render(
      <SubscriptionStatusCard
        planName="Superfan"
        statusLine="Active · next billing date January 9, 2027"
        changePlanHref="/api/billing-portal?flow=plan"
        labels={labels}
      />,
    );
    expect(container.textContent).not.toMatch(/\$\d/);
  });
});
