import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  canChangePlan,
  planSwitchAvailable,
  portalConfiguration,
} from "./billing-portal-config";

const live = { status: "active", cancelAtPeriodEnd: false };

describe("billing portal configuration (#537)", () => {
  beforeEach(() => {
    vi.stubEnv("PAYMENTS_ENABLED", "1");
    vi.stubEnv("STRIPE_PORTAL_CONFIGURATION", "bpc_test_dummy");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("is the configured id while payments are on", () => {
    expect(portalConfiguration()).toBe("bpc_test_dummy");
  });

  it("returns the id trimmed", () => {
    vi.stubEnv("STRIPE_PORTAL_CONFIGURATION", "  bpc_test_dummy \n");
    expect(portalConfiguration()).toBe("bpc_test_dummy");
  });

  it("is undefined when blank, whitespace or unset", () => {
    vi.stubEnv("STRIPE_PORTAL_CONFIGURATION", "");
    expect(portalConfiguration()).toBeUndefined();
    vi.stubEnv("STRIPE_PORTAL_CONFIGURATION", "   ");
    expect(portalConfiguration()).toBeUndefined();
    vi.stubEnv("STRIPE_PORTAL_CONFIGURATION", undefined);
    expect(portalConfiguration()).toBeUndefined();
  });

  it("is undefined with payments off — no plan switch, no change plan", () => {
    vi.stubEnv("PAYMENTS_ENABLED", undefined);
    expect(portalConfiguration()).toBeUndefined();
    expect(planSwitchAvailable(3)).toBe(false);
    expect(canChangePlan(3, live)).toBe(false);
  });

  it("offers a switch only with more than one plan on sale", () => {
    expect(planSwitchAvailable(1)).toBe(false);
    expect(planSwitchAvailable(2)).toBe(true);
    vi.stubEnv("STRIPE_PORTAL_CONFIGURATION", "");
    expect(planSwitchAvailable(3)).toBe(false);
  });

  it("offers Change plan only on a subscription running normally", () => {
    expect(canChangePlan(3, live)).toBe(true);
    expect(canChangePlan(3, { status: "trialing", cancelAtPeriodEnd: false })).toBe(true);
    expect(canChangePlan(3, { status: "past_due", cancelAtPeriodEnd: false })).toBe(false);
    expect(canChangePlan(3, { status: "canceled", cancelAtPeriodEnd: false })).toBe(false);
    expect(canChangePlan(3, { status: "active", cancelAtPeriodEnd: true })).toBe(false);
    expect(canChangePlan(1, live)).toBe(false);
  });
});
