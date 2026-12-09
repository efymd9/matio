import { generateKeyPairSync } from "node:crypto";
import jwt from "jsonwebtoken";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { signMuxPlaybackToken, signMuxStoryboardToken } from "./mux-token";

// The real signer against a key pair made for the run (nothing secret is
// committed): what Mux will check is the audience, the subject and the
// expiry, so those are read back out of a verified token.

let publicKey: string;
let privateKeyBase64: string;

beforeAll(() => {
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  publicKey = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
  const pem = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  privateKeyBase64 = Buffer.from(pem).toString("base64");
});

beforeEach(() => {
  vi.stubEnv("MUX_SIGNING_KEY_ID", "dummy-key-id");
  vi.stubEnv("MUX_SIGNING_KEY_PRIVATE_KEY", privateKeyBase64);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

function read(token: string) {
  const claims = jwt.verify(token, publicKey, { algorithms: ["RS256"] }) as jwt.JwtPayload;
  const header = jwt.decode(token, { complete: true })?.header;
  return { claims, kid: header?.kid };
}

describe("signMuxStoryboardToken (#375)", () => {
  it("signs for storyboards — audience `s` — with the playback token's expiry", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-04T12:00:00Z"));

    const storyboard = read(signMuxStoryboardToken("pb-1", 3600));
    const playback = read(signMuxPlaybackToken("pb-1", 3600));

    expect(storyboard.claims.aud).toBe("s");
    expect(storyboard.claims.sub).toBe("pb-1");
    expect(storyboard.kid).toBe("dummy-key-id");
    expect(playback.claims.aud).toBe("v");
    expect(storyboard.claims.exp).toBe(playback.claims.exp);
    expect(storyboard.claims.exp).toBe(Date.parse("2026-10-04T13:00:00Z") / 1000);
  });

  it("refuses to sign without the key, like the playback signer", () => {
    vi.stubEnv("MUX_SIGNING_KEY_PRIVATE_KEY", "");
    expect(() => signMuxStoryboardToken("pb-1", 60)).toThrow(/MUX_SIGNING_KEY/);
  });
});

// Mux instant clipping on a signed id (#462, the home hero's teaser): the
// window has to ride INSIDE the JWT as `asset_start_time` / `asset_end_time`
// — https://www.mux.com/docs/guides/create-instant-clips#via-signed-urls.
describe("signMuxPlaybackToken — the clip", () => {
  it("carries the window as asset_start_time / asset_end_time claims, in seconds", () => {
    const { claims } = read(
      signMuxPlaybackToken("pb-1", 60, { clip: { startSeconds: 0, endSeconds: 60 } }),
    );
    expect(claims.aud).toBe("v");
    expect(claims.asset_start_time).toBe(0);
    expect(claims.asset_end_time).toBe(60);
    // The clip does not lift the quality cap — the two combine (#537).
    expect(claims.max_resolution).toBe("1080p");
  });

  it("leaves an uncapped token minted without a clip whole — what a Premium subscriber gets", () => {
    const { claims } = read(signMuxPlaybackToken("pb-1", 3600, { quality: "uhd" }));
    expect(Object.keys(claims).sort()).toEqual(["aud", "exp", "iat", "sub"]);
  });
});

// The quality cap (#537): Mux drops every rendition above a top-level
// `max_resolution` claim. Capped by DEFAULT, so a call site that forgets the
// option hands out HD, never the top tier's quality.
describe("signMuxPlaybackToken — the quality cap", () => {
  it("caps a token minted with no options at 1080p — the one guard on the default", () => {
    const { claims } = read(signMuxPlaybackToken("pb-1", 3600));
    expect(Object.keys(claims).sort()).toEqual([
      "aud",
      "exp",
      "iat",
      "max_resolution",
      "sub",
    ]);
    expect(claims.max_resolution).toBe("1080p");
  });

  it("`hd` is the same token as the default", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-09T12:00:00Z"));
    expect(read(signMuxPlaybackToken("pb-1", 3600, { quality: "hd" })).claims).toEqual(
      read(signMuxPlaybackToken("pb-1", 3600)).claims,
    );
  });

  it("`uhd` mints the token with no cap at all", () => {
    const { claims } = read(signMuxPlaybackToken("pb-1", 3600, { quality: "uhd" }));
    expect(claims).not.toHaveProperty("max_resolution");
  });

  it("never caps a storyboard token — images, not the stream", () => {
    const { claims } = read(signMuxStoryboardToken("pb-1", 3600));
    expect(claims).not.toHaveProperty("max_resolution");
  });
});
