// The target gate of `pnpm seed:fake-shows` (scripts/seed-fake-shows.ts).
//
// The seeder writes 35 PUBLISHED `demo-*` shows, and with `--playback-ids` a
// season of `ready`, `access: 'free'` episodes that point at real Mux assets —
// on any database other than a bench that is placeholder titles on the home
// page and a free, anonymously playable copy of whatever episode those ids
// belong to. `.env.local` carries the PRODUCTION connection string, so the
// script no longer reads it (the precedent of scripts/export-user-data.ts and
// scripts/erase-user.ts: every variable explicit, exit 2 without it), and on
// top of that the operator names the host they mean to write to:
//
//   DATABASE_URL=<staging branch> pnpm seed:fake-shows -- --confirm-host=<its host> …
//
// An explicit DATABASE_URL proves intent but not the target — a shell that has
// already sourced `.env.local` passes it — so the host is checked against what
// the operator typed. No host is hard-coded here: the gate does not know which
// one is production, it only refuses to guess. A loopback database (a local
// Postgres) needs no confirmation.
//
// Pure and import-free; the script prints the message and exits 2. The
// message names the host and never the rest of the URL (it holds a password).

export const SEED_CONFIRM_HOST_FLAG = "--confirm-host";

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set([
  "localhost",
  "127.0.0.1",
  "[::1]",
  "::1",
]);

export type SeedTargetCheck =
  | { ok: true; host: string }
  | { ok: false; message: string };

const USAGE =
  "  DATABASE_URL=<staging branch> pnpm seed:fake-shows -- --confirm-host=<its host> [--playback-ids=…] [--reset]";

function confirmedHost(argv: readonly string[]): string | undefined {
  const prefix = `${SEED_CONFIRM_HOST_FLAG}=`;
  const hit = argv.find((arg) => arg.startsWith(prefix));
  return hit ? hit.slice(prefix.length).trim().toLowerCase() : undefined;
}

export function checkSeedTarget(
  databaseUrl: string | undefined,
  argv: readonly string[],
): SeedTargetCheck {
  if (!databaseUrl) {
    return {
      ok: false,
      message:
        "DATABASE_URL must be passed explicitly (this script does not read .env.local on purpose):\n" +
        USAGE,
    };
  }

  let host: string;
  try {
    const url = new URL(databaseUrl);
    if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
      throw new Error("not a postgres url");
    }
    host = url.hostname.toLowerCase();
  } catch {
    // Never echo the value: it is a connection string with a password.
    return {
      ok: false,
      message:
        "DATABASE_URL is not a postgres:// connection string.\n" + USAGE,
    };
  }
  if (!host) {
    return {
      ok: false,
      message: "DATABASE_URL names no host.\n" + USAGE,
    };
  }

  if (LOOPBACK_HOSTS.has(host)) return { ok: true, host };

  const confirmed = confirmedHost(argv);
  if (confirmed === host) return { ok: true, host };

  return {
    ok: false,
    message:
      `This would write to ${host}: 35 published demo-* shows, and with ` +
      "--playback-ids a season of free episodes anyone can play without an " +
      "account. Seed a bench branch only, never production.\n" +
      (confirmed === undefined
        ? `Name the host to proceed: ${SEED_CONFIRM_HOST_FLAG}=${host}\n`
        : `${SEED_CONFIRM_HOST_FLAG} names a different host (${confirmed}).\n`) +
      USAGE,
  };
}
