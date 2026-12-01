/** @vitest-environment jsdom */
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SignupGate } from "@/shared/api-types";

// #292 — the signed-in Account tab:
//   item 2: no «Manage subscription» row. It opened matio.tv signed out in a
//           browser with its own cookies, and offered free members a
//           subscription they do not have; it returns when /v1 carries the
//           subscription status (registry).
//   item 8: «Sign out» asks first — getting back in costs an email round
//           trip — and a sign-out that fails (offline) says so.
// #309 — «Delete account» (App Store 5.1.1(v)): two confirmations, then the
//   server; only its success signs out and goes Home.
// The tab is rendered for real in jsdom on react-native-web; Clerk, the
// router and the system Alert are faked. (Not under app/ — a test file there
// would become an expo-router route.)

vi.hoisted(() => {
  (globalThis as { __DEV__?: boolean }).__DEV__ = false;
});

type AlertButton = { text: string; style?: string; onPress?: () => void };
const alerts = vi.hoisted(() => ({
  calls: [] as Array<{ title: string; message?: string; buttons?: AlertButton[] }>,
}));
vi.mock("react-native", async (importOriginal) => {
  const rn = await importOriginal<typeof import("react-native")>();
  return {
    ...rn,
    Alert: {
      alert: (title: string, message?: string, buttons?: AlertButton[]) => {
        alerts.calls.push({ title, message, buttons });
      },
    },
  };
});

// Every step of the deletion, in the order it happened: the request, the
// local sign-out, the navigation.
const h = vi.hoisted(() => ({
  steps: [] as string[],
  signedIn: true,
}));
const signOut = vi.fn(async () => {
  h.steps.push("signOut");
});
// The client's own hook (#398): a request carrying the session's Bearer is
// about to leave. A case whose request never went out (no token, an anonymous
// 401) simply does not call it.
type DeleteOptions = { appleAuthorizationCode?: string; onSentWithToken?: () => void };
const deleteAccount = vi.fn(async (options?: DeleteOptions) => {
  h.steps.push("api.deleteAccount");
  options?.onSentWithToken?.();
  return { ok: true as const };
});
// Clerk's word on the session, asked only after a failed deletion (#336):
// a live session unless a case says otherwise.
const getToken = vi.fn(async (_options?: { skipCache?: boolean }): Promise<string | null> => {
  h.steps.push("getToken");
  return "jwt_dummy";
});
const router = {
  push: vi.fn(),
  replace: vi.fn((href: string) => {
    h.steps.push(`replace ${href}`);
  }),
};
// Clerk's user; a case that needs an Apple-linked account sets its
// external accounts (the shape auth/apple-revocation.ts reads).
const clerkUser: {
  primaryEmailAddress: { emailAddress: string };
  externalAccounts?: Array<{ provider: string; providerUserId: string }>;
} = { primaryEmailAddress: { emailAddress: "member@example.com" } };
vi.mock("@clerk/expo", () => ({
  useUser: () => ({ user: clerkUser }),
  useClerk: () => ({ signOut }),
  useAuth: () => ({ getToken }),
}));
// #277 — the Google sign-in SDK keeps its own session in the keychain, which
// Clerk's signOut does not end; the tab ends it first on every sign-out
// (auth/google-session.ts has its own suite).
const endGoogleSession = vi.fn(async () => {
  h.steps.push("google.signOut");
});
vi.mock("@/auth/google-session", () => ({ endGoogleSession: () => endGoogleSession() }));
// #407 — an Apple account's fresh authorization code from Apple's sheet,
// asked BETWEEN the two confirmations (the owner's option (а), PR #427;
// auth/apple-revocation.ts has its own suite). An account without Apple —
// no sheet at all — unless a case says otherwise. Whether the sheet comes up
// (iOS + Apple) and its answer are faked; the rest of the module is real, and
// a case can run the real sheet module over the faked native one below.
type AppleAnswer = { status: "code"; code: string } | { status: "cancelled" } | { status: "failed" };
const appleNeeded = vi.fn((_user: unknown) => false);
const appleSheet = vi.fn(async (_linkedUserIds?: readonly string[]): Promise<AppleAnswer> => ({ status: "failed" }));
vi.mock("@/auth/apple-revocation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/auth/apple-revocation")>();
  return {
    ...actual,
    needsAppleSheet: (user: unknown) => appleNeeded(user),
    askAppleForDeletionCode: (linkedUserIds?: readonly string[]) => appleSheet(linkedUserIds),
  };
});
// Apple's native sheet, for the cases that run the real sheet module: the
// Apple Account signed in on the device answers with its own identifier.
const appleNative = vi.hoisted(() => ({ user: "001234.dummy-linked" }));
vi.mock("expo-apple-authentication", () => ({
  isAvailableAsync: async () => true,
  signInAsync: async () => ({
    user: appleNative.user,
    authorizationCode: "c0de-dummy",
    identityToken: "id-dummy",
  }),
}));
vi.mock("@/auth/clerk", () => ({
  CLERK_PUBLISHABLE_KEY: "pk_test_dummy",
  useOptionalAuth: () => ({
    isLoaded: true,
    isSignedIn: h.signedIn,
    stalled: false,
    retry: () => undefined,
  }),
}));
vi.mock("@/api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/client")>();
  return {
    ...actual,
    api: { ...actual.api, deleteAccount: (options?: DeleteOptions) => deleteAccount(options) },
  };
});
// The signed-out tab's email → code form has its own suite; here it only
// shows the copy the tab hands it (#484).
vi.mock("@/components/sign-in-form", () => ({
  SignInForm: ({ kicker, headline, bodyText }: { kicker: string; headline: string; bodyText: string }) => (
    <div>
      <p>{kicker}</p>
      <p>{headline}</p>
      <p>{bodyText}</p>
    </div>
  ),
}));
// Paid mode, as live since 2026-09-09 — the mode the row used to show in —
// unless a case switches payments off (#447: the «Member» pill); the gate
// /v1/config reports, which the signed-out greeting follows (#484).
const mode = vi.hoisted(() => ({
  paymentsEnabled: true,
  gate: { mode: "tiers" } as SignupGate,
}));
vi.mock("@/api/config-context", () => ({
  useConfig: () => ({
    flags: { paymentsEnabled: mode.paymentsEnabled, downloadsEnabled: false, castEnabled: false },
    signupGate: mode.gate,
    urls: { web: "https://matio.tv" },
  }),
}));
vi.mock("expo-router", () => ({ useRouter: () => router }));
vi.mock("@/watch/use-continue-watching", () => ({
  useContinueWatching: () => ({ items: [], reload: async () => undefined }),
}));
vi.mock("@/components/glass-tab-bar", () => ({ useTabBarClearance: () => 0 }));

vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => undefined,
}));
vi.mock("expo-crypto", () => ({
  randomUUID: () => "00000000-0000-4000-8000-000000000000",
}));
vi.mock("expo-linear-gradient", () => ({
  LinearGradient: ({ children }: { children?: ReactNode }) => children ?? null,
}));
vi.mock("expo-glass-effect", () => ({
  GlassView: ({ children }: { children?: ReactNode }) => children ?? null,
  isLiquidGlassAvailable: () => false,
}));
vi.mock("expo-image", () => ({ Image: () => null }));
vi.mock("expo-symbols", () => ({ SymbolView: () => null }));

import { ApiError } from "@/api/client";
import AccountScreen from "@/app/(tabs)/account";
import { AA_TEXT, contrastRatio, paintedBackground, parseColor } from "@/testing/contrast";
import { colors } from "@/theme";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const text = () => container.textContent ?? "";

function render() {
  act(() => root.render(<AccountScreen />));
}

function press(label: string) {
  const node = Array.from(container.querySelectorAll("*")).find(
    (el) => el.children.length === 0 && el.textContent === label,
  );
  if (!node) throw new Error(`no element labelled ${label}`);
  act(() => {
    node.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

// A button of the last dialog, pressed as the system would.
async function choose(label: string) {
  const button = alerts.calls.at(-1)?.buttons?.find((b) => b.text === label);
  if (!button) throw new Error(`no dialog button ${label}`);
  await act(async () => {
    button.onPress?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  mode.paymentsEnabled = true;
  mode.gate = { mode: "tiers" };
  alerts.calls.length = 0;
  h.steps.length = 0;
  h.signedIn = true;
  signOut.mockReset().mockImplementation(async () => {
    h.steps.push("signOut");
  });
  deleteAccount.mockReset().mockImplementation(async (options?: DeleteOptions) => {
    h.steps.push("api.deleteAccount");
    options?.onSentWithToken?.();
    return { ok: true as const };
  });
  getToken.mockReset().mockImplementation(async () => {
    h.steps.push("getToken");
    return "jwt_dummy";
  });
  appleNeeded.mockReset().mockReturnValue(false);
  appleSheet.mockReset().mockResolvedValue({ status: "failed" });
  delete clerkUser.externalAccounts;
  appleNative.user = "001234.dummy-linked";
  router.replace.mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

// #484: signed out, the tab greets with what an account changes. Under a gate
// that opens the first episode of every show without one (APP_FREE_WITH_
// ACCOUNT=1 with APP_SIGNUP_GATE_EPISODES=1, the App Store review's setup)
// the web's «…to start watching…» is untrue; with no free episode it is
// right, and stays.
describe("Account tab — signed out, the greeting follows the gate (#484)", () => {
  const START_WATCHING =
    "Create a free account to start watching and save your progress across every series.";

  beforeEach(() => {
    h.signedIn = false;
  });

  it("the first episode of every show open without an account: says so, and no «start watching»", () => {
    mode.gate = { mode: "after_episodes", episodes: 1 };
    render();

    expect(text()).toContain(
      "The first episode of every series is on us. Create a free account to keep watching and save your progress.",
    );
    expect(text()).not.toContain("start watching");
    // Nothing to sell in the app (3.1.1).
    expect(text()).not.toMatch(/trial|\$|subscri/i);
  });

  it("more than one open episode: the count is the gate's", () => {
    mode.gate = { mode: "after_episodes", episodes: 2 };
    render();

    expect(text()).toContain("The first 2 episodes of every series are on us.");
    expect(text()).not.toContain("start watching");
  });

  it("no episode open without an account: the web's gate greeting, unchanged", () => {
    mode.gate = { mode: "after_episodes", episodes: 0 };
    render();

    expect(text()).toContain(START_WATCHING);
    expect(text()).not.toContain("on us");
  });

  it("the paid site's tiers, and no gate at all: the same greeting as before", () => {
    for (const gate of [{ mode: "tiers" }, { mode: "none" }] as const) {
      mode.gate = gate;
      render();

      expect(text(), gate.mode).toContain(START_WATCHING);
      expect(text(), gate.mode).not.toContain("on us");
    }
  });
});

// #447 (the #446 audit): in Matio's copy a «Member» is someone who pays, so
// the gold pill under the address is drawn only while payments are on.
describe("Account tab — the «Member» pill follows the payments switch (#447)", () => {
  it("free mode (payments off): no «Member» pill — the address stands alone", () => {
    mode.paymentsEnabled = false;
    render();

    expect(text()).toContain("member@example.com");
    expect(text()).not.toContain("Member");
  });

  it("paid mode: the pill says «Member»", () => {
    render();

    expect(text()).toContain("member@example.com");
    expect(text()).toContain("Member");
  });
});

describe("Account tab — «Manage subscription» (#292 item 2)", () => {
  it("is not offered while /v1 cannot say who is a subscriber", () => {
    render();

    expect(text()).toContain("member@example.com");
    expect(text()).not.toContain("Manage subscription");
    expect(text()).not.toContain("matio.tv");
  });
});

describe("Account tab — «Sign out» asks first (#292 item 8)", () => {
  it("a tap opens the system confirmation and signs nobody out by itself", () => {
    render();
    press("Sign out");

    expect(alerts.calls).toHaveLength(1);
    const [dialog] = alerts.calls;
    expect(dialog.title).toBe("Sign out?");
    expect(dialog.message).toBe("To sign back in, we'll email you a code.");
    expect(dialog.buttons?.map((b) => [b.text, b.style])).toEqual([
      ["Cancel", "cancel"],
      ["Sign out", "destructive"],
    ]);
    expect(signOut).not.toHaveBeenCalled();
  });

  it("«Cancel» keeps the session", async () => {
    render();
    press("Sign out");
    await choose("Cancel");

    expect(signOut).not.toHaveBeenCalled();
    expect(alerts.calls).toHaveLength(1);
  });

  it("confirming signs out — the Google SDK's own session first, then Clerk's (#277)", async () => {
    render();
    press("Sign out");
    await choose("Sign out");

    expect(signOut).toHaveBeenCalledTimes(1);
    expect(h.steps).toEqual(["google.signOut", "signOut"]);
    expect(alerts.calls).toHaveLength(1);
  });

  it("a sign-out that fails (offline) is said, not swallowed", async () => {
    signOut.mockRejectedValueOnce(new Error("Network request failed"));
    render();
    press("Sign out");
    await choose("Sign out");

    expect(alerts.calls).toHaveLength(2);
    expect(alerts.calls[1].title).toBe("Couldn't sign out");
    expect(alerts.calls[1].message).toBe("Check your connection and try again.");
    expect(JSON.stringify(alerts.calls)).not.toContain("Network request failed");
  });
});

describe("Account tab — «Delete account» (#309)", () => {
  const deleteRow = () => container.querySelector('[aria-label="Delete account"]');

  it("is a labelled button under «Sign out» for a signed-in viewer", () => {
    render();

    const row = deleteRow();
    expect(row).not.toBeNull();
    expect(row?.getAttribute("role")).toBe("button");
    expect(text().indexOf("Sign out")).toBeLessThan(text().indexOf("Delete account"));
  });

  it("is not offered to a signed-out viewer — there is no account to delete", () => {
    h.signedIn = false;
    render();

    expect(deleteRow()).toBeNull();
    expect(text()).not.toContain("Delete account");
  });

  it("a tap asks first — what is erased and that a subscription stops at the end of its period", () => {
    render();
    press("Delete account");

    expect(alerts.calls).toHaveLength(1);
    const [dialog] = alerts.calls;
    expect(dialog.title).toBe("Delete your account?");
    expect(dialog.message).toContain("cancelled at the end of the current billing period");
    expect(dialog.message).toContain("won't be charged again");
    expect(dialog.buttons?.map((b) => [b.text, b.style])).toEqual([
      ["Cancel", "cancel"],
      ["Delete account", "destructive"],
    ]);
    expect(deleteAccount).not.toHaveBeenCalled();
  });

  it("«Cancel» on the first question does nothing", async () => {
    render();
    press("Delete account");
    await choose("Cancel");

    expect(alerts.calls).toHaveLength(1);
    expect(deleteAccount).not.toHaveBeenCalled();
    expect(signOut).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("the second question says it is permanent — and «Cancel» there does nothing either", async () => {
    render();
    press("Delete account");
    await choose("Delete account");

    expect(alerts.calls).toHaveLength(2);
    const final = alerts.calls[1];
    expect(final.title).toBe("This can't be undone");
    expect(final.message).toContain("deleted for good");
    expect(final.buttons?.map((b) => [b.text, b.style])).toEqual([
      ["Cancel", "cancel"],
      ["Delete permanently", "destructive"],
    ]);

    await choose("Cancel");
    expect(deleteAccount).not.toHaveBeenCalled();
    expect(signOut).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("both confirmations: the server deletes, THEN the app signs out, THEN it goes Home", async () => {
    render();
    press("Delete account");
    await choose("Delete account");
    await choose("Delete permanently");

    expect(deleteAccount).toHaveBeenCalledTimes(1);
    expect(h.steps).toEqual(["api.deleteAccount", "google.signOut", "signOut", "replace /"]);
    expect(alerts.calls).toHaveLength(2); // no failure dialog
  });

  it("an account without Apple: no Apple sheet anywhere — the two questions as before, then the request with no code (#407)", async () => {
    render();
    press("Delete account");
    expect(appleNeeded).toHaveBeenCalledWith(clerkUser);
    expect(alerts.calls[0].message).not.toContain("Apple");
    await choose("Delete account");
    expect(alerts.calls).toHaveLength(2);
    expect(alerts.calls[1].message).toBe(
      "Your account is deleted for good — we can't restore it, and signing up again starts from scratch.",
    );
    await choose("Delete permanently");

    expect(appleSheet).not.toHaveBeenCalled();
    expect(deleteAccount).toHaveBeenCalledTimes(1);
    expect(deleteAccount.mock.calls[0][0]?.appleAuthorizationCode).toBeUndefined();
    expect(h.steps).toEqual(["api.deleteAccount", "google.signOut", "signOut", "replace /"]);
  });

  it("a deletion that fails says so and keeps the session — no sign-out, no navigation", async () => {
    deleteAccount.mockRejectedValueOnce(
      Object.assign(new Error("Request failed (500)."), { code: "server_error", status: 500 }),
    );
    render();
    press("Delete account");
    await choose("Delete account");
    await choose("Delete permanently");

    expect(alerts.calls).toHaveLength(3);
    expect(alerts.calls[2].title).toBe("Couldn't delete your account");
    expect(alerts.calls[2].message).toBe("Check your connection and try again.");
    expect(JSON.stringify(alerts.calls)).not.toContain("Request failed");
    expect(signOut).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
    // …and the row can simply be tapped again: the server's halves are idempotent.
    press("Delete account");
    expect(alerts.calls).toHaveLength(4);
  });

  it("while the request is out the row says so and cannot start a second deletion", async () => {
    let finish: (value: { ok: true }) => void = () => undefined;
    deleteAccount.mockImplementationOnce(
      () => new Promise<{ ok: true }>((resolve) => (finish = resolve)),
    );
    render();
    press("Delete account");
    await choose("Delete account");
    await choose("Delete permanently");

    expect(text()).toContain("Please wait…");
    expect(deleteRow()).toBeNull(); // no longer a button
    await act(async () => {
      finish({ ok: true });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(deleteAccount).toHaveBeenCalledTimes(1);
    expect(router.replace).toHaveBeenCalledWith("/");
  });

  it("a local sign-out that fails after the account is gone still goes Home, without a failure dialog", async () => {
    signOut.mockRejectedValueOnce(new Error("Network request failed"));
    render();
    press("Delete account");
    await choose("Delete account");
    await choose("Delete permanently");

    expect(router.replace).toHaveBeenCalledWith("/");
    expect(alerts.calls).toHaveLength(2);
  });
});

// #407, the owner's option (а) (PR #427): for an Apple account on iOS, Apple's
// sheet comes BETWEEN the first question and the final «Delete permanently»,
// so a Cancel at any step — the first question, Apple's sheet, the final
// question — sends nothing. Order: question → sheet → question → request.
describe("Account tab — «Delete account» for an Apple account (#407, option (а))", () => {
  // The sheet records how many dialogs had been shown when it came up.
  function sheetAnswers(answer: AppleAnswer) {
    appleNeeded.mockReturnValue(true);
    appleSheet.mockImplementation(async () => {
      h.steps.push(`apple.sheet after ${alerts.calls.length} dialog(s)`);
      return answer;
    });
  }

  it("question → Apple's sheet → the final question → the request carrying the code, then sign-out and Home", async () => {
    sheetAnswers({ status: "code", code: "c0de-dummy" });
    render();
    press("Delete account");

    // The first question says the sheet is coming; nothing asked of Apple yet.
    expect(alerts.calls).toHaveLength(1);
    expect(alerts.calls[0].title).toBe("Delete your account?");
    expect(alerts.calls[0].message).toContain("won't be charged again");
    expect(alerts.calls[0].message).toContain("Sign in with Apple once more");
    expect(appleSheet).not.toHaveBeenCalled();

    await choose("Delete account");
    // The sheet came up after the first question and before the final one.
    expect(h.steps).toEqual(["apple.sheet after 1 dialog(s)"]);
    expect(alerts.calls).toHaveLength(2);
    expect(alerts.calls[1].title).toBe("This can't be undone");
    expect(alerts.calls[1].message).toBe(
      "Your account is deleted for good — we can't restore it, and signing up again starts from scratch.",
    );
    expect(alerts.calls[1].buttons?.map((b) => [b.text, b.style])).toEqual([
      ["Cancel", "cancel"],
      ["Delete permanently", "destructive"],
    ]);
    expect(deleteAccount).not.toHaveBeenCalled();

    await choose("Delete permanently");
    expect(deleteAccount).toHaveBeenCalledTimes(1);
    expect(deleteAccount.mock.calls[0][0]?.appleAuthorizationCode).toBe("c0de-dummy");
    expect(h.steps).toEqual([
      "apple.sheet after 1 dialog(s)",
      "api.deleteAccount",
      "google.signOut",
      "signOut",
      "replace /",
    ]);
    expect(alerts.calls).toHaveLength(2); // no failure dialog
  });

  it("Cancel on Apple's sheet stops the deletion: no request, no final question, a calm word that the account stays — and the row works again", async () => {
    sheetAnswers({ status: "cancelled" });
    render();
    press("Delete account");
    await choose("Delete account");

    expect(appleSheet).toHaveBeenCalledTimes(1);
    expect(deleteAccount).not.toHaveBeenCalled();
    expect(signOut).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
    expect(alerts.calls).toHaveLength(2);
    expect(alerts.calls[1].title).toBe("Your account is still here");
    expect(alerts.calls[1].message).toBe("Nothing was deleted. You can try again whenever you like.");
    expect(alerts.calls[1].buttons).toBeUndefined(); // just the system OK — nothing to confirm
    expect(text()).not.toContain("Please wait…");

    press("Delete account");
    expect(alerts.calls).toHaveLength(3);
    expect(alerts.calls[2].title).toBe("Delete your account?");
  });

  it("a code, then Cancel on the final question: no request — the code is simply dropped", async () => {
    sheetAnswers({ status: "code", code: "c0de-dummy" });
    render();
    press("Delete account");
    await choose("Delete account");
    expect(appleSheet).toHaveBeenCalledTimes(1); // the code is in hand…
    await choose("Cancel"); // …and the final question is refused

    expect(deleteAccount).not.toHaveBeenCalled();
    expect(signOut).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
    expect(alerts.calls).toHaveLength(2);
    expect(text()).not.toContain("Please wait…");
  });

  it("Cancel on the first question never brings up Apple's sheet", async () => {
    sheetAnswers({ status: "code", code: "c0de-dummy" });
    render();
    press("Delete account");
    await choose("Cancel");

    expect(appleSheet).not.toHaveBeenCalled();
    expect(deleteAccount).not.toHaveBeenCalled();
    expect(alerts.calls).toHaveLength(1);
  });

  it("a sheet that could not give a code (an error, its deadline): the final question still comes and says Apple stays connected — confirming deletes without a code", async () => {
    sheetAnswers({ status: "failed" });
    render();
    press("Delete account");
    await choose("Delete account");

    expect(deleteAccount).not.toHaveBeenCalled(); // never silently
    expect(alerts.calls).toHaveLength(2);
    expect(alerts.calls[1].title).toBe("This can't be undone");
    expect(alerts.calls[1].message).toContain("Sign in with Apple didn't go through");
    expect(alerts.calls[1].message).toContain("stays connected to your Apple Account");
    expect(alerts.calls[1].message).toContain("deleted for good");
    expect(alerts.calls[1].buttons?.map((b) => [b.text, b.style])).toEqual([
      ["Cancel", "cancel"],
      ["Delete permanently", "destructive"],
    ]);

    await choose("Delete permanently");
    expect(deleteAccount).toHaveBeenCalledTimes(1);
    expect(deleteAccount.mock.calls[0][0]?.appleAuthorizationCode).toBeUndefined();
    expect(router.replace).toHaveBeenCalledWith("/");
  });

  it("…and Cancel on that final question sends nothing either", async () => {
    sheetAnswers({ status: "failed" });
    render();
    press("Delete account");
    await choose("Delete account");
    expect(alerts.calls.at(-1)?.message).toContain("Sign in with Apple didn't go through");
    await choose("Cancel");

    expect(deleteAccount).not.toHaveBeenCalled();
    expect(signOut).not.toHaveBeenCalled();
    expect(alerts.calls).toHaveLength(2);
  });

  it("while Apple's sheet is up the row says «Please wait» and cannot start a second chain", async () => {
    appleNeeded.mockReturnValue(true);
    let answer: (value: AppleAnswer) => void = () => undefined;
    appleSheet.mockImplementationOnce(() => new Promise<AppleAnswer>((resolve) => (answer = resolve)));
    render();
    press("Delete account");
    await choose("Delete account");

    expect(text()).toContain("Please wait…");
    expect(container.querySelector('[aria-label="Delete account"]')).toBeNull();
    await act(async () => {
      answer({ status: "code", code: "c0de-dummy" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(text()).not.toContain("Please wait…");
    expect(alerts.calls.at(-1)?.title).toBe("This can't be undone");
    expect(deleteAccount).not.toHaveBeenCalled();
  });

  it("a failed request after the code keeps #336's honest failure and the session", async () => {
    sheetAnswers({ status: "code", code: "c0de-dummy" });
    deleteAccount.mockRejectedValueOnce(new ApiError("network", "The request timed out.", 0));
    render();
    press("Delete account");
    await choose("Delete account");
    await choose("Delete permanently");

    expect(getToken).toHaveBeenCalledWith({ skipCache: true });
    expect(alerts.calls.at(-1)?.title).toBe("Couldn't delete your account");
    expect(signOut).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
  });

  // Review of #427, finding 1: the sheet signs in with the Apple Account of
  // the device, which need not be the one Matio is linked to — and a code for
  // another account would revoke THAT grant and log `revoked`.
  it("the sheet is handed the Apple Account Matio is linked to — Clerk's providerUserId, nothing of other providers", async () => {
    clerkUser.externalAccounts = [
      { provider: "google", providerUserId: "google-dummy" },
      { provider: "apple", providerUserId: "001234.dummy-linked" },
    ];
    sheetAnswers({ status: "cancelled" });
    render();
    press("Delete account");
    await choose("Delete account");

    expect(appleSheet).toHaveBeenCalledTimes(1);
    expect(appleSheet).toHaveBeenCalledWith(["001234.dummy-linked"]);
  });

  async function deleteThroughTheRealSheet() {
    const real = await vi.importActual<typeof import("@/auth/apple-revocation")>("@/auth/apple-revocation");
    clerkUser.externalAccounts = [{ provider: "apple", providerUserId: "001234.dummy-linked" }];
    appleNeeded.mockReturnValue(true);
    appleSheet.mockImplementation((linkedUserIds) => real.askAppleForDeletionCode(linkedUserIds));
    render();
    press("Delete account");
    await choose("Delete account");
  }

  it("a code for ANOTHER Apple Account (the real sheet module): no code is sent, and the final question says Matio stays connected", async () => {
    appleNative.user = "009999.dummy-someone-else";
    await deleteThroughTheRealSheet();

    expect(alerts.calls).toHaveLength(2);
    expect(alerts.calls[1].title).toBe("This can't be undone");
    expect(alerts.calls[1].message).toContain("Sign in with Apple didn't go through");
    expect(alerts.calls[1].message).toContain("stays connected to your Apple Account");
    await choose("Delete permanently");

    expect(deleteAccount).toHaveBeenCalledTimes(1);
    expect(deleteAccount.mock.calls[0][0]?.appleAuthorizationCode).toBeUndefined();
    expect(router.replace).toHaveBeenCalledWith("/");
  });

  it("…and the linked Apple Account's code (the real sheet module) is sent", async () => {
    appleNative.user = "001234.dummy-linked";
    await deleteThroughTheRealSheet();

    expect(alerts.calls[1].message).toBe(
      "Your account is deleted for good — we can't restore it, and signing up again starts from scratch.",
    );
    await choose("Delete permanently");

    expect(deleteAccount).toHaveBeenCalledTimes(1);
    expect(deleteAccount.mock.calls[0][0]?.appleAuthorizationCode).toBe("c0de-dummy");
  });

  // Review of #427, finding 3: Apple's sheet exists only on iOS
  // (expo-apple-authentication), so an Apple account deleted on Android keeps
  // its grant — the final question says so. #503: in its own words — nothing
  // "didn't go through", and Android has no iPhone Settings to point to.
  it("an Apple account where the sheet cannot come up (Android): two questions and no sheet — the final one says Matio stays connected to the Apple Account", async () => {
    clerkUser.externalAccounts = [{ provider: "apple", providerUserId: "001234.dummy-linked" }];
    appleNeeded.mockReturnValue(false); // needsAppleSheet off iOS (its own suite)
    render();
    press("Delete account");

    expect(alerts.calls[0].message).not.toContain("Apple"); // no sheet is coming
    await choose("Delete account");
    expect(appleSheet).not.toHaveBeenCalled();
    expect(alerts.calls).toHaveLength(2);
    expect(alerts.calls[1].title).toBe("This can't be undone");
    expect(alerts.calls[1].message).toBe(
      "Matio stays connected to your Apple Account — you can remove it yourself at account.apple.com, under Sign in with Apple. Your Matio account is deleted for good and can't be restored.",
    );
    expect(alerts.calls[1].message).not.toContain("didn't go through");
    expect(alerts.calls[1].message).not.toContain("Settings");
    expect(alerts.calls[1].buttons?.map((b) => [b.text, b.style])).toEqual([
      ["Cancel", "cancel"],
      ["Delete permanently", "destructive"],
    ]);
    await choose("Delete permanently");

    expect(deleteAccount).toHaveBeenCalledTimes(1);
    expect(deleteAccount.mock.calls[0][0]?.appleAuthorizationCode).toBeUndefined();
    expect(router.replace).toHaveBeenCalledWith("/");
  });
});

// #336 (d) — a failed request is not proof the deletion failed: the server may
// have finished while its answer was lost (the 45s deadline, a dropped
// connection), or a retry went out with no token because Clerk had no session
// left (401). The tab asks Clerk about the session before it says anything.
describe("Account tab — a failed deletion asks Clerk about the session first (#336)", () => {
  const timedOut = () => new ApiError("network", "The request timed out.", 0);

  async function confirmDeletion() {
    render();
    press("Delete account");
    await choose("Delete account");
    await choose("Delete permanently");
  }

  function expectHonestFailure() {
    expect(alerts.calls).toHaveLength(3);
    expect(alerts.calls[2].title).toBe("Couldn't delete your account");
    expect(alerts.calls[2].message).toBe("Check your connection and try again.");
    expect(signOut).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
  }

  // A request that went out carrying the session, then failed the way `fail`
  // says — what the client does on a timeout or a connection dropped after
  // sending.
  const sentThen = (fail: () => Error) => async (options?: DeleteOptions) => {
    h.steps.push("api.deleteAccount");
    options?.onSentWithToken?.();
    throw fail();
  };

  it("the request went out, then a timeout, and Clerk has no session any more → the account is gone: sign out and go Home, as on success", async () => {
    deleteAccount.mockImplementationOnce(sentThen(timedOut));
    getToken.mockImplementationOnce(async () => {
      h.steps.push("getToken");
      return null;
    });

    await confirmDeletion();

    expect(getToken).toHaveBeenCalledWith({ skipCache: true });
    expect(h.steps).toEqual(["api.deleteAccount", "getToken", "google.signOut", "signOut", "replace /"]);
    expect(alerts.calls).toHaveLength(2); // no failure dialog
  });

  it("the request went out, the connection dropped, and Clerk refuses the session itself (401) → gone: sign out and go Home", async () => {
    deleteAccount.mockImplementationOnce(
      sentThen(() => new ApiError("network", "Couldn't reach Matio.", 0)),
    );
    getToken.mockRejectedValueOnce(
      Object.assign(new Error("Unauthorized"), { name: "ClerkAPIResponseError", status: 401 }),
    );

    await confirmDeletion();

    expect(signOut).toHaveBeenCalledTimes(1);
    expect(router.replace).toHaveBeenCalledWith("/");
    expect(alerts.calls).toHaveLength(2);
  });

  it("a retry that went out with no token (401) after an earlier tap's request was sent → gone: sign out and go Home", async () => {
    // First tap: sent, timed out, the session still alive — the honest failure.
    deleteAccount.mockImplementationOnce(sentThen(timedOut));
    await confirmDeletion();
    expect(alerts.calls.at(-1)?.title).toBe("Couldn't delete your account");
    expect(signOut).not.toHaveBeenCalled();

    // Second tap: the server had finished — Clerk has no session to give, the
    // retry goes out anonymously into a 401.
    deleteAccount.mockRejectedValueOnce(
      new ApiError("unauthorized", "Sign in to delete your account.", 401),
    );
    getToken.mockResolvedValueOnce(null);
    press("Delete account");
    await choose("Delete account");
    await choose("Delete permanently");

    expect(signOut).toHaveBeenCalledTimes(1);
    expect(router.replace).toHaveBeenCalledWith("/");
    expect(alerts.calls).toHaveLength(5); // 2 + failure + 2 — nothing after the retry
  });

  it("a timeout while the session is still alive → the honest failure as before, no sign-out", async () => {
    deleteAccount.mockRejectedValueOnce(timedOut());

    await confirmDeletion();

    expect(getToken).toHaveBeenCalledWith({ skipCache: true });
    expectHonestFailure();
  });

  it("Clerk unreachable too (offline — no HTTP status) is not an answer → the honest failure, no sign-out", async () => {
    deleteAccount.mockRejectedValueOnce(timedOut());
    getToken.mockRejectedValueOnce(
      Object.assign(new Error("Network request failed while offline"), {
        name: "ClerkRuntimeError",
        code: "network_error",
      }),
    );

    await confirmDeletion();

    expectHonestFailure();
  });

  it("Clerk failing with another status (5xx) is not an answer either → the honest failure", async () => {
    deleteAccount.mockRejectedValueOnce(timedOut());
    getToken.mockRejectedValueOnce(
      Object.assign(new Error("Service Unavailable"), { name: "ClerkAPIResponseError", status: 503 }),
    );

    await confirmDeletion();

    expectHonestFailure();
  });

  it("Clerk never answering → «Please wait» while it is asked, then the honest failure — silence is not «deleted»", async () => {
    deleteAccount.mockRejectedValueOnce(timedOut());
    getToken.mockImplementationOnce(() => new Promise<string | null>(() => undefined));
    render();
    press("Delete account");
    await choose("Delete account");

    vi.useFakeTimers();
    try {
      const final = alerts.calls.at(-1)?.buttons?.find((b) => b.text === "Delete permanently");
      await act(async () => {
        final?.onPress?.();
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(getToken).toHaveBeenCalledTimes(1);
      expect(text()).toContain("Please wait…");
      expect(alerts.calls).toHaveLength(2);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
    } finally {
      vi.useRealTimers();
    }

    expectHonestFailure();
    expect(text()).not.toContain("Please wait…");
  });
});

// #398 — a dead session proves the account is gone only after a deletion
// request that carried the session went out. A session can end on its own —
// revoked from another device, at the end of its lifetime — while this tab is
// still mounted; then nothing that could erase anything was ever sent, and
// the old «gone → sign out + Home» told the viewer their account was deleted
// while it and all its data survived.
describe("Account tab — a session that ended before anything was sent is not a deletion (#398)", () => {
  async function confirmDeletion() {
    render();
    press("Delete account");
    await choose("Delete account");
    await choose("Delete permanently");
  }

  it("refused with a 401 before anything was sent, and Clerk has no session → «your session has ended», signed out, never sent Home as if deleted", async () => {
    // Clerk answered "nobody is signed in" to the client's own lookup, so the
    // request went out with no Bearer — the hook never fired.
    deleteAccount.mockImplementationOnce(async () => {
      h.steps.push("api.deleteAccount");
      throw new ApiError("unauthorized", "Sign in to delete your account.", 401);
    });
    getToken.mockImplementationOnce(async () => {
      h.steps.push("getToken");
      return null;
    });

    await confirmDeletion();

    expect(h.steps).toEqual(["api.deleteAccount", "getToken", "google.signOut", "signOut"]);
    expect(router.replace).not.toHaveBeenCalled();
    expect(alerts.calls).toHaveLength(3);
    expect(alerts.calls[2].title).toBe("Your session has ended");
    expect(alerts.calls[2].message).toBe("Your account was not deleted. Sign in again to delete it.");
    expect(JSON.stringify(alerts.calls)).not.toContain("Sign in to delete your account.");
  });

  it("failed before any fetch (Clerk gave no token in time) and Clerk then refuses the session (401) → the same «session has ended»", async () => {
    deleteAccount.mockRejectedValueOnce(
      new ApiError("network", "Couldn't confirm who is signed in.", 0),
    );
    getToken.mockRejectedValueOnce(
      Object.assign(new Error("Unauthorized"), { name: "ClerkAPIResponseError", status: 401 }),
    );

    await confirmDeletion();

    expect(signOut).toHaveBeenCalledTimes(1);
    expect(router.replace).not.toHaveBeenCalled();
    expect(alerts.calls.at(-1)?.title).toBe("Your session has ended");
  });

  it("a local sign-out that fails there still says so, and leaves the row pressable", async () => {
    deleteAccount.mockRejectedValueOnce(
      new ApiError("unauthorized", "Sign in to delete your account.", 401),
    );
    getToken.mockResolvedValueOnce(null);
    signOut.mockRejectedValueOnce(new Error("Network request failed"));

    await confirmDeletion();

    expect(alerts.calls.at(-1)?.title).toBe("Your session has ended");
    expect(router.replace).not.toHaveBeenCalled();
    expect(text()).not.toContain("Please wait…");
    press("Delete account");
    expect(alerts.calls.at(-1)?.title).toBe("Delete your account?");
  });
});

// #314 — a danger row's label was rust: 3.0:1 on the card, under AA's 4.5.
// It is cream now; the rust moved to a tick in front of it, so the two rows
// still stand apart from the rest of the tab.
describe("Account tab — the danger rows read at AA contrast (#314)", () => {
  it("«Sign out» and «Delete account» are cream on their card, each behind a rust tick", () => {
    render();

    for (const label of ["Sign out", "Delete account"]) {
      const node = Array.from(container.querySelectorAll("*")).find(
        (el) => el.children.length === 0 && el.textContent === label,
      );
      if (!node) throw new Error(`no element labelled ${label}`);
      const { color } = getComputedStyle(node);
      expect(parseColor(color)).toEqual(parseColor(colors.ink));
      const card = paintedBackground(node);
      expect(card).not.toBeNull();
      expect(parseColor(card as string)).toEqual(parseColor(colors.card));
      expect(contrastRatio(color, card as string)).toBeGreaterThanOrEqual(AA_TEXT);

      // The non-text cue, inside the same row.
      const row = node.closest('[role="button"]');
      const tick = row?.querySelector('[data-testid="danger-tick"]');
      expect(tick).not.toBeNull();
      expect(parseColor(getComputedStyle(tick as Element).backgroundColor)).toEqual(
        parseColor(colors.rust),
      );
    }
    // Only the danger rows carry it.
    expect(container.querySelectorAll('[data-testid="danger-tick"]')).toHaveLength(2);
  });
});
