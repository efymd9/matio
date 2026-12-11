/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

// The header's sign-in pill (#552): where a SIGN-UP started from it lands.
// Clerk's components are stubbed to record their props — the redirect is a
// prop on SignInButton, and that is what is under test.
const nav = vi.hoisted(() => ({ pathname: "/" }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.pathname }));

const clerk = vi.hoisted(() => ({ signInProps: [] as Record<string, unknown>[] }));
vi.mock("@clerk/nextjs", () => ({
  Show: ({ when, children }: { when: string; children: ReactNode }) =>
    when === "signed-out" ? children : null,
  SignInButton: ({ children, ...props }: { children: ReactNode }) => {
    clerk.signInProps.push(props);
    return children;
  },
  UserButton: () => null,
}));

import { headerSignUpRedirect, UserMenu } from "./user-menu";

afterEach(() => {
  cleanup();
  nav.pathname = "/";
  clerk.signInProps = [];
});

function signInPropsAt(pathname: string, paymentsEnabled: boolean) {
  nav.pathname = pathname;
  render(<UserMenu paymentsEnabled={paymentsEnabled} />);
  return clerk.signInProps.at(-1)!;
}

describe("UserMenu — header sign-up lands on /subscribe in paid mode (#552)", () => {
  it("paid mode, outside /watch: the sign-up goes to /subscribe; the sign-in has no redirect", () => {
    for (const path of ["/", "/shows/the-scarlet-oath", "/about", "/watchlist"]) {
      const props = signInPropsAt(path, true);
      expect(props.mode).toBe("modal");
      expect(props.signUpForceRedirectUrl).toBe("/subscribe");
      expect(props).not.toHaveProperty("signUpFallbackRedirectUrl");
      expect(props).not.toHaveProperty("forceRedirectUrl");
      expect(props).not.toHaveProperty("fallbackRedirectUrl");
    }
  });

  it("paid mode, on /watch/*: no redirect at all — the player's wall is the next step", () => {
    const props = signInPropsAt("/watch/the-scarlet-oath", true);
    expect(props).toEqual({ mode: "modal" });
  });

  it("free mode: no redirect anywhere, as before", () => {
    expect(signInPropsAt("/", false)).toEqual({ mode: "modal" });
    expect(signInPropsAt("/watch/x", false)).toEqual({ mode: "modal" });
  });
});

describe("headerSignUpRedirect", () => {
  it("is /subscribe only in paid mode and never under /watch/", () => {
    expect(headerSignUpRedirect("/", true)).toBe("/subscribe");
    expect(headerSignUpRedirect(null, true)).toBe("/subscribe");
    expect(headerSignUpRedirect("/watch/s", true)).toBeUndefined();
    expect(headerSignUpRedirect("/", false)).toBeUndefined();
  });
});
