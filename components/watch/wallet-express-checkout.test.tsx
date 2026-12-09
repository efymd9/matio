/** @vitest-environment jsdom */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The Stripe checkout SDK, reduced to what this component actually uses. The
// element is a real <button> so a confirm can be driven from a click, and the
// event handlers are captured so the tests can fire Stripe's own callbacks
// (availability changes, load errors) without a browser.
const stripeMock = vi.hoisted(() => {
  const confirm = vi.fn(async () => ({ type: "success" as const }));
  return {
    confirm,
    handlers: {} as Record<string, (arg: unknown) => void>,
    checkoutState: { type: "success", checkout: { confirm } } as {
      type: string;
      checkout?: { confirm: typeof confirm };
    },
  };
});

vi.mock("@stripe/react-stripe-js/checkout", () => ({
  CheckoutElementsProvider: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="provider">{children}</div>
  ),
  useCheckoutElements: () => stripeMock.checkoutState,
  ExpressCheckoutElement: (props: Record<string, (arg: unknown) => void>) => {
    stripeMock.handlers = props;
    return (
      <button
        type="button"
        data-testid="ece"
        onClick={() => props.onConfirm({ expressPaymentType: "apple_pay" })}
      >
        Apple Pay
      </button>
    );
  },
}));

const actions = vi.hoisted(() => ({
  createWalletCheckoutSession: vi.fn(async () => ({
    kind: "wallet" as const,
    clientSecret: "cs_secret",
    sessionId: "cs_test_123",
    returnUrl: "https://matio.tv/watch/x?cs=cs_test_123",
    // Required on the real result (#537): the tier the server priced it at.
    tier: "premium" as const,
  })),
  reportWalletCheckoutStarted: vi.fn(async () => undefined),
}));
vi.mock("@/app/checkout/actions", () => ({
  createWalletCheckoutSession: actions.createWalletCheckoutSession,
}));
vi.mock("@/app/subscribe/actions", () => ({
  reportWalletCheckoutStarted: actions.reportWalletCheckoutStarted,
}));

const stripeBrowser = vi.hoisted(() => ({
  getStripeBrowser: vi.fn(async () => ({}) as unknown),
}));
vi.mock("@/lib/stripe-browser", () => stripeBrowser);

const nav = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => nav }));

vi.mock("@/lib/i18n/client", async () => {
  const { en } = await import("@/lib/i18n/dictionaries");
  return { useT: () => en };
});

const posthog = vi.hoisted(() => ({ capturePostHog: vi.fn() }));
vi.mock("@/lib/posthog-events", () => posthog);

import { WalletExpressCheckout } from "./wallet-express-checkout";

const PROPS = {
  showSlug: "the-scarlet-oath",
  episodeId: "ep-3",
  resumeSeconds: 128,
  publishableKey: "pk_test_x",
};

beforeEach(() => {
  vi.clearAllMocks();
  stripeMock.checkoutState = {
    type: "success",
    checkout: { confirm: stripeMock.confirm },
  };
  stripeMock.confirm.mockResolvedValue({ type: "success" });
  stripeBrowser.getStripeBrowser.mockResolvedValue({} as unknown);
  actions.createWalletCheckoutSession.mockResolvedValue({
    kind: "wallet",
    clientSecret: "cs_secret",
    sessionId: "cs_test_123",
    returnUrl: "https://matio.tv/watch/x?cs=cs_test_123",
    tier: "premium",
  });
});
afterEach(cleanup);

describe("WalletExpressCheckout — consent gate", () => {
  it("creates NO Stripe session until the buyer ticks the waiver", () => {
    render(<WalletExpressCheckout {...PROPS} />);

    // The wall is shown far more often than it converts; minting a Checkout
    // Session per impression would burn Stripe quota and turn checkout_started
    // into an impression counter.
    expect(actions.createWalletCheckoutSession).not.toHaveBeenCalled();
    expect(screen.queryByTestId("ece")).toBeNull();
  });

  it("renders the waiver unticked — a pre-ticked consent box is not consent", () => {
    render(<WalletExpressCheckout {...PROPS} />);

    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(
      false,
    );
  });

  it("creates the session once the waiver is ticked, and asserts acceptance to the server", async () => {
    render(<WalletExpressCheckout {...PROPS} />);
    fireEvent.click(screen.getByRole("checkbox"));

    await waitFor(() =>
      expect(actions.createWalletCheckoutSession).toHaveBeenCalledWith(
        { show: "the-scarlet-oath", ep: "ep-3", resume: "128" },
        true,
      ),
    );
  });

  it("does not mint a second session when the box is toggled again", async () => {
    render(<WalletExpressCheckout {...PROPS} />);
    const box = screen.getByRole("checkbox");
    fireEvent.click(box);
    await waitFor(() => expect(screen.getByTestId("ece")).toBeTruthy());
    fireEvent.click(box);
    fireEvent.click(box);

    // Stripe's hour-bucketed idempotency key is the backstop, but a changed
    // intent within the hour mints a NEW key — so re-creating here would be a
    // real second session, not a dedupe.
    expect(actions.createWalletCheckoutSession).toHaveBeenCalledTimes(1);
  });
});

describe("WalletExpressCheckout — when there is no wallet surface", () => {
  it("renders no button when the server declines (flag off, webview, anonymous)", async () => {
    actions.createWalletCheckoutSession.mockResolvedValue({
      kind: "unavailable",
    } as never);
    render(<WalletExpressCheckout {...PROPS} />);
    fireEvent.click(screen.getByRole("checkbox"));

    await waitFor(() =>
      expect(actions.createWalletCheckoutSession).toHaveBeenCalled(),
    );
    expect(screen.queryByTestId("ece")).toBeNull();
  });

  it("renders no button when Stripe.js resolves without a usable key", async () => {
    // The server decides embedded-vs-not from a runtime env read while the
    // client key is build-inlined; when they diverge the element would never
    // initialise and the buyer would stare at a dead slot.
    stripeBrowser.getStripeBrowser.mockResolvedValue(null as unknown);
    render(<WalletExpressCheckout {...PROPS} />);
    fireEvent.click(screen.getByRole("checkbox"));

    await waitFor(() =>
      expect(actions.createWalletCheckoutSession).toHaveBeenCalled(),
    );
    expect(screen.queryByTestId("ece")).toBeNull();
  });

  it("renders no button when the session action throws", async () => {
    actions.createWalletCheckoutSession.mockRejectedValue(new Error("boom"));
    render(<WalletExpressCheckout {...PROPS} />);
    fireEvent.click(screen.getByRole("checkbox"));

    await waitFor(() =>
      expect(actions.createWalletCheckoutSession).toHaveBeenCalled(),
    );
    expect(screen.queryByTestId("ece")).toBeNull();
  });

  it("hides itself when the device reports no available wallet", async () => {
    render(<WalletExpressCheckout {...PROPS} />);
    fireEvent.click(screen.getByRole("checkbox"));
    await waitFor(() => expect(screen.getByTestId("ece")).toBeTruthy());

    // `paymentMethods: undefined` is Stripe's signal for "no wallet at all" —
    // no card in Wallet, private browsing, unsupported browser.
    act(() => {
      stripeMock.handlers.onAvailablePaymentMethodsChange({
        paymentMethods: undefined,
      });
    });

    await waitFor(() => expect(screen.queryByTestId("ece")).toBeNull());
  });
});

describe("WalletExpressCheckout — confirming a payment", () => {
  async function arm() {
    render(<WalletExpressCheckout {...PROPS} />);
    fireEvent.click(screen.getByRole("checkbox"));
    await waitFor(() => expect(screen.getByTestId("ece")).toBeTruthy());
  }

  it("reports checkout intent at CONFIRM, keyed on the session id", async () => {
    await arm();
    fireEvent.click(screen.getByTestId("ece"));

    // Meta dedups InitiateCheckout on this id, and the saved PostHog funnel
    // keeps meaning "a buyer intended to pay" rather than "a wall was shown".
    await waitFor(() =>
      expect(actions.reportWalletCheckoutStarted).toHaveBeenCalledWith(
        "cs_test_123",
        "premium",
      ),
    );
    expect(posthog.capturePostHog).toHaveBeenCalledWith(
      "wallet_checkout_confirmed",
      { show_slug: "the-scarlet-oath" },
    );
  });

  it("navigates to the verified return URL on success — never paints access itself", async () => {
    await arm();
    fireEvent.click(screen.getByTestId("ece"));

    // The return leg re-reads the session at Stripe, binds it to this user's
    // customer and runs the idempotent mirror. Trusting the client's success
    // boolean instead would be client-asserted subscription status.
    await waitFor(() =>
      expect(nav.push).toHaveBeenCalledWith(
        "https://matio.tv/watch/x?cs=cs_test_123",
      ),
    );
  });

  it("passes the wallet's confirm event straight to Stripe", async () => {
    await arm();
    fireEvent.click(screen.getByTestId("ece"));

    await waitFor(() =>
      expect(stripeMock.confirm).toHaveBeenCalledWith({
        expressCheckoutConfirmEvent: { expressPaymentType: "apple_pay" },
        returnUrl: "https://matio.tv/watch/x?cs=cs_test_123",
        // Explicit: the in-place router.push path depends on it, not on
        // whatever Stripe's default happens to be.
        redirect: "if_required",
      }),
    );
  });

  it("does NOT navigate when the confirm fails", async () => {
    stripeMock.confirm.mockResolvedValue({
      type: "error",
      error: { message: "Card declined" },
    } as never);
    await arm();
    fireEvent.click(screen.getByTestId("ece"));

    await waitFor(() => expect(stripeMock.confirm).toHaveBeenCalled());
    expect(nav.push).not.toHaveBeenCalled();
  });

  it("hides the button and says so when the confirm fails — the session was expired by a newer checkout (#217)", async () => {
    // Every newer checkout of this buyer (a /checkout tab, this wall in
    // another tab) expires this session; a 3DS challenge in flight on it
    // fails the same way, by design. The slot goes, one human line stays,
    // the card CTA above is the way forward — and NO second session is minted
    // underneath the checkout the buyer is presumably paying in.
    stripeMock.confirm.mockResolvedValue({
      type: "error",
      error: { message: "This Checkout Session has expired." },
    } as never);
    await arm();
    fireEvent.click(screen.getByTestId("ece"));

    await waitFor(() => expect(screen.queryByTestId("ece")).toBeNull());
    expect(
      screen.getByText(/wallet payment didn't go through/i),
    ).toBeTruthy();
    // Our own words, never Stripe's error text: that is vendor copy in the
    // vendor's language, and the regression "just show result.error.message"
    // has to fail here.
    expect(screen.queryByText(/Checkout Session has expired/)).toBeNull();
    expect(nav.push).not.toHaveBeenCalled();
    expect(actions.createWalletCheckoutSession).toHaveBeenCalledTimes(1);
  });
});

describe("WalletExpressCheckout — degrading without a scene", () => {
  it("disappears when the Checkout session itself fails to load", async () => {
    render(<WalletExpressCheckout {...PROPS} />);
    fireEvent.click(screen.getByRole("checkbox"));
    await waitFor(() => expect(screen.getByTestId("ece")).toBeTruthy());

    // Reported from an effect, never from render — updating the parent while
    // this component renders is something React rejects outright.
    stripeMock.checkoutState = { type: "error" };
    act(() => {
      stripeMock.handlers.onLoadError({});
    });

    await waitFor(() => expect(screen.queryByTestId("ece")).toBeNull());
  });

  it("disappears when the element reports a load error", async () => {
    render(<WalletExpressCheckout {...PROPS} />);
    fireEvent.click(screen.getByRole("checkbox"));
    await waitFor(() => expect(screen.getByTestId("ece")).toBeTruthy());

    act(() => {
      stripeMock.handlers.onLoadError({ error: { message: "boom" } });
    });

    await waitFor(() => expect(screen.queryByTestId("ece")).toBeNull());
  });

  it("does not treat a cancel that arrives AFTER a confirm as a change of mind", async () => {
    render(<WalletExpressCheckout {...PROPS} />);
    fireEvent.click(screen.getByRole("checkbox"));
    await waitFor(() => expect(screen.getByTestId("ece")).toBeTruthy());
    fireEvent.click(screen.getByTestId("ece"));
    await waitFor(() => expect(nav.push).toHaveBeenCalled());

    // Stripe documents this ordering for a wallet that resolves inline. The
    // payment already went through; nothing may be re-armed behind it.
    act(() => {
      stripeMock.handlers.onCancel({});
    });

    expect(nav.push).toHaveBeenCalledTimes(1);
  });
});

describe("WalletExpressCheckout — what the buyer agrees to (#214)", () => {
  it("asks for Terms acceptance, linked to /terms, in the same box as the waiver", () => {
    render(<WalletExpressCheckout {...PROPS} />);

    const label = screen.getByRole("checkbox").closest("label") as HTMLElement;
    const terms = within(label).getByRole("link", { name: /terms of service/i });
    expect(terms.getAttribute("href")).toBe("/terms");
    // Both halves live in the one required box: agreeing to the Terms AND
    // waiving the 14-day withdrawal right once playback starts.
    expect(label.textContent).toMatch(/I agree to the Terms of Service/);
    expect(label.textContent).toMatch(/14-day right of withdrawal/);
  });

  it("links the Privacy Policy as a notice, outside the thing being agreed to", () => {
    render(<WalletExpressCheckout {...PROPS} />);

    const label = screen.getByRole("checkbox").closest("label") as HTMLElement;
    const privacy = screen.getByRole("link", { name: /privacy policy/i });
    expect(privacy.getAttribute("href")).toBe("/privacy");
    // The legal basis for a paid membership is the contract; folding the
    // policy into "I agree" is the anti-pattern this layout avoids.
    expect(label.contains(privacy)).toBe(false);
  });

  it("opens both legal pages in a new tab — following them in place would unmount the paywall", () => {
    render(<WalletExpressCheckout {...PROPS} />);

    for (const name of [/terms of service/i, /privacy policy/i]) {
      const link = screen.getByRole("link", { name });
      expect(link.getAttribute("target")).toBe("_blank");
      expect(link.getAttribute("rel")).toContain("noopener");
    }
  });

  it("sends the checkbox's own state to the server", async () => {
    // Pins the wiring, not a guarantee: the value is still this client's word,
    // and the server can only refuse a client that says the box is unticked.
    render(<WalletExpressCheckout {...PROPS} />);
    const box = screen.getByRole("checkbox") as HTMLInputElement;
    fireEvent.click(box);

    await waitFor(() =>
      expect(actions.createWalletCheckoutSession).toHaveBeenCalled(),
    );
    const sent = (
      actions.createWalletCheckoutSession.mock.calls[0] as unknown[]
    )[1];
    expect(sent).toBe(box.checked);
    expect(sent).toBe(true);
  });
});

describe("WalletExpressCheckout — the plan it sells (#537)", () => {
  it("asks the server for the plan the wall names", async () => {
    render(<WalletExpressCheckout {...PROPS} tier="premium" />);
    fireEvent.click(screen.getByRole("checkbox"));

    await waitFor(() =>
      expect(actions.createWalletCheckoutSession).toHaveBeenCalledWith(
        { show: "the-scarlet-oath", ep: "ep-3", resume: "128", tier: "premium" },
        true,
      ),
    );
  });

  it("reports the tier the SERVER priced the session at, not its own guess", async () => {
    actions.createWalletCheckoutSession.mockResolvedValue({
      kind: "wallet",
      clientSecret: "cs_secret",
      sessionId: "cs_test_123",
      returnUrl: "https://matio.tv/watch/x?cs=cs_test_123",
      tier: "standard",
    } as never);
    render(<WalletExpressCheckout {...PROPS} tier="premium" />);
    fireEvent.click(screen.getByRole("checkbox"));
    await waitFor(() => expect(screen.getByTestId("ece")).toBeTruthy());
    fireEvent.click(screen.getByTestId("ece"));

    await waitFor(() =>
      expect(actions.reportWalletCheckoutStarted).toHaveBeenCalledWith(
        "cs_test_123",
        "standard",
      ),
    );
  });
});
