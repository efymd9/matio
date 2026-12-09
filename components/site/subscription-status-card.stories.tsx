import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, within } from "storybook/test";

import { tiersEn } from "@/lib/i18n/tiers-dictionaries";

import { SubscriptionStatusCard } from "./subscription-status-card";

// What /subscribe shows a member (#537). The states the page can hand the
// card: one plan on sale (no plan name, no Change plan), plans on sale with
// plan switching, a scheduled cancellation and a failed payment. No golden():
// the plays assert which buttons exist and where they go — both portal
// buttons must be plain <a>s to the route handler, never next/link (#259).

const labels = {
  kicker: "Already a member",
  title: "You're subscribed.",
  manage: "Manage subscription",
  changePlan: tiersEn.status.changePlan,
  back: "Back to browse",
};

const meta = {
  title: "Site/Subscription status card",
  component: SubscriptionStatusCard,
  args: {
    planName: null,
    statusLine: tiersEn.status.activeNextBilling("January 9, 2027"),
    changePlanHref: null,
    labels,
  },
  decorators: [
    (Story) => (
      <div className="bg-background py-16">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof SubscriptionStatusCard>;

export default meta;
type Story = StoryObj<typeof meta>;

async function portalLinks(canvasElement: HTMLElement) {
  const canvas = within(canvasElement);
  const links = canvas.getAllByRole("link");
  return { canvas, links };
}

export const ActiveSingle: Story = {
  play: async ({ canvasElement }) => {
    const { canvas, links } = await portalLinks(canvasElement);
    expect(links.map((a) => a.textContent)).toEqual([
      labels.manage,
      labels.back,
    ]);
    expect(links[0].getAttribute("href")).toBe("/api/billing-portal");
    expect(canvas.queryByText(/Your plan/)).toBeNull();
  },
};

export const ActiveMultiWithChangePlan: Story = {
  args: {
    planName: "Premium",
    changePlanHref: "/api/billing-portal?flow=plan",
  },
  play: async ({ canvasElement }) => {
    const { canvas, links } = await portalLinks(canvasElement);
    expect(links.map((a) => a.textContent)).toEqual([
      labels.manage,
      labels.changePlan,
      labels.back,
    ]);
    expect(links[0].getAttribute("href")).toBe("/api/billing-portal");
    expect(links[1].getAttribute("href")).toBe("/api/billing-portal?flow=plan");
    expect(canvas.getByText("Your plan: Premium")).toBeTruthy();
  },
};

export const Cancelling: Story = {
  args: {
    planName: "Premium",
    statusLine: tiersEn.status.cancellationScheduled("January 9, 2027"),
  },
  play: async ({ canvasElement }) => {
    const { canvas, links } = await portalLinks(canvasElement);
    expect(links.map((a) => a.textContent)).toEqual([
      labels.manage,
      labels.back,
    ]);
    expect(
      canvas.getByText(tiersEn.status.cancellationScheduled("January 9, 2027")),
    ).toBeTruthy();
  },
};

export const PastDue: Story = {
  args: {
    planName: "Standard",
    statusLine: tiersEn.status.pastDue,
  },
  play: async ({ canvasElement }) => {
    const { canvas, links } = await portalLinks(canvasElement);
    expect(links.map((a) => a.textContent)).toEqual([
      labels.manage,
      labels.back,
    ]);
    expect(links[0].getAttribute("href")).toBe("/api/billing-portal");
    expect(canvas.getByText(tiersEn.status.pastDue)).toBeTruthy();
  },
};
