import { describe, expect, it } from "vitest";

import { checkSeedTarget } from "./seed-target";

// Fake hosts and passwords only — the gate never knows a real one.
const BENCH =
  "postgresql://seed:dummy-password@ep-bench-000000.eu-central-1.aws.neon.tech/neondb?sslmode=require";
const BENCH_HOST = "ep-bench-000000.eu-central-1.aws.neon.tech";

describe("checkSeedTarget", () => {
  it("refuses without an explicit DATABASE_URL", () => {
    const r = checkSeedTarget(undefined, []);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.message).toContain("DATABASE_URL must be passed explicitly");
      expect(r.message).toContain("--confirm-host=");
    }
    expect(checkSeedTarget("", []).ok).toBe(false);
  });

  it("refuses a remote host the operator did not name, and says which host it is", () => {
    const r = checkSeedTarget(BENCH, ["--playback-ids=abc"]);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.message).toContain(`--confirm-host=${BENCH_HOST}`);
      expect(r.message).toContain("free episodes");
    }
  });

  it("refuses when the named host is a different one", () => {
    const r = checkSeedTarget(BENCH, ["--confirm-host=ep-other-111111.example.test"]);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.message).toContain("names a different host (ep-other-111111.example.test)");
      expect(r.message).toContain(BENCH_HOST);
    }
  });

  it("passes when the named host is the URL's host (case-insensitive)", () => {
    expect(
      checkSeedTarget(BENCH, [`--confirm-host=${BENCH_HOST.toUpperCase()}`]),
    ).toEqual({ ok: true, host: BENCH_HOST });
  });

  it("does not treat a host merely starting with the named one as confirmed", () => {
    expect(
      checkSeedTarget(BENCH, ["--confirm-host=ep-bench-000000"]).ok,
    ).toBe(false);
  });

  it("passes a loopback database without confirmation", () => {
    for (const url of [
      "postgres://u:dummy@localhost:5432/matio",
      "postgres://u:dummy@127.0.0.1/matio",
      "postgres://u:dummy@[::1]:5432/matio",
    ]) {
      expect(checkSeedTarget(url, []).ok).toBe(true);
    }
  });

  it("refuses a value that is not a postgres URL and never echoes it", () => {
    for (const url of [
      "not a url dummy-password",
      "https://u:dummy-password@ep-bench-000000.example.test/x",
    ]) {
      const r = checkSeedTarget(url, []);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.message).not.toContain("dummy-password");
    }
  });

  it("refuses a URL with no host, whose real target the driver would pick", () => {
    const r = checkSeedTarget("postgres:///matio", ["--confirm-host="]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain("DATABASE_URL names no host");
  });

  it("never prints the password of a refused URL", () => {
    const r = checkSeedTarget(BENCH, []);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.message).not.toContain("dummy-password");
      expect(r.message).not.toContain("seed:dummy");
    }
  });
});
