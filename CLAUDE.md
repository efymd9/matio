# Project: Matio Streaming Platform

A subscription video streaming platform for our studio's original content.
Netflix-inspired UX. Per-episode walls: an anonymous viewer is asked for an
account first, then for the subscription (the old 60-second anonymous trial
is gone since #462).

## Stack

- Next.js 16 App Router, TypeScript
- Postgres (Neon), Drizzle ORM (`postgres-js` driver, pooled endpoint)
- Clerk 7 (auth) — local `.env.local` carries the **production** instance keys (`pk_live`/`sk_live`); keyless mode is not used. Prod Clerk refuses localhost redirects, so the admin panel can't be browser-verified locally
- Stripe 23 (Checkout + Customer Portal + subscription webhooks)
- Mux (direct upload + signed playback IDs + asset webhooks)
- Tailwind v4 + shadcn (built on Base UI, not Radix)
- Resend (transactional email — new-episode reminder notifications; `RESEND_API_KEY` unset = sends off, capture keeps working)
- Meta Pixel + Conversions API (advertising measurement — consent-gated, no SDK)
- Vercel (hosting) + Vercel Blob (admin-uploaded show artwork — poster/hero)
- Sentry (`@sentry/nextjs` — errors + light tracing; `NEXT_PUBLIC_SENTRY_DSN`
  unset = the SDK never initialises, EU region, no Session Replay; the Expo
  app: `@sentry/react-native`, same project, no tracing, its own gate
  `EXPO_PUBLIC_SENTRY_DSN` in EAS env — #317)

## Deeper docs

Always check these before changing integrations or guessing API shapes:

- [docs/architecture.md](./docs/architecture.md) — system diagram, data model, trial & playback pipelines, route protection model, *why* each decision was made
- [docs/services.md](./docs/services.md) — per-service setup (Clerk / Stripe / Mux / Neon / Vercel) and required env vars
- [docs/operations.md](./docs/operations.md) — pnpm scripts, migrations, deploy commands, end-to-end test recipes
- [docs/gotchas.md](./docs/gotchas.md) — **read this before touching webhooks or Mux** — version-specific traps for Next 16, Clerk 7, Stripe SDK 23 (API 2024+), Mux 15, Vercel Blob, shadcn/Base UI, Drizzle 0.45, tsx scripts

`PROJECT.md` is the original product spec — useful for build phases and product intent. Where it conflicts with this file or `docs/`, the latter wins.

## How we work

The development process itself is a playbook in [docs/mega-process/](./docs/mega-process/)
(stages 01–10). It is being rolled out stage by stage; every stage is tracked as
an issue on the board. Stages 01–08 and 10 are in force; **09 (load testing)
is not rolled out yet**. Stage 10 (privacy/GDPR) landed 2026-09-06 as the
`/gdpr` skill — a prerequisite for mobile push notifications (#98); its "legal
frame" section is a DRAFT pending a lawyer's review. What is already in force:

### Core rules

- **Scope = the task at hand.** Build what the spec asks for, not what a future
  stage might want. No "while I'm here" features.
- **Privacy.** User data (texts, content, profiles, emails) NEVER reaches logs,
  the error tracker, or analytics events — only ids, statuses, durations. This
  is the rule behind the hashed-IP and no-raw-PII patterns already in `lib/`.
  It is no longer only a promise: **the log audit** (`lib/log-audit.test.ts`)
  seeds recognisable user text — an address, a name, a password-bearing
  connection string — into the paths that report failures and fails if any of
  it comes out the other end; the Sentry scrubbers it exercises live in
  `lib/observability.ts` with their own suite. The audit is meant to GROW: a
  new server path that logs, or a new field on the error payload, gets a case
  there in the SAME PR. The one path that legitimately reads a person's whole
  record is the art. 15/20 export (`pnpm export-user-data`, runbook
  `docs/runbooks/gdpr-requests.md`): it goes to a `0600` file on the
  operator's machine, never to stdout — the script prints counts and ids
  only, and the audit pins that too. Its erasure twin (`pnpm erase-user
  <id> [--apply]`, runbook §4 — dry-run by default, `--apply` runs the
  webhook's own `eraseUser`) prints ids, counts and statuses only; the
  audit pins that, and that a PostHog refusal body is never echoed.
- **Personal data changes run through `/gdpr`.** Any PR that touches personal
  data — a new field / table / cache key holding user data, a new external
  service or SDK that sees it, a change to what emails, pushes, analytics
  events or (should one ever appear) LLM prompts carry, a new log/capture/track
  call — runs the «new feature → obligations» checklist in
  `.claude/skills/gdpr/SKILL.md` and updates the data map
  (`.claude/skills/gdpr/references/data-map.md`) and the processor table
  (`references/processors.md`) in the SAME PR. A new processor also gets a
  `docs/registry.md` row until its DPA status is confirmed. Every spec ends
  with a `GDPR: …` line before it can be `spec:ready` (`/spec`), and `/review`
  checks the «Данные» item as a live gate. Erasure and retention gaps are
  issues on the board (#161–#165), never silent fixes or silent omissions.
- **Incidents start in the tracker, not in someone's memory.** A spike of
  errors in Sentry, a red nightly workflow, a 5xx spotted by hand → an issue
  first (`gh issue create` with `type:bug` + `domain:*` + priority by impact,
  then `tools/claude/board_status.sh <N> …`), and only then the fix. Same
  philosophy as the registry, and the same failure it prevents: during the
  2026-08-04 incident five PRs were opened with no issue behind them, so the
  work existed and the board did not know about it.
- **Minimal code.** No speculative abstractions, no layers for a second
  implementation that does not exist. Edits are surgical: change what the task
  needs, leave the rest alone.
- **Loose ends are tracked, not remembered.** Any stub, placeholder, or
  deliberately deferred piece gets a row in [docs/registry.md](./docs/registry.md)
  in the SAME PR that introduces it.
- **Process docs are LIVE documents.** Changed the process, the infrastructure,
  or a threshold → update the corresponding skill in `.claude/skills/` in the
  SAME PR. A stale map is worse than no map.
- **Architectural decisions** with lasting consequences get an ADR — see
  [docs/adr/README.md](./docs/adr/README.md).

### Commands

Web / server (pnpm, repo root):

```
pnpm lint          # eslint (mobile/ is excluded — it has its own toolchain)
pnpm typecheck     # tsc --noEmit
pnpm build         # next build
pnpm test          # vitest run — ALL THREE projects: unit (node) + mobile
                   #   (the Expo app's components on react-native-web, node)
                   #   + Lab stories in a real Chromium with screenshot
                   #   goldens. Not a quick loop
pnpm test:unit     # the fast node-only suite (unit + mobile) — right for 90%
                   #   of edits; the mobile project needs `cd mobile && npm ci`
pnpm test:stories  # Lab stories in Chromium only
pnpm test:watch    # vitest in watch mode, while writing tests
pnpm test:coverage # vitest run --coverage — what CI measures the ratchet against
pnpm test:locale   # just the locale/URL suites (kept: referenced by docs + plans)
                   # `pnpm typecheck` failing on .next/dev/types/validator.ts
                   # means a stale .next from another branch — `rm -rf .next`.
pnpm db:generate   # drizzle-kit generate — new migration from schema changes
pnpm db:migrate    # apply migrations — .env.local points at PROD; pass
                   #   DATABASE_URL=<staging> explicitly (NEVER db:push)
```

Mobile (npm, `mobile/` — deliberately outside the pnpm workspace):

```
cd mobile && npx expo start
cd mobile && npm run typecheck   # tsc --noEmit, the app's own TS ~5.9 — `pnpm
                                 #   typecheck` excludes mobile/; CI runs this (#307)
# `npm run lint` in mobile/ does NOT work today: `expo lint` dies with "all
# files are ignored" — the app has no flat-config of its own and the root
# config ignores mobile/**. Tracked in docs/registry.md; needs the owner's
# go-ahead for eslint-config-expo (a new dependency) — asked in PR #96's thread.
```

### The closed PR loop

`"Делай #N"` is a self-sufficient command. Nobody relays messages between the
owner and an agent, and nobody chases an agent for status.

1. `gh issue view N` — work only on `spec:ready`. No spec → stop, comment in the
   issue, ask for one. Do not invent the spec yourself.
2. `tools/claude/board_status.sh N progress` — **immediately**, before writing
   code. A task in flight that is not visible on the board does not exist.
3. Branch from `origin/main`: `git fetch && git checkout -b feat/<slug> origin/main`.
4. Build the whole vertical the spec asks for (server + UI, or app + API) in ONE
   PR. A half-vertical is not reviewable.
5. Open a PR with `Closes #N`.

**The PR body is the agent's only channel to the reviewer.** The reviewer does
not see the agent's session, and a report in the owner's chat is not a
substitute. It must contain: what was done and why · how it was verified
(commands, runs, devices) · the acceptance criteria answered **point by point** ·
what was deliberately deferred, with the matching rows in `docs/registry.md`.

**The reverse channel is the PR thread, not the issue.** An agent reads its
issue once, when it picks the task up; anything written there afterwards is
never seen. This is a mistake that has cost real downtime — an owner's decision
sat unread in an issue while the work stood still.

**Babysitting your own PR is mandatory.** Arm the watcher with the **Monitor**
tool: `command='bash tools/claude/pr_babysit.sh'`, `persistent: true` — never
via `Bash run_in_background` and never with `&`, because a process outside the
harness cannot wake the session. Then react to what it reports: red CI → fix ·
review comment → fix, push immediately, and answer in the thread · conflict or
`behind` → `git fetch && git merge origin/main` + push · `MERGED` → the cleanup
ritual. A deliberate pause (waiting on the owner) is declared by creating
`.claude/babysit-paused`; the Stop hook blocks ending a turn on an open PR with
a dead watcher.

**Only the main session merges.** An agent never merges its own PR, and
auto-merge is armed by the main session only, only after review.

### Skills, watchers and worktree mechanics

- Skills in `.claude/skills/`: `/duty` (the main session's start-of-day ritual
  — run BOTH queue watchers as Bash `run_in_background` tasks with
  `timeout: 7200000`: `tools/claude/pr_watcher.sh` and `issue_watcher.sh`;
  each exits on its first event and is restarted after handling it; the
  `timeout` IS a background task's lifetime, capped by the harness at ~2 h,
  and at the cap it asks NOT to restart — so while work is in flight a reaped
  watcher is restarted, and when idle the session drops the flag
  `.claude/watchers-paused` instead (the guard then stays silent; remove it
  and restart both when work resumes — #396, #400, #404) — not Monitor, whose 30-minute expiry woke it four times an hour, #368;
  autopilot dispatch; cleanup), `/spec`, `/release`,
  `/devops`, `/review`, `/gdpr` (privacy checklist + `references/data-map.md`
  + `references/processors.md` — stage 10). They are LIVE documents — change
  the process, update the skill in the same PR.
- `tools/claude/` beyond `board_status.sh` and `pr_babysit.sh`:
  `pr_watcher.sh` + `issue_watcher.sh` (queue watchers), `watcher_guard.sh` +
  `babysit_guard.sh` (Stop hooks), `wt_janitor.py`, `link_shared_memory.py`,
  `board.env` (public board IDs, committed on purpose so scripts work inside
  a bare worktree).
- Worktrees: the committed `.claude/settings.json` sets `"worktree":
  {"baseRef": "fresh"}` — every agent worktree starts from a freshly fetched
  `origin/main` under `.claude/worktrees/`. `.claude/settings.local.json` is
  gitignored ON PURPOSE: it holds the main session's own hooks, which a worker
  agent must not inherit — do not copy it into a worktree.
- The project memory is a **symlink to one shared store**
  (`link_shared_memory.py` → `~/.claude/projects/<key>/memory`), physically
  one file set for all sessions — hence "writes are small and additive"; a
  wholesale rewrite clobbers another session's notes.

### Parallel instances (git worktrees)

- One branch = one PR. A new branch always starts from a freshly fetched
  `origin/main`.
- After a merge, never commit to that same branch again — the squash "burned"
  it. New work = new branch from `origin/main`.
- A conflict with `main` is resolved by whoever arrives second, in their own
  copy. Generated files are never merged by hand — they are regenerated.
- **Hot shared points are edited by one instance at a time** — in this repo:
  `lib/i18n/dictionaries.ts` AND `lib/i18n/admin-dictionaries.ts` (both
  locales in one file each); `vitest.config.mts` (the coverage ratchet moves
  in almost EVERY PR — two parallel raises always collide; the second
  recomputes from a fresh `origin/main`, never keeps "its own" numbers);
  `docs/registry.md` (every PR with a deferred tail writes there — the
  conflict is trivial but constant); `package.json` + `pnpm-lock.yaml` (the
  lock is never merged by hand — regenerate with `pnpm install`);
  `db/schema/*` plus `drizzle/` (two agents each running `pnpm db:generate`
  produce colliding migration numbers — coordinate, or the second
  regenerates); `.claude/skills/*`; and CLAUDE.md itself. `app/globals.css`
  changes rarely but stays coordinated — the tokens are shared.
- Never touch another instance's worktree.
- **A bare worktree has no gitignored files**: no `node_modules`, no
  `.env.local`, no `mobile/node_modules`. Copy them from the main checkout
  (the main checkout, `~/dev/matio`), then `pnpm install`, and `cd mobile &&
  npm ci` — without it the `mobile` vitest project fails the whole `pnpm
  test:unit` with `[TSCONFIG_ERROR] Failed to load tsconfig
  'expo/tsconfig.base'`. Do not invent env values, and do not commit them.
- **`.env.local` carries LIVE PRODUCTION credentials.** `DATABASE_URL` is the
  production Neon pooler, next to `sk_live_…`, `pk_live_…` and live Blob / Mux
  / Resend / PostHog tokens. So, in the main checkout and in every worktree: a
  bare `pnpm db:migrate` or `pnpm db:studio` talks to **production**.
  Migrations always run with an explicit host — `DATABASE_URL=<staging branch>
  pnpm db:migrate` first, production only after (order in the `/devops`
  skill); any ad-hoc `tsx` script or seeder is assumed to point at prod until
  proven otherwise.
- Do not run two heavy builds (Next + Expo) in two worktrees at once — they
  share one machine.
- **Two concurrent `pnpm install`/builds corrupt the shared pnpm store**: the
  symptom is a random "bad package.json / MODULE_NOT_FOUND" in an unrelated
  package. Cure: `pnpm install --force`. (A different failure from the
  heavy-builds rule above — that one is about machine load.)
- **Ports**: `pnpm dev` takes :3000, `pnpm lab` takes :6006 — one session at a
  time, or pass an explicit port. :3000 on this machine is sometimes held by
  an unrelated project; `pnpm dev` then silently takes :3001 — read the port
  from the dev log, never assume.
- **Required checks & merge order**: ruleset `protect-main` requires `web
  (lint · types · tests)` and `Vercel – matio` with the branch UP TO DATE with
  main (`Vercel – matio-staging` and `Vercel Preview Comments` appear on PRs
  but are not required). Practical consequence: two PRs never merge
  simultaneously — the second merges `origin/main` and waits for a recount;
  arming `--auto` merge queues this automatically.
- Writes to the shared memory are small and additive.

### Routine on autopilot (the `auto` label)

The main session does not only dispatch work — it executes routine itself, with
sub-agents (Agent tool, `isolation: "worktree"`), one worktree each.

- **What qualifies**: `type:bug` and `type:debt` with **no new or changed
  visible UI**. Never on autopilot: anything visible, product decisions, paid
  actions, tearing down environments or data, and the Release PR. `p1` is
  allowed but the owner is told the moment it starts, not in a digest.
- **Who labels**: the main session at triage; a worker agent may label a bug it
  files in passing when the routine nature is obvious. **Doubt = no label** — an
  unlabelled task simply waits for a human decision, which costs nothing.
- **Slot cap: 2 concurrent.** Slots are not remembered, they are computed from
  the board (`auto` ∧ In progress). A slot is filled only by a task whose files
  and modules do not overlap the active ones. Overlapping *logic* blocks;
  purely additive neighbours (new independent config keys, new locale strings,
  new registry rows) do not — the second one merges `origin/main` and the
  conflict is trivial. Reading the rule too strictly keeps slots empty for
  nothing.
- **The sub-agent's prompt** says: work to the spec, open a PR with `Closes #N`,
  **do not babysit** (the pipeline belongs to the main session), and here are
  the bare-worktree traps (no gitignored files — copy `.env.local` from the main
  checkout, run `pnpm install`).
- **A silent sub-agent is a stuck sub-agent.** No PR and no questions for a long
  stretch usually means it stopped at a fork and is waiting. Ping it with
  SendMessage rather than waiting.
- **Review comments go to the same sub-agent** via SendMessage — its context is
  alive. A fresh agent would have to rediscover everything.
- **Cleanup**: `python3 tools/claude/wt_janitor.py` (dry-run) / `--yes`. It
  deletes a worktree only when it is provably safe: clean copy, a merged PR for
  the branch, and the branch tip inside that PR. Note the subtlety it exists
  for: a squash merge gives the merged commit a **new** SHA, so "is the tip an
  ancestor of main" is always false — the janitor compares against
  `refs/pull/<n>/head` instead.

**Every piece of work is an issue — including emergency fixes.** During the
2026-08-04 incident five PRs were opened with no issue behind them; the work
existed, the board did not know about it. On autopilot that pattern turns into
invisible fleets of sub-agents. File the issue first, even when the fix is
urgent — it costs one command.

### Releases and commit conventions

- **Commit messages are the changelog.** `fix:` → patch, `feat:` → minor,
  `feat!:` / `BREAKING CHANGE:` → major, `docs:` shows up in the changelog,
  `chore:`/`ci:`/`test:` stay hidden. Below 1.0.0 a `feat:` bumps the minor,
  never the major.
- **release-please** keeps a single open Release PR with the accumulated
  changelog and version bump. Nobody commits into its branch, and auto-merge is
  never armed on it. Merging it is a release: tag **`matio-vX.Y.Z`** (the component prefix lands in the tag; `/api/healthz` reports the bare `X.Y.Z`) + GitHub Release —
  and it happens only on the owner's explicit `"релизь"`. Ritual: the
  `/release` skill.
- **Merging to `main` deploys staging, not production.** Staging is the
  training ground: its own Neon branch, its own keys, seeded data, no live
  viewers. Production (`matio.tv`) is deployed by exactly one path — publishing
  a GitHub Release fires `.github/workflows/deploy-production.yml`, whose job is
  bound to the **`release-production`** GitHub Environment and therefore
  **stands and waits for the owner to press approve**. It is `release-production`
  on purpose, NOT `production`: the `Production`/`Preview` environments in this
  repo belong to the Vercel integration, and GitHub environment names are unique
  case-insensitively — an approval rule hung on `production` lands in someone
  else's record. "Релизь" is no longer just a version bump;
  it is the only door into production. Vercel still builds every PR as a
  preview, and a preview still has no database — green proves the build, nothing
  more.
  **Migrations go to staging first**: `pnpm db:migrate` against the staging
  branch → check it there → only then production. Order and the emergency
  manual deploy path live in the `/devops` skill.
  The two-step model has been in force since 2026-08-12: merging to `main`
  deploys staging; production is deployed only by a published Release, through
  `deploy-production.yml`, after the owner approves. Issue #40 (second Vercel
  project, staging Neon branch, `production` branch, `VERCEL_*` secrets) is
  closed — nothing about this is transitional any more (five gated releases
  shipped this way, v0.3.0 … v0.7.0).
- **`/api/healthz`** answers what is actually live: `curl -s
  https://matio.tv/api/healthz | jq` returns status, version (from
  `package.json`, bumped by release-please), the commit and the environment.
  The release workflow polls it after deploying and fails loudly when the live
  version does not match the released tag — "released but not actually live" is
  the failure this endpoint exists to catch.
- **Infrastructure is a live document too**: changed hosting, a vendor, CI, the
  database or a domain → update the `/devops` skill in the SAME PR. A stale
  infra map is read during an incident, which is exactly when being wrong costs
  the most.

### Data: migrations and backups

- **Migrations are expand-contract, always.** No DDL that breaks the previous
  version of the code ships in the same release as that code. It is two
  releases: *expand* — the new column is nullable or has a default and the code
  writes both shapes; *contract* — the old shape is dropped, and only once the
  expand deploy is READY. This is not theory in this repo: a `DROP COLUMN` that
  travelled with its own code cost three minutes of production downtime on
  2026-06-04, because Drizzle bakes the full column list into the build and a
  `SELECT` over the vanished column throws. Adding is the mirror image —
  migrate first, deploy second; dropping is migrate LAST.
- **An index on a table that can grow states its trade-off in the migration.**
  A plain `CREATE INDEX` holds a write lock for the entire build;
  `CONCURRENTLY` does not, but cannot run inside a transaction (its own
  migration file) and can leave an INVALID index behind if it fails. Either
  choice is defensible; an unexplained choice is not — the reason goes in a
  comment in the `.sql`.
- **Mutations are idempotent.** A client retry — double tap, lost response,
  webhook redelivery, a user reloading the success page — must never produce a
  second row. Reuse the patterns already in the codebase instead of inventing
  one: claim the vendor's event id before processing (`stripe_events.event_id`),
  a natural unique key plus `ON CONFLICT DO UPDATE` (`show_reminders
  (show_id, email)`, `watch_progress (user_id, episode_id)`), a partial unique
  index for "at most one active" (`subscriptions … WHERE status IN (…)`), a
  deterministic Stripe idempotency key where the params cannot drift
  (`customers.create` → `customer:<userId>`), **an expire-sweep where they
  can** — BOTH checkout flows create their session with NO key and then
  expire the buyer's other open session(s): the signed-in one by
  `checkout.sessions.list({customer})` (`createSoleOpenSession`, #217), the
  guest one by the id remembered under the claim cookie's HMAC in
  `guest_checkout_sessions` (`claimSoleGuestSession`, #224 — one `INSERT …
  ON CONFLICT DO UPDATE … RETURNING old.session_id`, so two parallel claims
  can never both read "nothing to expire"); a replayed key would hand back
  the cached body of a session the sweep has since killed — and a
  claim-stamp under `FOR UPDATE SKIP LOCKED` for batch
  dispatch (`show_reminders.notified_at`). A new write path must be able to
  answer, in one sentence, what makes running it twice safe.
- **Backups are real, and the restore probe is what makes them real.**
  `db-backup` (daily, 03:40 UTC) dumps production with the Postgres 18 client,
  encrypts it with age and uploads it as a **private** Vercel Blob object;
  `db-restore-check` (monthly) restores the newest dump into a clean Postgres 18
  and runs smoke queries. Vercel Blob has no S3-style lifecycle rules, so the
  35-day retention is executed by the script itself (`infra/backup/blob.ts
  prune`) — never delete that step. The private age key exists in exactly two
  places, the owner's password manager and the `BACKUP_AGE_SECRET_KEY` secret;
  lose both and every dump is scrap. Restoring by hand:
  [docs/runbooks/db-restore.md](./docs/runbooks/db-restore.md). Neon's PITR
  stays as the fast "oops, deleted the wrong rows" layer, not as the backup —
  and its window is **6 hours** (`history_retention_seconds: 21600` — still
  the value after the project moved to the paid **Launch** plan on
  2026-09-17; the plan allows more, raising it is an owner decision with a
  storage price): shorter than the gap between daily dumps, so an incident
  noticed in the morning is already past PITR. The move to Launch was forced:
  the free plan's monthly compute quota ran out and production answered 500
  for 3h20m (#257) — on Launch there is no quota to run out, there is a bill. `db-restore-check` has run on schedule from
  2026-09-01; before that its only run was a manual `workflow_dispatch`
  (2026-08-06). `db-backup` runs daily and green; its start drifts hours off
  the nominal 03:40 UTC — normal Actions queueing.
- **Data retention is a daily cron, and the windows are `/privacy`'s, not
  ours (2026-09-07, #162).** `lib/retention.ts` holds the policies as data —
  table, indexed column, window, and the §6 sentence the window is copied
  from (`trial_sessions` 30 days for anonymous rows; `visitors` → cascaded
  `visitor_days` and `watch_days` 25 months; sent `show_reminders` 30 days
  after `notified_at`; `idea_submissions` 24 months after `created_at`, no
  exception for "selected" ideas — #297; `job_applications` 6 months after
  `created_at`, #376) — and `runRetention()` executes them as
  `DELETE … WHERE key IN (SELECT key … LIMIT 1000)` batches (≤50 per table,
  40s budget, a failing table is named and the rest still run). Vercel Cron
  hits `/api/cron/retention` at 04:10 UTC (after the 03:40 backup) with
  `Bearer CRON_SECRET`; no secret = 401 for everyone and nothing deleted.
  What it never touches: `users` / `subscriptions` / `watch_progress` (they
  live with the account and go through the Clerk `user.deleted` cascade),
  `stripe_events` (ids only — its window is a separate owner decision,
  registry), `watch_segments` (aggregates). A new table with personal data
  adds a policy here — or says in the data map why it lives with the
  account; where the promise and engineering taste disagree, the promise
  wins, because it is what the viewer was told. The policy list is pinned
  by `lib/retention.test.ts`; the run's logging is under the log audit.

### Observability

- **Sentry is DSN-optional by construction.** `NEXT_PUBLIC_SENTRY_DSN` unset =
  no `Sentry.init` on any runtime, no `withSentryConfig` wrapper around
  `next.config.ts`, and not one byte of the browser SDK downloaded — the same
  degradation contract as `RESEND_API_KEY`. The Expo app has its own DSN-gated
  init with the same scrubbing hooks via `sentryAppPrivacyOptions()` — NOT
  `sentryPrivacyOptions()`: @sentry/react-native 8 runs on JS SDK 10, where a
  `dataCollection` overrides `sendDefaultPii: false` and every category left
  out of it falls back to "collect" (#390) — `mobile/src/observability.ts`,
  `EXPO_PUBLIC_SENTRY_DSN` in EAS env, the SDK `require`d only with a DSN (#317). `NEXT_PUBLIC_*` is inlined at
  **build** time (the server bundle too), so the variable has to land in Vercel
  *before* the deploy that should report.
- **The privacy configuration is the whole point of wiring it by hand.** No
  Session Replay, no feedback widget (the wizard adds both — they record the
  viewer's screen and collect an address), on the web (SDK 11 — #390) a
  `dataCollection` with every category off plus `traceLifecycle: "static"`
  (streamed spans would skip `beforeSendTransaction`) and
  `includeLocalVariables: false`, in the app (RN SDK 8, JS core 10)
  `sendDefaultPii: false` + `enableLogs: false`, and `beforeSend` /
  `beforeSendTransaction` / `beforeSendSpan` (behind `withStaticSpan` — the
  only hook that sees a span sent on its own, #394) / `beforeBreadcrumb` that
  strip query strings and URL credentials (span descriptions, `lcp.url` and
  `contexts.nextjs.request_path` too), delete cookies / request bodies /
  parsed query params, cut headers to an allowlist, reduce the user to an id,
  redact email-shaped strings, and drop console breadcrumbs wholesale. The
  browser's INP measurement is OFF (its selector-named span lands in the
  envelope header, beyond every hook — #394). All of it in
  `lib/observability.ts`, one contract shared by the Node, edge and browser
  configs — change it and prove it with a test.
- **`environment` and `release` are the same answers `/api/healthz` gives**
  (`resolveStage` / `resolveRelease`): `APP_ENV` → `VERCEL_ENV` →
  `development`, and `APP_VERSION` — the version release-please stamps on the
  tag. The browser can only read `NEXT_PUBLIC_*`, so staging needs its own
  `NEXT_PUBLIC_APP_ENV=staging` (it has one) or browser events from the bench
  report as production.
- **`/api/healthz` is liveness, `/api/readyz` is readiness.** healthz stays
  deliberately DB-free (an uptime ping must not become load, and a slow
  database must not read as an outage); readyz runs `select 1` against Neon
  with a 2s ceiling and answers **503** with a reason code (`timeout` /
  `unavailable` / `not_configured`) and nothing else — no connection strings,
  no driver messages. **A green readyz does not prove the service is
  serving**: connection-pool exhaustion is sudden, total, and invisible to a
  probe that opens its own cheap query. **healthz lives outside `proxy.ts`'s
  matcher (#419)** — no Clerk middleware (it throws on every request
  without its keys, as on every Vercel preview), no staging lock — so it
  may not call `auth()`, and the release smoke proves the middleware
  through `/api/v1/config` instead. **readyz stays INSIDE the matcher on
  purpose**: the production uptime monitor (Sentry Uptime, every 10 min)
  polls it, and its walk through `proxy.ts` is what lets the monitor see a
  middleware outage between releases, not only a database one — never
  exclude it (`proxy.test.ts` pins both).
- Ops details, the staging/production specifics and the incident ritual live in
  the `/devops` skill → «Наблюдаемость»; per-service setup in
  [docs/services.md](./docs/services.md).

### Tests and coverage

- **Runner: Vitest** (`vitest.config.mts`). Default environment is `node`; a
  component test opts into jsdom with `/** @vitest-environment jsdom */` at the
  top of the file. `mobile/` keeps its own toolchain and stays out of coverage,
  lint and `tsc` here — but its tests run: the `mobile` vitest project (#247)
  aliases `react-native` to the app's own `react-native-web` and `@/` to
  `mobile/src`, so a screen renders to a string through `react-dom/server`
  (`mobile/src/components/sign-in-form.test.tsx` is the pattern: native
  modules `vi.mock()`ed, the component tree real). `mobile/**` stays out of
  coverage, so diff-cover does not count mobile code («No lines with coverage
  information») — the guarantee there is the test itself, not a percentage.
  It resolves packages from
  `mobile/node_modules` — `cd mobile && npm ci` first, CI does the same.
- **The ratchet: thresholds only ever go up.** Raised coverage in a PR? Raise
  the numbers in `vitest.config.mts` in the SAME PR. Lowering a threshold is a
  review blocker, not a negotiation.
- **diff-cover ≥85% on changed lines** (CI, `pull_request` only). This is the
  gate that actually bites: the overall percentage climbs slowly, but new
  untested code stops entering the project.
- **A test must assert behaviour** — a result, a state, an error. A test that
  merely executes lines to move a percentage is defective work and a reason to
  send a PR back. Never weaken an existing assertion to make a suite pass.
- **Untestable glue goes into `coverage.exclude` with a justification comment**,
  not into a theatrical test. The current exclusions (drizzle output, one-shot
  ops scripts, the Expo app) are documented in the config.
- **Fake secrets in tests must look fake** (`sk-test-…`, `dummy`, `invalid`) —
  otherwise the nightly gitleaks scan flags them and the finding costs a real
  investigation.
- CI runs lint → types → tests + coverage → diff-cover. The `next build` check
  is deliberately left to Vercel's own preview deployment; we do not pay twice
  for the same build.

### UI

- **Everything visual goes through tokens.** Colours, type and spacing come
  from `app/globals.css` (`@theme`) and the core components — never from a
  literal in a feature. `tools/qa/no-magic-styles.sh` runs in CI and fails with
  the file and line; run it locally with `pnpm qa:styles`. A shade that does
  not exist yet is added to `@theme` **and** to the token sheet in
  `lab/tokens.stories.tsx` in the same PR. Since #31 the gate catches four
  layers in `components/site`, `components/watch`, `components/ideas`,
  `components/careers`, `app/(public)`, `app/watch`: colour literals in arbitrary Tailwind values (`bg-[#…]`);
  colour in props (`color="#…"`, `fill=`, `stroke=`, incl. `color={cond ?
  "#…" : …}`) — an `Icon` inherits `currentColor`, the parent's text token or
  a `className="text-gold"` on the icon decides; **any** `shadow-[…]` — the
  eight `--shadow-*` tokens in `@theme` (`shadow-cta`, `shadow-play`,
  `shadow-card`, `shadow-poster`, `shadow-popup`, `shadow-hover-card`,
  `shadow-sheet`, `shadow-dialog`, named by role because the values did not
  collapse without moving a pixel) are the only shadows a feature may use;
  and gradients with a colour literal in inline styles — those are constants
  in `lib/design.ts` next to `TONE_GRADIENT` (`HERO_SCRIM_BOTTOM/SIDE`,
  `SHOW_HERO_SCRIM`, `WALL_SCRIM`, `GOLD_GLOW`, `BURGUNDY_GLOW`, `OG_*`).
  The token sheet's `Shadows` / `Gradients` stories pin every token to the
  literal it replaced (computed `box-shadow` / string equality) — a token that
  drifts fails there by name, before any golden. The admin panel's three
  status colours are tokens too (#512): `--color-admin-green` /
  `--color-admin-amber` / `--color-admin-red`, admin-only by convention (the
  public site has no status colours), pinned the same way by the sheet's
  `AdminStatusColors` story — kept out of the `Colors` golden on purpose.
  The gate does not scan `components/admin` (its SVG charts build palettes);
  what holds there is the "Admin UI contract" rule.
- **Lab-first.** A new or changed visible element appears in the UI Lab
  **first**, in **at least five genuinely different** variants — five variants,
  not one variant five times, and not a pixel copy of a reference. The owner
  looks at them live on a device and picks one; only then does it land in the
  product code, with the chosen values written into tokens and into the task's
  spec. Iterating on UI inside the main codebase is how three rounds of review
  get spent on something a one-minute look would have settled.
- **Run the Lab**: `pnpm lab` (Storybook on :6006). Stories live next to their
  components (`components/**/*.stories.tsx`); the gallery's own pages — the
  token sheet, variant boards — live in `lab/`.
- **Stories are tests.** Every story runs in real Chromium under
  `pnpm test:stories`: it must render without throwing and its play function
  must pass. A component without a story is a component nobody can look at.
- **Goldens are decisions, not chores.** The gallery boards (variants, tones,
  token sheet) are screenshot-compared. Baselines are per platform and only the
  Linux ones are committed — CI is the arbiter; the first macOS run writes its
  own gitignored `*-darwin.png` and fails those stories once, the second
  passes. When a golden fails, download the CI artifact
  `visual-baselines`, look at the diff, and if the change was intended commit
  the regenerated PNGs in the same PR. Never regenerate until green.
- **The Lab outside vitest (`pnpm lab`, `pnpm lab:build`) runs on a `vitest`
  shim — and the static build checks itself.** `lab/golden.ts` imports
  `expect` from `vitest` (the screenshot matcher exists only in vitest's
  browser mode); in a plain Storybook preview that import throws at module
  load and used to kill every story that imports `golden` — in `storybook
  dev` AND in the static build (#78). So `.storybook/main.ts` aliases the
  bare `vitest` specifier to an inert `tools/lab/test-shim.ts` whenever
  `process.env.VITEST` is unset (the rule is the pure
  `tools/lab/test-shim-alias.ts`, unit-tested — shimming under vitest would
  turn every golden into a vacuous pass, silently); under vitest
  (`pnpm test:stories`, CI) nothing is aliased. `storybook/test` is
  deliberately NOT shimmed: `expect/fn/userEvent/within` work in a plain
  preview, so play functions run for real in `pnpm lab` — only `golden()` is
  a no-op there, which is the truth anyway. A story importing a name the shim
  lacks fails the Vite build loudly («is not exported by») — add the export,
  never widen the shim to `any`. `pnpm lab:build` = `storybook build` +
  `tools/lab/static-smoke.mjs`: serves `storybook-static/` on a free port,
  opens one story per stories file in headless Chromium (the playwright the
  suite already has) and takes the verdict from Storybook's own channel
  (`storyFinished` vs `playFunctionThrewException` / `storyThrewException` /
  …) — a dead preview or a failing play exits 1 instead of the old silent 0.
  Not in CI: nothing consumes the static build yet (registry).

### Task tracker

- Tasks live **only** in GitHub Issues; their status lives **only** on the
  Projects board (https://github.com/users/efymd9/projects/1). Not in chat, not
  in a notebook, not in someone's memory.
- **`gh issue create` does NOT put the issue on the board.** Creating an issue
  is always a pair of commands:

  ```
  gh issue create --title "…" --label "type:bug,domain:web,p2,by:agent-claude"
  tools/claude/board_status.sh <N> backlog     # или tech | spec | progress | review | done
  ```

  Which backlog: `tech` for tech debt and infrastructure that needs no product
  decision, `backlog` (product) for ideas and anything awaiting the owner. In
  doubt — product, so the owner sees it.
- A bug found in passing is never fixed silently: it becomes an issue with
  labels, so it is visible on the board.
- Every issue carries labels: `type:*` + `domain:*` + priority (`p1`/`p2`/`p3`)
  + authorship (`by:claude-code` for the main session, `by:agent-claude` for a
  worker agent). `spec:ready` means the spec is written and the task can be
  picked up; `needs:owner` means it is blocked on the owner personally.
- Specs are written on the owner's `"распиши #N"` command, to the template in
  the `/spec` skill. A spec whose acceptance criteria cannot be checked by a
  command or a number is not a spec.

## Conventions

- All DB access goes through Drizzle. Never write raw SQL except in migrations.
- All payment state changes flow through Stripe webhooks. Never trust client-side
  subscription status.
- All video playback requires a server-issued Mux signed JWT. Never expose
  playback IDs without a token.
- **The quality cap rides in the JWT** (#537). `signMuxPlaybackToken(id, ttl,
  { clip?, quality? })` adds the top-level claim `max_resolution: "1080p"`
  unless `quality === "uhd"`; only the subscriber branch of
  `/api/playback-token` and `/api/v1/playback-token` passes a quality, from
  `activeSubscriptionTier()` → `playbackQualityForTier()` (Premium / Superfan
  → `uhd`, Standard / none → `hd`). Never pass `uhd` anywhere else, never put
  a resolution in the URL, never take the value from input (Mux answers 400 to
  a value it cannot parse — verified live, with the 720p / 1080p behaviour). A
  public playback id is never capped; storyboard / thumbnail tokens carry no
  claim.
- Server actions for mutations, route handlers for webhooks and token issuance.
- shadcn components live in `components/ui/`. Custom components in `components/`.
- Drizzle schemas in `db/schema/*.ts`, one file per logical domain.
- Env vars: Clerk = `CLERK_*`, Stripe = `STRIPE_*` + `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` (client `pk_…` for in-site Embedded Checkout) — the tier prices (#537) are `STRIPE_PRICE_MONTHLY` (= Premium, still the only one the build guard requires), `STRIPE_PRICE_STANDARD` / `STRIPE_PRICE_SUPERFAN` (optional; unset = that tier is not offered; the production paid-mode build FAILS when two of the three hold the same id — `duplicateTierPriceVars`, `next.config.ts`), and `STRIPE_PORTAL_CONFIGURATION` (optional; the API-created portal configuration with plan switching; unset = the default configuration, exactly as before; together with more than one offered tier it also gates "Change plan" on `/subscribe` and the plan-switch sentence on `/support` — `lib/billing-portal-config.ts`), `TIER_GREETINGS_ENABLED` (`=1` only; unset = the greeting perks are not listed on the tier chooser — set it together with the tier price vars at the launch: the 2026-12-11 Terms edition (#555) names the greetings, and delivery is manual — the owner emails each video, no code sends one; facts in `lib/tier-greetings.ts`), Mux = `MUX_*`, Meta = `META_*` / `META_CAPI_ACCESS_TOKEN_{n}` / `NEXT_PUBLIC_META_PIXEL_ID` / `NEXT_PUBLIC_META_PIXEL_IDS`, PostHog = `POSTHOG_*` / `NEXT_PUBLIC_POSTHOG_*`, Google Analytics = `NEXT_PUBLIC_GA_MEASUREMENT_ID` (GA4 `G-…`; blank → off), ChatGPT Ads = `NEXT_PUBLIC_OPENAI_PIXEL_ID` (blank → off), Vercel Blob = `BLOB_READ_WRITE_TOKEN`, Resend = `RESEND_API_KEY` (blank → email off; optional `RESEND_FROM` / `RESEND_REPLY_TO` sender overrides), Sentry = `NEXT_PUBLIC_SENTRY_DSN` (blank → the SDK never initialises; optional `NEXT_PUBLIC_APP_ENV` for the browser's stage marker and `SENTRY_ORG` / `SENTRY_PROJECT` / `SENTRY_AUTH_TOKEN` for build-time source-map upload). Kill-switches (runtime reads, bind-at-deploy): `PAYMENTS_ENABLED` (unset = free mode), `REQUIRE_SIGNUP` (=1 in prod), `PAY_FIRST_CHECKOUT`, `WALLET_EXPRESS_CHECKOUT` (unset = the paywall's in-place Apple/Google Pay button never renders and no `ui_mode:'elements'` session is created). Checkout brakes (read at module load): `GUEST_CHECKOUT_RATELIMIT_PER_HOUR` (default 30, per hashed guest IP) / `AUTH_CHECKOUT_RATELIMIT_PER_HOUR` (default 10, per account — `lib/checkout-rate-limit.ts`, both fail-open). Visit-ledger brake (read at module load): `VISIT_RATELIMIT_PER_HOUR` (default 100 NEW visitors per hashed IP bucket — `lib/visitor.ts`, same counter, fail-open; over it the visit is simply not recorded). Mobile levers (no store release needed): `APP_MIN_SUPPORTED_BUILD` / `APP_LATEST_BUILD` / `APP_SIGNUP_GATE_EPISODES` / `APP_DOWNLOADS_ENABLED` / `APP_CAST_ENABLED` / `APP_SOCIAL_SIGNIN` (`apple`, `google`, `apple,google`; unset = off — #277; Google also needs `EXPO_PUBLIC_CLERK_GOOGLE_{WEB,IOS}_CLIENT_ID` in EAS env at build time) / `APP_FREE_WITH_ACCOUNT` (`=1` only — the app free for any account while the site charges; `lib/api/v1.ts:appPaymentsEnabled()`, #476). Sign in with Apple revocation on «Delete account» (#407): `APPLE_TEAM_ID` / `APPLE_SIGN_IN_KEY_ID` / `APPLE_SIGN_IN_PRIVATE_KEY` (the `.p8`, secret; any unset → the revocation is skipped and deletion works as before — `lib/apple-revoke.ts`, `docs/services.md`). Bench: `STAGING_LOCK_PASSWORD`. Vercel Cron: `CRON_SECRET` (the bearer the platform sends to `/api/cron/retention`; unset → the route answers 401 to everyone and deletes nothing — set it on BOTH projects, `vercel.json` is shared). Backups split across TWO stores — `BACKUP_STORE_ID` in Vercel but `BACKUP_AGE_SECRET_KEY` / `BACKUP_DATABASE_URL` / `BLOB_READ_WRITE_TOKEN` in GitHub-Actions secrets (keys get lost on exactly this gap). Never log secrets.
- Webhook route handlers declare `export const runtime = "nodejs";` (raw body + DB).
- Server-only modules use `import "server-only";` so they can't leak into a client bundle.
- All images go through `next/image`. `images.remotePatterns` in `next.config.ts` allowlists exactly our Blob store's upload folders — `waoyoctqyyvecbhm.public.blob.vercel-storage.com` under `/shows/**` and `/actors/**`, no query string — built from `lib/blob-artwork.ts`, the list the app's `lib/api/image-url.ts` reads too (#306); any other remote src throws at render in dev and is a 400 from `/_next/image` in prod. Signed Mux stills (`muxThumbnailUrl`) are `<Image unoptimized>` — a fresh JWT per render makes every URL new, so the optimizer only paid to transform them — and `image.mux.com` is not a remote pattern. Use `fill` + `sizes` for absolutely-positioned cover images; raw `<img>` is reserved for cases where the Safari < 16.4 `aspect-ratio` quirk requires pinning the img's own intrinsic ratio (see `components/site/poster.tsx`) and for admin-only previews of arbitrary URLs.
- The hero `MuxPlayer` on `/` is `next/dynamic({ ssr: false })` — keep it that way (a static import pulls ~350KB gzipped into every cold home-page visit) — **and keep its `key={muxDataEnabled ? "mux-data-on" : "mux-data-off"}`**: flipping `disable-tracking`/`env-key` on a live element makes @mux/mux-video run `unload(); …then(() => play())` with no `.catch`, and the orphaned play() lands in Sentry as an unhandled AbortError (issue #126, seen in prod 2026-08-24). This is the OPPOSITE rule to the watch player, where a remount kills WebKit's per-element autoplay blessing (`key` forbidden there) — and freezing consent into a mount-time snapshot is forbidden everywhere (the AUDIT.md H2 pre-consent leak). **The watch player is a different library and needs no remount** (#127): `@mux/mux-video-react` renders a bare `<video>`, so a consent flip there never touches the stream. Since 0.31.3 (muxinc/elements#1349, in via #242) the wrapper re-attaches Mux Data itself when `disableCookies` changes — mux-embed `destroy()` on the running monitor, then a fresh `setupMux` with the CURRENT props on a microtask, media and hls.js untouched — so a withdrawal stops beacons on the spot and a grant starts the monitor mid-episode (before 0.31.3 the props were read only at `initialize()`: a grant waited for the next auto-advance / token refresh / manual swap and a withdrawal kept beaconing — which is why `components/watch/player.tsx` still calls `video.mux.destroy()` on withdrawal as the synchronous belt-and-braces) and `clearMarketingCookies` expires `muxData` (the wrapper clears it too, but no longer deletes one at init — by design). Both contracts are pinned by `components/watch/player.test.tsx` against the real wrapper; see [gotchas → Mux](./docs/gotchas.md#mux-sdk-14). **The hero's `onError` reacts to FATAL errors only** (#128): `<mux-player>` forwards every playback-core `error` — recoverable ones included (`detail.fatal === false`, e.g. the "Attempting to reconnect…" MediaError) — and the player's own handler drops the non-fatal ones, so ours does too. A fatal error puts the backdrop back (`videoPlaying` reset) and unmounts the player; the one fatal error we fix ourselves is the 60s preview token running out under the looping teaser (JWT `exp` read client-side — that also covers Safari's native HLS, where playback-core attaches no `NETWORK_TOKEN_EXPIRED` code): the hero fetches `/api/hero-preview-token` (the same featured-show / first-episode / 60s mint the page embeds — `lib/hero-preview.ts`; since #462 every hero token is also CLIPPED to the episode's first `HERO_TEASER_CLIP_SECONDS` (60) by Mux instant clipping — `asset_start_time` / `asset_end_time` claims inside the JWT, which Mux requires for a signed id — so a re-mint never opens the next minute of a paid episode; the watch and app token routes never pass a clip) and remounts with it, at most 20 cycles per page, then rests on the backdrop. Nothing on that path throws or logs — no new Sentry source.

## File structure

```
app/
  (public)/                # Public catalog: /, /shows/[slug]
    about/                 # /about — studio page («About page v3» design):
                           #   4K hero, mission/vision, manifest, values,
                           #   press hand-off; indexed
    press/                 # /press — press room: boilerplate, press-kit ZIP
                           #   (public/press/matio-press-kit.zip, static),
                           #   press contact; indexed
    terms/                 # /terms — legal page (filled; counsel review pending)
    privacy/               # /privacy — privacy policy (filled; counsel review pending)
    cookies/               # /cookies — cookie policy (filled; counsel review pending)
    support/               # /support — the App Store Support URL (#485): who
                           #   runs Matio, maksym@, the email-code help,
                           #   deleting an account (app button / web = Clerk's
                           #   Manage account → Security → Delete account,
                           #   user.deleted since #172; maksym@ fallback),
                           #   cancelling; no price, no purchase link;
                           #   indexed, no ?embed=app
    unsubscribe/           # /unsubscribe — reminder-email opt-out (noindex;
                           #   GET renders a confirm button, the server action
                           #   deletes — never delete on GET, scanners prefetch;
                           #   no third-party tracker loads there — the link's
                           #   query is the address, lib/ad-pixels.ts — and
                           #   proxy.ts answers it `Referrer-Policy:
                           #   strict-origin`, never `no-referrer`: the next
                           #   page's trackers read document.referrer)
    ideas/                 # /ideas — story-idea landing for fans (#297;
                           #   indexed): page.tsx + actions.ts
                           #   (submitIdea — never throws, typed result) —
                           #   see "Story ideas" rule
    careers/               # /careers — two vacancies + one application form
                           #   (#376; indexed): page.tsx + actions.ts
                           #   (submitJobApplication — never throws, typed
                           #   result) — see "Careers" rule
  admin/                   # /admin — admin role required (proxy-gated, DB check)
    layout.tsx             # the shell (#512): tab-title template, sticky
                           #   header with AdminNav, and the root <div>'s
                           #   three contract classes — scheme-dark,
                           #   ph-no-capture, lang (see "Admin UI contract")
    loading.tsx            # AdminPageSkeleton; also at shows/[id] and the
                           #   season page — NEVER under analytics/ or
                           #   careers/ (their filters navigate by search
                           #   params)
    not-found.tsx          # the admin's own 404 (EmptyState + a way back)
    error.tsx              # localized boundary; its button calls `retry`
                           #   (re-fetches the segment), not `reset`
    page.tsx               # /admin — the shows list: ?status= tabs with
                           #   counts, in-page search, whole-row links
    analytics/             # /admin/analytics — the spec'd retention dashboard
                           #   (page.tsx, 7 blocks — see "Analytics dashboard
                           #   v2" rule) in BOTH modes; legacy-dashboard.tsx
                           #   (pre-2026-07-18, MRR/subs) only via
                           #   ?view=legacy in paid mode
    links/                 # /admin/links — tracked-link generator (page +
                           #   actions.ts: createMarketingLink/archive; typed
                           #   error codes, not throw-to-boundary)
    ideas/                 # /admin/ideas — story ideas: list (newest 500,
                           #   no story column, in-page search that never
                           #   reaches a URL) + [id] card with newer/older;
                           #   read + delete only (deleteIdeaSubmission —
                           #   typed result since #512, through
                           #   RecordDeleteForm), no edit (#297)
    careers/               # /admin/careers — job applications: list (newest
                           #   500, ?position= role tabs with counts, in-page
                           #   search, no message column) + [id] card with
                           #   newer/older; read + delete only
                           #   (deleteJobApplication — typed result, #376,
                           #   through RecordDeleteForm since #512, which
                           #   replaced job-application-delete-form.tsx;
                           #   the validated ?position= rides to the card,
                           #   its pager and the post-delete redirect)
    reminder-actions.ts    # sendShowReminders — dispatches the show_reminders
                           #   backlog via Resend (typed state; panel lives on
                           #   the show edit page — see "Episode reminder
                           #   emails" rule)
  api/
    v1/                    # JSON surface for the mobile app (Expo). Native
                           #   twin of the web routes, three deliberate
                           #   differences: POST (not GET) for the token,
                           #   device-UUID header instead of the trial cookie
                           #   (proxy.ts skips /api for cookie minting), and a
                           #   POSITIONAL signup gate that is SOFTER than the
                           #   web's REQUIRE_SIGNUP wall — see the mobile rule
      config/              #   startup call: kill-switches, build floor,
                           #     signupGate, legal URLs. DB-free, never 500s
      catalog/             #   published shows + ready-episode count (CDN-
                           #     cacheable, auth-independent)
      shows/[slug]/        #   one show + ready episodes; playback ids NEVER
                           #     leave here — only signed thumbnail URLs
      playback-token/      #   the app's only Mux JWT mint; enforces the same
                           #     gate /v1/config reports
      progress/            #   POST — the app's watch-progress save; the SAME
                           #     write as the web action (lib/watch-progress.ts),
                           #     Bearer-only (401 anonymous, nothing written);
                           #     a missing users row (23503) is synced once
                           #     and the save retried, else 503. GET
                           #     ?episodeId= — the caller's own resume point
      continue/            #   GET — continue-watching rail; getContinueWatching()
                           #     verbatim + absolute media URLs, Bearer-only;
                           #     branching shows filtered out (linearShowsOnly)
      watch-segments/      #   POST — the app's retention-bucket flush; the SAME
                           #     write as the web action (lib/watch-segments-
                           #     write.ts); Bearer OR device-id, positional gate
      account/delete/      #   POST — «Delete account» (#309): eraseUser inline
                           #     FIRST, then Clerk deleteUser (404 = done) and
                           #     beside it the Apple grant revoked with the
                           #     app's fresh code (#407, lib/apple-revoke.ts),
                           #     then one more look at users (a /v1/progress
                           #     heal in the gap is erased again); Bearer
                           #     header only — a cookie session is 401
    admin/
      upload-image/        # /api/admin/upload-image — Vercel Blob client-upload
                           #   token issuer (admin-gated; poster/hero artwork)
    billing-portal/        # /api/billing-portal — 302 to Stripe Customer Portal
                           #   (`?flow=plan` → plan switch with the tiers
                           #   configuration, STRIPE_PORTAL_CONFIGURATION, #537)
    consent/attribution/   # /api/consent/attribution — POST the banner sends
                           #   after «Accept all» on a page with utm_*/fbclid
                           #   (#513): an empty 204 — proxy.ts writes the
                           #   attribution / _fbc cookies on its way here
    cron/retention/        # /api/cron/retention — Vercel Cron target (daily,
                           #   vercel.json): runs lib/retention.ts; Bearer
                           #   CRON_SECRET only, 401 to all when unset;
                           #   answers counters + table names, nothing else
    email/
      unsubscribe/         # RFC 8058 one-click unsubscribe (POST target of the
                           #   List-Unsubscribe header; GET redirects to the
                           #   /unsubscribe confirm page)
    healthz/               # /api/healthz — liveness + which build is live
                           #   (status/version/commit/environment). NEVER
                           #   touches the database, on purpose
    hero-preview-token/    # /api/hero-preview-token — re-mints the home
                           #   hero's 60s preview JWT for the looping teaser
                           #   (same featured-show rule as the page; #128)
    playback-token/        # /api/playback-token — Mux JWT issuer
    readyz/                # /api/readyz — real readiness: `select 1` against
                           #   Neon, 2s ceiling, 503 + a reason code
                           #   (timeout|unavailable|not_configured). Status
                           #   and duration only, no connection details
    t/                     # /api/t — first-party visit beacon (sendBeacon
                           #   target; consent-EXEMPT audience measurement,
                           #   writes visitors + visitor_days; aid from the
                           #   httpOnly cookie only, never the body)
    webhooks/
      clerk/               # user.created → lib/user-mirror.ts:mirrorClerkUser
                           #   (resolves an address conflict: a holder Clerk
                           #   404s → late eraseUser; a stale address →
                           #   corrected; otherwise reported by ids);
                           #   user.deleted →
                           #   lib/erase-user.ts:eraseUser (art. 17: DELETE
                           #   FROM users + FK cascades + show_reminders and
                           #   idea_submissions by address; idempotent 200);
                           #   before the DELETE:
                           #   cancel_at_period_end on a live Stripe sub
                           #   (best-effort) + EVERY customer id into
                           #   erased_customers — the row's and what
                           #   customers.search finds by address (#223)
                           #   (tombstone — #164); after
                           #   it: the PostHog person + events by Clerk id
                           #   (best-effort, #180). The SAME code as
                           #   `pnpm erase-user <id> --apply`
      mux/                 # video.asset.{created,ready,errored} — dispatch
                           #   only, the logic is lib/episode-asset.ts (#542):
                           #   a replacement of a playable row is recorded /
                           #   promoted / failed there; otherwise ready
                           #   stamps episodes.released_at write-if-null when
                           #   the show is already published (never on a
                           #   replacement), created fills an EMPTY
                           #   mux_asset_id on a row still `processing`;
                           #   503 only when the asset GET that decides "is
                           #   this the replacement?" fails — see "Mux
                           #   re-upload safety"
      stripe/              # checkout.session.completed, customer.subscription.*,
                           #   invoice.{paid,payment_failed} — idempotency via
                           #   stripe_events.event_id claim before processing
                           #   (processed_at + a 10-min lease: duplicate 200,
                           #   in-flight 503, a dead claim taken over — #515);
                           #   subscription.created/updated mirror a FRESH
                           #   retrieve (a late older snapshot never wins)
  subscribe/               # /subscribe — the plan chooser (three tiers, on
                           #   sale since 2026-12-11; a single $25 card where
                           #   only STRIPE_PRICE_MONTHLY is set) or, for a
                           #   member, the status card; CTAs link to /checkout
                           #   (actions.ts:createAuthCheckoutSession — signed-in
                           #   session builder) + guest-actions.ts
                           #   (createGuestCheckoutSession — no-auth pay-first
                           #   builder, PAY_FIRST_CHECKOUT-gated)
  checkout/                # /checkout — in-site Embedded Checkout (Stripe iframe,
                           #   no redirect to checkout.stripe.com). actions.ts:
                           #   createCheckoutSession dispatches auth vs guest;
                           #   checkout-client.tsx mounts <EmbeddedCheckout>. Both
                           #   /subscribe + the paywall route here. Falls back to
                           #   hosted redirect when the publishable key is unset.
  watch/[showSlug]/        # /watch/<slug> — public, trial-aware
  welcome/                 # /welcome — guest-checkout success page (outside the
                           #   /subscribe(.*) auth matcher; verifies session +
                           #   checkout_claim cookie, claims, ticket sign-in)
components/
  ui/                      # shadcn primitives (Base UI under the hood)
  about/                   # /about + /press bodies (about-content, press-
                           #   content, press-contact band) —
                           #   presentational, dict via props, each
                           #   with stories

  admin/                   # admin-specific (video upload widget, image-upload-
                           #   field for poster/hero artwork, status select,
                           #   reminders-panel — episode-reminder send form,
                           #   fork-panel — branch-of select + fork editor +
                           #   live viewer preview on the episode page).
                           #   Since #512 every screen is built from the
                           #   shared parts below — see "Admin UI contract";
                           #   most have stories under "Admin/…"
    ui.tsx                 #   the primitives, UNIVERSAL (no dictionary, copy
                           #     as props): adminButton, AdminPageHeader
                           #     (crumbs), Panel, Field, Badge, EmptyState,
                           #     Spinner, DangerPanelView,
                           #     EpisodeStatusBadgeView + episodeVideoState
    ui-server.tsx          #   server-only async twins that read their own
                           #     labels: DangerPanel, EpisodeStatusBadge
    admin-nav.tsx          #   the section strip; client, because the layout
                           #     is not re-rendered between its children —
                           #     aria-current from useSelectedLayoutSegment
    page-skeleton.tsx      #   what every admin loading.tsx renders
    save-bar.tsx           #   the sticky save bar of the long forms (show,
                           #     actor) + pure saveBarLabel — says "saved"
                           #     only after a save
    typed-action-form.tsx  #   <form> over a typed AdminFormState action;
                           #     `savedLabel` = the "Saved" line (edit forms)
    confirm-delete-button.tsx # the gate of every destructive action: a
                           #     Base UI AlertDialog with a pending state
                           #     that submits the <form> it sits in — not
                           #     window.confirm
    record-delete-form.tsx #   delete of one inbox record (idea /
                           #     application): typed DeleteRecordState, the
                           #     failure inline
    use-unsaved-guard.ts   #   holds a link click that would leave unsaved
                           #     work (+ beforeunload); unsaved-guard.tsx
                           #     asks in the panel's own dialog (show form)
    row-filter.tsx         #   in-page search over the rows ALREADY rendered
                           #     (RowFilter + FilterItem + matchesQuery) —
                           #     no query string, no fetch: the lists hold
                           #     names and addresses
    record-pager.tsx       #   newer / older on an inbox card (ids only)
    section-nav.tsx        #   anchor strip over the show page's panels
    block-error-boundary.tsx # one analytics block that failed: a card with
                           #     `retry`, the other blocks stay standing
    date-range-inputs.tsx  #   custom dates as a local draft, one navigation
                           #     on Apply (both analytics filter bars)
    add-episode-form.tsx   #   new episode: number prefilled, two submits
                           #     (open the new episode / stay and add more)
  site/                    # header, footer, cookie-banner,
                           #   posters, hero, logo, meta-pixel (consent-gated
                           #   loader), view-content-pixel,
                           #   complete-registration-pixel, purchase-pixel
                           #   (ChatGPT Ads subscription_created on the
                           #   Stripe-verified checkout return — paid mode),
                           #   posthog-provider (consent-gated, dynamic import),
                           #   social-icon (filled brand glyphs for the footer
                           #   social row)
  watch/                   # player, paywall, playback-status, overlays
                           #   (series-end-overlay captures reminder emails
                           #   into show_reminders — see "Episode reminder
                           #   emails" rule; fork-choice-overlay — the
                           #   branching prompt, Lab-first variant A, see
                           #   "Branching video" → Player)
  welcome/                 # ticket-sign-in (consumes the Clerk sign-in ticket
                           #   client-side; email-code fallback)
  ideas/                   # the /ideas landing's client form (ideas-landing:
                           #   hero logline, chapters, sticky bar, rail,
                           #   Terms sheet) + stories — NO console.* here
                           #   (PostHog replay records the browser console)
  careers/                 # the /careers page (careers-landing: hero, role
                           #   cards, form, phone bar; careers-faq) + stories
                           #   — NO console.* here either (#376)
db/
  index.ts                 # postgres-js client (prepare: false for pooler)
  schema/                  # one file per domain; re-exported from schema/index.ts
                           #   users, subscriptions (+ `tier`: the
                           #   `subscription_tier` enum standard/premium/
                           #   superfan — what the Stripe PRICE sells, #537;
                           #   NOT NULL DEFAULT 'premium'; written only by
                           #   the mirror), stripe_events, shows,
                           #   seasons, episodes (+ #542: mux_pending_upload_id
                           #   / mux_pending_asset_id — the replacement in
                           #   flight — and mux_resolution_tier, the live
                           #   asset's quality, NULL = not recorded),
                           #   trial_sessions, watch_progress,
                           #   marketing_links (tracked links; partial unique on
                           #   active UTM triple), show_reminders (episode
                           #   reminder emails; unique (show_id, email), locale
                           #   snapshot, notified_at claim stamp),
                           #   visitors + visitor_days (first-party visit
                           #   ledger, aid = matio_aid cookie), watch_days
                           #   (user×day activity), watch_segments (episode×
                           #   day×10s-bucket retention counters),
                           #   erased_customers (art. 17 tombstones: Stripe
                           #   customer ids of erased accounts; no FK on
                           #   purpose, never pruned — the claim path checks
                           #   it before re-creating an account)
                           #   episode_choices (branching-video edges; a
                           #   branch itself is an episodes row with
                           #   branch_of_episode_id — see "Branching video")
                           #   guest_checkout_sessions (#224: HMAC of the
                           #   guest's checkout_claim cookie → the id of
                           #   their last Checkout Session, so the guest
                           #   sweep can expire it by id; self-pruned 24h)
                           #   idea_submissions (#297: story ideas from
                           #   /ideas; no user_id / ip_hash on purpose,
                           #   unique (email, content_hash), 24-month
                           #   retention, erased by address)
                           #   job_applications (#376: /careers applications;
                           #   no user_id / ip_hash / FK, unique (email,
                           #   position, content_hash), 6-month retention,
                           #   erased + exported by address)
drizzle/                   # migrations (sql) + drizzle-kit meta
                           # (schema/ also holds: actors, guest_checkout_attempts)
lib/
  admin.ts                 # getCurrentUser / requireAdmin
  admin-format.ts          # universal + PURE (#512): the ONE formatter of
                           #   the admin panel — formatAdminDateTime / Date /
                           #   Number / Percent / Age in the admin locale
                           #   (dates in UTC, marked), formatClock +
                           #   parseClock (seconds ↔ m:ss)
  admin-shows.ts           # universal + PURE rules of the shows screens:
                           #   the list's ?status= filter and counts, the
                           #   season → episodes tree, nextSeasonNumber, the
                           #   episodes a reminder may announce
  admin-episodes.ts        # universal + PURE rules of the season / episode
                           #   screens, shared by the forms AND the actions:
                           #   isRowNumber (1…9999 — the columns are int4),
                           #   nextEpisodeNumber, episodeNeighbours,
                           #   episodeOnSite, parseIntroMarkers (seconds or
                           #   m:ss, both or neither, end before the
                           #   video's end), looksLikeVideoFile,
                           #   introMarksWithin (marks past the CURRENT
                           #   video's end are hidden at read time — #542),
                           #   replacementState + resolutionLabelKey (the
                           #   replacement badge and the quality badge)
  episode-asset.ts         # server-only, db + Mux injected (#542): which Mux
                           #   asset an episode plays and how that changes —
                           #   every write one conditional UPDATE by primary
                           #   key, each a pure model + Drizzle builder (SQL
                           #   pinned by its test); the webhook's dispatch
                           #   (matchReplacement → applyAssetEvent) and the
                           #   admin actions' settleKnownAsset. See "Mux
                           #   re-upload safety"
  resume-position.ts       # universal + PURE: clampResumeToDuration — a
                           #   resume / restore past the end of a (shorter)
                           #   video lands 5 s before its end (player + GET
                           #   /api/v1/progress, #542)
  admin-neighbours.ts      # newestFirst + neighbourQueries — newer / older
                           #   of an inbox row by (created_at, id), compared
                           #   against a SUBQUERY on the row's own
                           #   created_at (a JS Date drops the microseconds)
  admin-analytics-rules.ts # universal + PURE presentation rules of both
                           #   dashboards: the 2020-01-01 date floor,
                           #   rateCell (under 5 people a rate prints as a
                           #   fraction), deltaModel, niceAxis, country
                           #   names, buildReleasePairs (no branches),
                           #   chart summaries, clerkUserIdOrNull — nothing
                           #   here changes what a metric COUNTS
  artwork-upload.ts        # universal: the image types + 15 MB cap the
                           #   browser checks before an upload — a copy of
                           #   the token route's two constants, which bind
  reminder-dispatch.ts     # universal: REMINDER_BATCH_SIZE (100) ×
                           #   REMINDER_MAX_BATCHES (50) + planReminderSend —
                           #   the send action enforces them, the panel
                           #   quotes them
  link-target-health.ts    # universal + PURE: does a tracked link's
                           #   /watch|/shows target still open (ok /
                           #   unpublished / missing) — /admin/links
  is-uuid.ts               # isUuid — checked on an id from an admin URL
                           #   BEFORE it reaches Postgres (22P02 → the
                           #   masked error page instead of the admin 404)
  test-support/            # NOT shipped, tests only: server-tree.ts calls a
                           #   server page's components in node (expandTree,
                           #   elements, texts) and functionProps() — the
                           #   guard against a server page handing a
                           #   function to a client component;
                           #   fake-episode-db.ts — a postgres-js fake that
                           #   evaluates the SQL lib/episode-asset.ts emits
                           #   against one episodes row (webhook + admin
                           #   action tests, #542)
  user-mirror.ts           # server-only: mirrorClerkUser — the ONE write of
                           #   a Clerk account's users row (#380), shared by
                           #   the user.created webhook and getOrSyncCurrentUser
                           #   (so also the /v1/progress heal); on a
                           #   users_email_unique conflict Clerk alone decides:
                           #   holder 404 → a LATE eraseUser of ANOTHER
                           #   account's row (narrower — see erase-user.ts),
                           #   stale address → corrected, otherwise reported;
                           #   ids and statuses only, never the address
  authorized-parties.ts    # universal + PURE: Clerk `authorizedParties` from
                           #   the env (prod + staging only; previews/local →
                           #   undefined) + the per-request exemption for
                           #   azp-less native Bearer tokens — see "Auth gating"
  free-mode.ts             # paymentsEnabled() — PAYMENTS_ENABLED env kill-
                           #   switch (unset = FREE MODE, see "Free pivot"
                           #   rule). server-only; client components get it
                           #   as a prop, next.config.ts inlines the env read
  checkout-target.ts       # shared show/ep/resume validation for both
                           #   checkout actions (Stripe URL inputs)
  guest-checkout.ts        # claimGuestCheckout (Stripe customer → Clerk user
                           #   → users mirror; idempotent, webhook + /welcome)
                           #   + checkout_claim cookie / guest metadata keys
  guest-checkout-sessions.ts # server-only, db injected: hashClaimToken +
                           #   claimSoleGuestSession — the guest half of the
                           #   one-open-session sweep (#224): one upsert
                           #   RETURNING old.session_id, 24h self-prune
  subscription-mirror.ts   # mirrorSubscription (moved out of the Stripe
                           #   webhook route so /welcome can run the same
                           #   idempotent mirror inline)
  branching.ts             # universal + PURE rules of the branching-video
                           #   graph: resolveNextStep (fork / auto / ending /
                           #   linear by edge-set SIZE), parseForkForm +
                           #   validateForkDraft (admin form, typed codes),
                           #   validateBranchGraph (publish guard DFS) —
                           #   see "Branching video"; the actions only load
                           #   rows and write the result
  catalog.ts               # getPublishedShows() cached via unstable_cache
                           #   (tag 'catalog'); shared by / + /sitemap.xml
  hero-preview.ts          # server-only: pickFeaturedShow + resolveHeroPreview
                           #   (featured show → first ready episode → 60s
                           #   JWT clipped to its first 60s, #462); shared by
                           #   / and /api/hero-preview-token
  cookie-consent.ts        # cookie_consent parse/serialize, banner helpers
                           #   (universal — imported by proxy.ts AND banner)
  slug.ts                  # SLUG_PATTERN/isValidSlug/slugify (RU translit) —
                           #   universal; one charset rule for the admin
                           #   forms' pattern attr + server validation
  db-errors.ts             # isUniqueViolation / isForeignKeyViolation — walk
                           #   e.cause (Drizzle 0.44+ wraps PostgresError;
                           #   .code is NOT on the thrown error). Use these,
                           #   never e.code directly. withRedactedFailure
                           #   (#350): a statement that binds an ADDRESS
                           #   re-throws class + SQLSTATE + constraint
                           #   name only (isUniqueViolation still reads
                           #   it), no text, no cause
  observability.ts         # universal + PURE: resolveStage/resolveRelease
                           #   (shared with /api/healthz) + the Sentry privacy
                           #   contract (scrubbers + sentryPrivacyOptions() for
                           #   the web, sentryAppPrivacyOptions() for the app).
                           #   Reads no env itself — see "Observability"
  mux.ts                   # lazy Mux SDK client
  mux-token.ts             # RS256 JWT signer for signed playback —
                           #   signMuxPlaybackToken(id, ttl, { clip?, quality? }):
                           #   HD cap (`max_resolution`) by default (#537)
  stripe.ts                # lazy Stripe SDK client
  resend.ts                # lazy Resend SDK client + resendConfigured() +
                           #   sender identity (updates@matio.tv; RESEND_FROM /
                           #   RESEND_REPLY_TO overrides)
  reminder-email.ts        # server-only "new episode" email renderer (English) —
                           #   copy lives here, NOT in dictionaries.ts (that
                           #   module ships in the client bundle)
  retention.ts             # server-only data retention: RETENTION_POLICIES
                           #   (table → indexed column → window → the /privacy
                           #   §6 sentence it comes from) + runRetention()
                           #   (batched `key IN (SELECT … LIMIT 1000)` DELETEs,
                           #   per-table failure isolation, counters only) —
                           #   see "Data retention" rule
  email-unsubscribe.ts     # HMAC unsubscribe tokens + URL builders +
                           #   unsubscribeEmail() (deletes ALL rows for the
                           #   address; salt = MUX_SIGNING_KEY_PRIVATE_KEY,
                           #   same reuse as lib/trial.ts ip hashing)
  idea-submission.ts       # universal + PURE rules of the /ideas form
                           #   (limits, IDEA_TERMS_VERSION, normalizeIdeaText,
                           #   ideaTextLength = code points, validateIdeaInput
                           #   in submit order) — shared by the client form
                           #   and submitIdea, so codes cannot drift
  careers.ts               # universal: the open roles in code (VACANCIES —
                           #   ids = the job_position enum, copy, per-role
                           #   form hints; null facts are not drawn) (#376)
  job-application.ts       # universal + PURE rules of the /careers form
                           #   (limits, isHttpLink — http(s) only, handles,
                           #   0–4 profiles, portfolio required per role,
                           #   validateJobApplication in submit order) —
                           #   shared by the form and submitJobApplication
  subscription-access.ts   # hasActiveSubscription() + activeSubscriptionTier()
                           #   (#537 — same row, selects `tier`) + the app's
                           #   import site for ACCESS_GRANTING_STATUSES
  subscription-status.ts   # universal: ACCESS_GRANTING_STATUSES itself —
                           #   moved out so lib/erase-user.ts loads under tsx
  subscription-tiers.ts    # universal + PURE (#537): SUBSCRIPTION_TIERS /
                           #   SubscriptionTier, TIER_SPECS (cents 1499/2500/
                           #   4900 + the env var per tier), tierPriceIds
                           #   (premium keeps a shared id), duplicateTierPriceVars
                           #   (build guard), classifyPrice (env id →
                           #   metadata.plan + metadata.tier → plan-only at
                           #   exactly 2500 = premium → else tier null),
                           #   offeredTiers, resolveCheckoutTier, tierValue,
                           #   playbackQualityForTier. Imported relatively by
                           #   db/schema and next.config.ts — no server-only, no @/
  stripe-tiers-setup.ts    # universal (#537): the logic of `pnpm stripe:tiers`
                           #   — arg parsing, the portal configuration params
                           #   (default's settings copied + plan switching),
                           #   its canonical form for the re-run diff, and
                           #   runTierSetup (refusals before any write, dry run
                           #   by default, a read-only audit); Stripe injected
  trial.ts                 # mintTrialSession, link/convert helpers, IP hashing
  ip-bucket.ts             # universal + PURE: ipBucket(ip) — what every
                           #   per-IP limiter counts per (IPv4 and IPv4-mapped
                           #   by address, IPv6 by /64, zone id dropped,
                           #   garbage/"unknown" as is); hashClientIp hashes
                           #   THIS, never the raw address (#351)
  tracked-links.ts         # universal (client form preview + server action):
                           #   canonicalizeUtmTriple/TargetPath, buildTrackedUrl
                           #   — MUST stay byte-identical to attribution's
                           #   normalizeUtm(Source) or link stats never match
  admin-analytics.ts       # LEGACY dashboard data layer (paid mode only since
                           #   2026-07-18): parseFilters, loadDashboard,
                           #   loadEpisodeFunnels, loadFreeShowDepth,
                           #   loadTrackedLinks. MRR = Σ per-tier active
                           #   count × that tier's list price (TIER_SPECS in
                           #   lib/subscription-tiers.ts, summed in cents,
                           #   #537); MONTHLY_PRICE (= MEMBERSHIP_VALUE, $25;
                           #   a pasted 38 until #512) now feeds only the
                           #   "N active × $25" label; the active / serviced
                           #   snapshots also
                           #   require current_period_end > now, like every
                           #   access gate (liveSubscriptionConds)
  admin-analytics-v2.ts    # spec'd free-mode dashboard data layer:
                           #   parseSpecFilters + loaders for KPIs / pulse
                           #   (rolling WAU, new/returning/lost) / funnel /
                           #   geo / source×geo matrix / content table /
                           #   retention curves / release retention — see
                           #   "Analytics dashboard v2" rule
  analytics-spec-shared.ts # SOURCE_BUCKETS (universal — client filter bar
                           #   must not import the server-only data layer)
                           #   + BLOCK_FILTER_SCOPE / describeFilterScope:
                           #   which filters each block honours, printed in
                           #   its header and pinned by a test (#512)
  visitor.ts               # server-only first-party visit ledger writers:
                           #   recordVisitorDay, stampVisitorWallSeen,
                           #   linkVisitorToUser (visitor→user merge +
                           #   users.country stamp)
  visitor-cookie.ts        # matio_aid constants (universal; middleware-safe)
  watch-segments.ts        # 10s bucket constants (universal; player + action +
                           #   the app via lib/api/types.ts re-export)
  watch-segments-write.ts  # server-only saveWatchSegmentsFor — the ONE
                           #   retention-counter write (timeline bound, dedupe,
                           #   (episode,day,bucket) upsert, anonymous session-
                           #   row proof + positional gate, UPDATE-only
                           #   total_watched credit) behind app/watch/actions.ts
                           #   AND /api/v1/watch-segments; never duplicate it
  watch-progress.ts        # server-only saveWatchProgressForUser — the ONE
                           #   progress write (clamp, GREATEST max_position,
                           #   live completed, watch_days tick, paid-mode
                           #   ownership gate) behind app/watch/actions.ts
                           #   AND /api/v1/progress; never duplicate it
  world-map-grid.ts        # tile-grid world map dataset (ISO2 → col/row/name)
  attribution.ts           # UTM cookie capture + per-funnel-milestone
                           #   persistence + Stripe metadata flatten/unflatten
                           #   (writes gated on cookie consent in proxy.ts)
  meta-pixel-events.ts     # client fbq wrapper (trackPixel/onPixelReady) +
                           #   NEXT_PUBLIC_META_PIXEL_ID
  meta-capi.ts             # server-only Conversions API client (fetch, no SDK;
                           #   SHA-256 PII hashing; best-effort, never throws)
  capi-identity.ts         # server-only _fbp/_fbc/IP/UA capture + Stripe
                           #   metadata round-trip (capi_* keys + capi_consent)
                           #   + CAPI_IDENTITY_SCRUB: the post-Purchase erase
                           #   patch the mirror sends to Stripe (#165)
  mux-data.ts              # server-only Mux Data API client for the admin
                           #   watch-time panel (Basic auth, cached 5m)
  use-marketing-consent.ts # client hook: live cookie_consent.marketing
                           #   (gates Mux Data on the players)
  posthog-events.ts        # client-side PostHog event helpers (curated named
                           #   events: show_viewed, trial_play_started, etc.)
  posthog-server.ts        # server-only posthog-node client (captureImmediate
                           #   for subscribe_succeeded in the Stripe webhook)
  posthog-query.ts         # server-only PostHog HogQL query client (personal
                           #   API key, plain fetch) — feeds the dashboard's
                           #   "Signup funnel" panel; under REQUIRE_SIGNUP the
                           #   anonymous top of funnel exists ONLY in PostHog
  posthog-hogql.ts         # universal + PURE HogQL transport (runHogQL /
                           #   hogTs, no env read) — re-exported by
                           #   posthog-query.ts; split out because the export
                           #   script below cannot import a server-only module
  user-export.ts           # universal + PURE art. 15/20 export assembly:
                           #   the document (9 person-keyed tables, Clerk/
                           #   Stripe/PostHog best-effort → null + notes),
                           #   summarizeExport (counts only), parseExportArgs
  user-export-db.ts        # loadUserExportRows(db, userId) — the 9 reads by
                           #   the keys in the data map (show_reminders by
                           #   user_id OR email, idea_submissions by the
                           #   lowercased account address, visitor_days via
                           #   the visitors found); Drizzle only, db injected
  erase-user.ts            # universal (no server-only — scripts/erase-user.ts
                           #   runs it under tsx): eraseUser(userId, {db,
                           #   getStripe, posthog}) — THE art. 17 erasure the
                           #   Clerk webhook, the script and the app's
                           #   /api/v1/account/delete share, plus a LATE 4th
                           #   caller: lib/user-mirror.ts, on a
                           #   users_email_unique conflict whose holder Clerk
                           #   404s (`addressReassignedAt` = the new
                           #   account's creation: no Stripe address search —
                           #   `skipped_address_reassigned` — and address-
                           #   matched reminders / ideas only from BEFORE that
                           #   moment; the row's own customer id, user_id-
                           #   linked reminders and the rest unchanged) (Stripe
                           #   cancel — of a live row, or, without one, of a
                           #   row stored `canceled` that Stripe still holds
                           #   open (`unpaid`), asked by retrieve → customers.search by address →
                           #   tombstone ALL ids → DELETE reminders → DELETE
                           #   idea_submissions (by address) → DELETE
                           #   users → PostHog person, also when the users
                           #   row was already gone — the retry path);
                           #   previewErasure (the dry run's counts by the
                           #   SAME predicates), parseEraseArgs, stdout
                           #   summaries (ids / counts / statuses only)
  posthog-erase.ts         # universal: erasePosthogPerson(cfg, distinctId) —
                           #   GET persons?distinct_id → DELETE each with
                           #   delete_events=true&delete_recordings=true
                           #   (person + events + session replays — replay
                           #   is ON in the project); 5s, no retries, never
                           #   throws; typed status (deleted / not_found /
                           #   skipped_unconfigured / skipped_forbidden /
                           #   failed); never reads a response body
  apple-revoke.ts          # server-only: revokeAppleAuthorization(code) —
                           #   «Delete account»'s Sign in with Apple revocation
                           #   (#407): the app's fresh code → appleid.apple.com
                           #   /auth/token → /auth/revoke, ES256 client secret
                           #   from APPLE_* (unset → typed skip); 5s each,
                           #   never throws, logs a status only
  posthog-config.ts        # server-only: getPosthogQueryConfig() — the ONE
                           #   env read of the personal key + project id;
                           #   re-exported by posthog-query.ts
  address-requests.ts      # universal (no server-only — the two scripts run
                           #   it under tsx): art. 15/17/20 for an ADDRESS
                           #   WITHOUT an account (#339) — show_reminders +
                           #   idea_submissions by the lowercased address:
                           #   arg parsing, the reads, ONE-transaction erase,
                           #   the export document (another account's user_id
                           #   left out), stdout (`address#<hash>`, counts,
                           #   ids — never the address), exit codes; an
                           #   address that belongs to an account is refused
                           #   with its id (exit 4). runExportEmail /
                           #   runEraseEmail ARE the scripts; the log audit
                           #   runs them
  i18n/                    # dictionaries.ts (en — the site AND the app; no
                           #   other language, #445 / #447) + server.ts
                           #   (getDict / getLocale — always en) + client.tsx
                           #   (useT → en) — see "One language on the site"
                           # + app-dictionaries.ts: APP-ONLY copy, English
                           #   (sign-in steps, update wall; universal, bundled
                           #   by Metro, not by the web — the admin-dictionaries
                           #   precedent)
                           # + admin-* twins (admin-dictionaries/-server/
                           #   -client/-actions/-shared): admin-panel-only
                           #   ru/en locale, Russian default — see "Admin
                           #   locale" rule
                           # + ideas-dictionaries.ts: /ideas-only copy (en)
                           #   (form, FAQ, Idea Submission Terms) — kept out
                           #   of dictionaries.ts, which every page's client
                           #   bundle and the app carry (#297)
                           # + careers-dictionaries.ts: /careers-only copy
                           #   (hero, form, FAQ) — same reason (#376)
  social-links.ts          # official social profiles (2 TikToks es/en, IG,
                           #   YT, X, FB) — single source for the footer row
                           #   (the English TikTok), Organization sameAs,
                           #   and llms.txt; universal, canonical clean URLs
  utm.ts                   # normalizeUtm() — shared UTM canonicalization
                           #   (trim+lowercase+strip; universal, app + PostHog)
  utils.ts                 # cn() from shadcn
app/ root files rules refer to by name: layout.tsx, globals.css,
sitemap.ts, robots.ts, manifest.ts, llms.txt/route.ts, global-error.tsx,
both opengraph-image.tsx. Other load-bearing modules not listed above:
app/admin/actions.ts (all admin CRUD; typed error states),
app/admin/reminder-actions.ts, app/watch/actions.ts (saveWatchProgress /
saveTrialPosition / saveWatchSegments), app/admin/analytics/sessions/
(PostHog HogQL event feed — the live consumer of POSTHOG_PERSONAL_API_KEY),
lib/episode-access.ts (isEpisodeLocked), lib/continue-watching.ts,
lib/branching.ts (branching-video rules — pure, see "Branching video"),
lib/can-autoplay.ts, lib/checkout-session.ts / -trial.ts / -rate-limit.ts,
lib/posthog-sessions.ts, lib/staging-lock.ts, lib/use-vertical-layout.ts,
lib/api/ (types.ts universal + v1.ts server-only),
components/watch/signup-wall.tsx + vertical-chrome.tsx + watch-shell.tsx,
components/site/visit-beacon.tsx (client half of /api/t),
components/about/ (about/press bodies).
proxy.ts                   # Auth + admin gating (Next 16: was middleware.ts)
instrumentation.ts         # Sentry register (Node/edge) + the onRequestError
                           #   export — without it App Router route/server-
                           #   action errors never reach the tracker. No DSN
                           #   = neither runtime config is even imported
instrumentation-client.ts  # browser half; lazily imports sentry-client-init
sentry-client-init.ts      # browser Sentry.init (no Session Replay, no
                           #   feedback widget — both record the viewer)
sentry.server.config.ts    # Node init  — all three spread the same
sentry.edge.config.ts      # edge init     privacy options from lib/observability
lab/                       # UI Lab gallery pages (token sheet, golden.ts,
                           #   fork-choice variant board + the four Lab-only
                           #   alternatives to the shipped fork prompt)
tools/claude/              # board + watcher + janitor scripts (see above)
tools/qa/                  # no-magic-styles.sh (CI style gate)
tools/lab/                 # the Lab outside vitest: `vitest` shim + alias
                           #   rule (+ test) and the post-build smoke that
                           #   `pnpm lab:build` runs (see UI rules)
docs/                      # architecture/services/operations/gotchas +
                           #   mega-process/ (playbook), adr/, runbooks/,
                           #   registry.md (loose ends)
.github/workflows/         # ci, security, release-please, db-backup,
                           #   db-restore-check, deploy-production
public/press/              # press-kit ZIP + thumbs (committed, served static)
mobile/                    # Expo app (npm, OUTSIDE the pnpm workspace).
                           #   src/app/(tabs)/ = Home · Browse · Account ·
                           #   Settings under the floating glass tab bar
                           #   (components/glass-tab-bar.tsx); show/[slug],
                           #   watch/[episodeId], sign-in = root-stack
                           #   screens, pushed OVER the tabs (no bar) —
                           #   see the "Mobile app" rule (#245). Home =
                           #   carousel + the hero-card feed (components/
                           #   home-feed.tsx; rules = lib/home-feed.ts, #248)
                           #   modules/ = the app's own LOCAL Expo modules
                           #   (autolinked from there, no npm package):
                           #   route-picker = the AirPlay button (#451)
vercel.json                # regions=['fra1'] (co-located with Neon eu-central-1)
                           # + Cache-Control headers for the /shows/*.png|jpg|webp
                           #   static artwork (files only, not the show pages)
                           #   — security headers are NOT here: next.config.ts
                           #   → headers() serves lib/security-headers.ts (#524)
                           # + crons: /api/cron/retention daily 04:10 UTC
                           #   (fires on BOTH projects — the file is shared)
scripts/
  promote-to-admin.ts      # pnpm promote-to-admin <email>
  stripe-setup.ts          # pnpm stripe:setup — "Matio Membership" $25/mo
                           #   product+price (STRIPE_PRICE_MONTHLY). Archives
                           #   stale prices per plan on amount mismatch.
                           #   Single-plan legacy: refuses (exit 1) once any
                           #   active product/price carries metadata.tier (#537)
  stripe-tiers-setup.ts    # pnpm -s stripe:tiers --premium-price <id> [--apply]
                           #   — the tiers' products/prices, the premium tier
                           #   stamp, our portal configuration (#537); explicit
                           #   STRIPE_SECRET_KEY, no .env.local; dry run by
                           #   default; exit 3 = refused, nothing written.
                           #   Runbook: docs/runbooks/subscription-tiers.md
  scrub-capi-metadata.ts   # pnpm stripe:scrub-capi — one-shot erase of the
                           #   capi_fbp/fbc/ip/ua keys on EVERY Stripe sub
                           #   (explicit STRIPE_SECRET_KEY, no .env.local;
                           #   dry-run unless --apply; ids + key names only)
  export-user-data.ts      # pnpm export-user-data <userId> [--out <file>] —
                           #   art. 15/20 subject export (lib/user-export*.ts):
                           #   every env var explicit (no .env.local),
                           #   DATABASE_URL required → exit 2, vendors opt-in
                           #   by key; JSON file 0600, stdout = counts only.
                           #   Runbook: docs/runbooks/gdpr-requests.md
  erase-user.ts            # pnpm erase-user <clerkUserId> [--apply] — art. 17
                           #   erasure by hand (webhook missed / after a
                           #   restore): lib/erase-user.ts; DATABASE_URL
                           #   explicit → exit 2 without it; DRY RUN by
                           #   default (counts + tombstone + live sub +
                           #   PostHog persons found, writes nothing);
                           #   --apply = the webhook's eraseUser; vendors
                           #   opt-in by key; exit 3 = a step left by hand.
                           #   Runbook: docs/runbooks/gdpr-requests.md §4
  export-email.ts          # pnpm -s export-email <address> [--out <file>] —
  erase-email.ts           # pnpm -s erase-email <address> [--apply] — #339, art.
                           #   15/20 and 17 for an address WITHOUT an
                           #   account; thin glue over lib/address-requests.ts
                           #   (DATABASE_URL explicit → exit 2; JSON 0600;
                           #   dry-run by default; refuses an account's
                           #   address, exit 4). Runbook: gdpr-requests.md §2
  check-subscription-dupes.ts # pnpm db:check-sub-dupes — pre-flight for 0008
                           #   (locale tests moved to lib/seo.test.ts —
                           #    vitest, `pnpm test:locale`)
infra/
  backup/                  # DB backups (run by .github/workflows/db-backup.yml
                           #   + db-restore-check.yml, not by the app)
    backup_db.sh           #   pg_dump → age → private Vercel Blob → 35-day prune
    restore_check.sh       #   newest dump → decrypt → pg_restore into a clean
                           #     PG18 → smoke; fails on a STALE dump too
    blob.ts                #   tsx CLI over @vercel/blob (put/latest/fetch/
                           #     prune/selftest); Blob has no S3 lifecycle, so
                           #     retention IS this script
    retention.ts           #   pure prune rules (+ tests) — the one piece of
                           #     backup logic whose bug DELETES objects
```

## Key business rules

- **Mobile app + `/api/v1` (Expo/React Native, `mobile/`)**: the native client talks to `/api/v1/*` — `config` (startup: kill-switch flags, `minSupportedBuild` retirement lever, signup gate, the `socialSignIn` lever, legal URLs; DB-free), `catalog`, `shows/[slug]`, `playback-token`, and — since #96 — `progress` (POST, Bearer-only: the web's `saveWatchProgress` core in `lib/watch-progress.ts`, so clamp / `GREATEST` max-position / live `completed` / `watch_days` cannot drift between surfaces; anonymous = 401 + nothing written; since #303 a foreign-key failure — the `users` mirror row not there yet, a late `user.created` — runs `getOrSyncCurrentUser` once and retries once, else 503 `unavailable`: Clerk is read before anything is written, so an erased account is never re-created; and `GET ?episodeId=` answers the caller's own resume position, 0 without a row, which the watch screen reads for the episode it opens, bounded at 2.5s by `settleOrNull` — a 405/404 from a server that predates the route falls back to that episode's `/v1/continue` row, inside the same 2.5s) and `continue` (GET, Bearer-only: `getContinueWatching()` verbatim with additive `positionSeconds` / `durationSeconds` / `episodeTitle` / `show.orientation`, minus branching shows — #288), and — since #309 — `account/delete` (POST, the App Store 5.1.1(v) «Delete account»: Bearer in the literal sense — no `Authorization` header token, even with a valid cookie session, is 401 — then `lib/erase-user.ts:eraseUser` inline FIRST and only then Clerk `users.deleteUser`, a 404 counting as done — beside it, for an Apple account, the Apple grant revoked with a fresh authorization code the app asks Apple's sheet for BETWEEN its two confirmations (owner's option (а), PR #427: a cancelled sheet sends nothing; a failed one, its 2-minute deadline or a code for another Apple Account than the linked one (the credential's `user` vs Clerk's `providerUserId`) leads to the final confirmation, worded that Matio stays connected to the Apple Account, and confirming deletes without a code — the wording an Apple account also gets on Android, which has no sheet; the revocation runs only with the `APPLE_*` key in Vercel — #407, `lib/apple-revoke.ts`); a failed erasure leaves the Clerk account alone so the app can retry, a failed Clerk delete is finished by a retry through eraseUser's idempotent not-found path, and a later `user.deleted` webhook takes that same path; after Clerk's answer — a non-404 failure included, since a timeout does not prove the account survived — the route looks at `users` once more and erases a row found there — `progress`'s #303 heal can re-create it from the still-live Clerk account in the gap between the two halves; the Account tab's row asks twice via system `Alert`s, then `signOut()` + Home, and on failure first asks Clerk for the session (`getToken({ skipCache: true })`, 5s) — gone ⇒ the same `signOut()` + Home — but only after a request carrying the Bearer went out in this mount (the client's `onSentWithToken` hook); a session that ended on its own before that (no token, an anonymous 401) ⇒ `signOut()` + «your session has ended, the account was not deleted» (#398) — live or no answer ⇒ says so without signing out (#336); the client call has its own 45s deadline; the remaining gaps of this path are #336). **Sign-in (#277)**: the email-code form, plus native Sign in with Apple and Continue with Google under it (board variant B, `components/social-sign-in.tsx`, rules in `auth/social.ts`) — shown only when `/v1/config` `socialSignIn` allows it, on iOS, Google only with its client ids and the matching reversed-id URL scheme in the build (`mobile/google-signin-config.js`, shared with `app.config.ts` — a missing scheme crashes Google's SDK natively) and never without Apple (App Store 4.8); success takes the email code's path (`setActive` → the screen's `onDone`, so a locked episode's `/sign-in` replaces itself with the player); the Account tab's «Sign out» and «Delete account» end the Google SDK's own keychain session first (`auth/google-session.ts`). The lever is global — TestFlight builds read prod too — and `apple` stays off for public builds until the Apple revocation runs (#407: «Delete account» asks Apple's sheet for a fresh authorization code, the route exchanges and revokes it after our erasure — `lib/apple-revoke.ts`; it needs the `APPLE_*` key in Vercel, `docs/registry.md`). The app reads copy from `lib/i18n/dictionaries.ts` + the app-only `lib/i18n/app-dictionaries.ts` via `mobile/src/shared/i18n.ts` — **English only since #447** (2026-10-12, after the site's #445): `useT()` (`mobile/src/i18n/locale.ts`) returns `{ ...en, app: appEn }` and reads no context; the device language is not read, Settings has no Language group, and the `matio_locale` key older builds wrote to SecureStore is neither read nor written (left in place); `ios.infoPlist.CFBundleLocalizations` is `["en"]`; a second language back is its own task, saves progress from `mobile/src/watch/use-progress-saver.ts` (10s while playing, flush on `AppState` background + unmount, `completed` at `ended`, signed-in only), and renders `orientation === 'vertical'` shows full-bleed under its own `VerticalChrome` with the native transport off (no Magic Tap handler there either — the same Fabric reason as the landscape chrome below, #411; what iOS does with the unhandled two-finger double tap — perhaps react-native-video's Now Playing toggle, perhaps nothing — is unobserved until a VoiceOver pass on TestFlight, registry). **Phase 2 (#97)**: `watch-segments` (POST, Bearer OR device-id: the web's `saveWatchSegments` core in `lib/watch-segments-write.ts`; anonymous flushes count only past a `trial_sessions` row for the device AND inside the positional gate — a device that watched ep 1 must not paint counters on ep 2), the feed player `mobile/src/watch/episode-feed.tsx` (ONE `FlatList` engine for both orientations; a page mounts a `<Video>` only as the current page or its neighbour — pool of 3 vertical / 2 landscape; neighbours preload paused+muted so auto-advance starts on a warm player with no black frame; landscape arms the next page 45s before the end, vertical = swipe; a locked episode's page IS its answer — the sign-up wall for `signup_required`, «Subscribers only» (no retry, nothing to buy) for `subscribe_required` (#288); since #462 a SIGNED-OUT viewer is locked up front on a `subscriber` episode with `signup_required` (registration first, as on the web — `isEpisodeLockedForApp`, and `/v1/playback-token` answers an anonymous device the same through `resolveEffectiveTier`; reaches devices with the next TestFlight build), and a signed-in one is never locked up front there — `/v1` carries no subscription state, so the token route answers (#316): a subscriber plays, anyone else gets that same page from its 403 — at once since #462, which removed the 60s preview the token route used to grant first on an all-`subscriber` show (the feed's preview-end handling is dead code, registry); with every episode `subscriber` a non-subscriber therefore sees nothing play in the app — signed out the sign-up wall, signed in «Subscribers only» (owner decision, App Store review risk — registry); token refresh at expiry−60s with 1/2/4s backoff; since #302 a neighbour whose warm-up failed transiently is retried once when it comes into view, every page's playhead is remembered so a page re-created in the pool — and the feed remounted after a covering screen, via `onCurrentChange(index, positionSeconds)` — resumes there, and only the page in view is exposed to VoiceOver/TalkBack (`aria-hidden` on the rest)), the bucket tracker `use-segment-tracker.ts` (web semantics: once per continuous pass, seek re-arms, 20s flush) behind the in-memory `segment-queue.ts` (network/5xx retry with backoff + on foreground, 4xx dropped — not persisted across an app kill, registry), and PiP / background audio / now-playing via `react-native-video` props + the plugin options in `mobile/app.json` (PiP on leave + now-playing on the current page; `playInBackground`/`playWhenInactive` on EVERY pooled page, and an episode that ends inside a PiP window waits for the window to close before advancing — #302; until #375 PiP on leave worked for VERTICAL shows only on iOS — a landscape page's `controls` made it an `AVPlayerViewController` the library never arms for automatic PiP; since #375 every page is `controls={false}`, i.e. the library's own `AVPlayerLayer`, the one it arms — landscape PiP on leave awaits a device check, registry — and the landscape chrome's PiP button calls `enterPictureInPicture`) (native config → `expo prebuild --clean`). No PostHog and no Chromecast in the app (registry). Server half in `lib/api/v1.ts` (`import "server-only"`), wire types in `lib/api/types.ts` (**universal — imported by the app**, so a DTO change fails compilation instead of failing on a user's phone). Three deliberate divergences from the web, all forced by there being no browser: the token route is **POST** (side effects, never cached); the anonymous identity is a **device UUID header** (`x-matio-device-id`, validated as a canonical UUID) taking the `sessionToken` slot in `trial_sessions`, because `proxy.ts` skips `/api` for cookie minting; and the signup gate is **positional and softer than the web's** — `resolveSignupGate()` returns `{mode:'after_episodes', episodes: APP_SIGNUP_GATE_EPISODES ?? 1}` under free-mode + `REQUIRE_SIGNUP`, so the first episode of each show plays anonymously (a login wall on first launch is the likeliest App Store 5.1.1(v) rejection). `/v1/config` REPORTS that gate and `/v1/playback-token` ENFORCES it through the same function — never let those drift (the free-pivot lesson). **The app can be free while the site charges (#476)**: every payments question on `/api/v1` goes through `lib/api/v1.ts:appPaymentsEnabled()` = `paymentsEnabled() && APP_FREE_WITH_ACCOUNT !== "1"` — `/v1/config`'s `flags.paymentsEnabled`, the gate (`tiers` only while it is true; under the lever `after_episodes` with `APP_SIGNUP_GATE_EPISODES` defaulting to **0** — no account, nothing plays, `free` episodes included), the token route's tier branch, and the payments view `/v1/progress` / `/v1/watch-segments` hand the shared writes (`saveWatchProgressForUser` / `saveWatchSegmentsFor` take it as an argument and read no env; the web passes `paymentsEnabled()`). The web never reads the lever; installed builds switch by `/v1/config` alone. Playback ids never cross the boundary: `shows/[slug]` returns signed **thumbnail** URLs (audience `t`, cannot mint video). Media URLs are absolutized (`absoluteMediaUrl`) — a native client has no origin to resolve `/shows/x.png` against. Free-tier tracking is best-effort: a rate limit or DB failure degrades measurement, never playback. `mobile/` is **outside the pnpm workspace** (own npm; `metro.config.js` watches `../lib` and sets `disableHierarchicalLookup` so Metro can't bundle a second React) and is excluded from `pnpm lint` / tsconfig; its tests run in the `mobile` vitest project (§Tests and coverage). **Native shell (#245, 2026-09-19)**: `src/app/(tabs)/` (Home · Browse · Account · Settings) is ONE screen of the root `Stack`; `show/[slug]`, `watch/[episodeId]` and `sign-in` are its siblings, pushed OVER the tabs — so the show page and the player never carry the bar (by construction, never a per-screen `tabBarStyle`). The bar is a JS `Tabs` (`expo-router/js-tabs`) with a custom `tabBar` — `components/glass-tab-bar.tsx`, board B1 «Clear»: floating pill inset 18 / bottom 26 + safe-area / height 64, four icons, the active tab a gold pill with its label; every tab screen pads its content by `useTabBarClearance()`. Glass = `components/glass.tsx`: `expo-glass-effect`'s `GlassView` on iOS 26+ (`isLiquidGlassAvailable()` read once at load), a translucent espresso + cream hairline everywhere else — **no blur, no `expo-blur`** (owner, 19.09; zero new dependencies). Icons = SF Symbols via `expo-symbols` on iOS, white SVGs in `assets/icons/` via `expo-image` `tintColor` elsewhere — **no `@expo/vector-icons`**. Browse's genre chips + title search are the pure `lib/catalog-filters.ts` (client-side normalisation of the admin's free-text `genre[]` — the wire contract keeps the raw strings; vitest-tested, re-exported through `src/shared/`). Home's Play and the show page's «Play · Ep. 1» share `watch/first-episode.ts` (`episodeRoute`: `signup_required` ⇒ `/sign-in` carrying the episode, which a successful sign-in REPLACES with the player; anything else ⇒ the player — #288). **Home v2 (#248, 2026-09-19, board 3 variant «c» Feed)**: under the untouched carousel + caption sits ONE vertical feed of full-width hero cards (`components/home-feed.tsx` — 16:10 still + `Scrim`, a pill, title, `MetaRow`, two lines of synopsis or the continue tile's progress bar, a 48pt `GlassSurface` Play disc; the card opens the show page, the disc plays: episode 1 via `usePlayFirstEpisode` on a show card, the player at `resume=<positionSeconds>` on a resume card). Signed in: «Up next» (one card per `/v1/continue` entry, server order) → Just released → the Popular now rail → the rest → the tagline; anonymous: the same without Up next and with NO sign-up card (owner). Membership and order are the pure `lib/home-feed.ts:buildHomeFeed` (vitest; re-exported via `src/shared/home-feed.ts`): no show twice — resume slugs and the featured show (it opens the carousel) never come back as cards; «new» beats «vertical» on a badge; the rail carries EVERY popularNow show and sits after the SECOND show card (fewer ⇒ after whatever cards there are — the rail never opens the feed); an empty catalog is an empty feed. The screen is a `FlatList` whose `ListHeaderComponent` is the carousel block as an ELEMENT — an inline component type remounts the carousel every render. The old Continue-watching rail left Home (`ContinueCard` deleted in #288); no `/v1` change. Account says «Member» under the address only when `/v1/config` `flags.paymentsEnabled` (a «member» pays, in Matio's copy), and never «Subscriber» — `/v1` carries no subscription state (registry); the sign-up wall and the sign-in form likewise draw «No card needed. Just an email.» only in paid mode (#447) — and in front of a subscribers-only episode (paid mode; `subscriptionFollowsSignIn` in `lib/api/types.ts`, the tier riding to `/sign-in` as its `access` param) they draw no kicker, no fine print and no "free" at all: "Sign in or create an account to continue.", CTA "Create account" — nothing that names a purchase (3.1.1; #462). The autoplay toggle (`prefs/autoplay.ts`, SecureStore `matio_autoplay_next`, read synchronously at a landscape show's `ended`) and the glass «‹» were #245's only player changes (the landscape player's own chrome is #375 — below). **Orientation (#252, 2026-09-19)**: portrait everywhere, landscape in the horizontal player — `expo-screen-orientation` (the one dependency approved for it, 19.09; no config plugin) with `app.json` `orientation: "default"` (the OS allows every orientation, the locks decide per screen); the policy is `mobile/src/orientation.ts` — the root layout locks `PORTRAIT_UP` once at launch, the watch screen locks `LANDSCAPE` / `PORTRAIT_UP` by the LOADED show's orientation while it is FOCUSED (`useFocusEffect`), releases to portrait on blur (sign-in pushed from the wall is a portrait screen) and on unmount — but its Back turns upright BEFORE the pop (#358, `useLeaveUpright`: the feed unmounted and portrait asked for while the screen is still focused, the pop once that rotation has FINISHED — expo-screen-orientation's change event, since RN reports the new window size as it begins — or after `LEAVE_ROTATION_TIMEOUT_MS`; a rotation during the native pop froze TestFlight 0.1.0 (7) on a stretched landscape snapshot), the iOS edge swipe is off on the landscape player (it pops without that turn), and `lockOrientation` drops a lock equal to the last one asked — and mounts the feed only while focused AND the window HAS that shape (`useOrientationSettled`, 1s grace per focus where the lock does not act — a `FlatList` mounted in portrait and rotated under it, or resized under a pushed screen, drops and re-creates its page: a second token, a restarted player; so the feed is unmounted on blur and comes back on the page it left, `onCurrentChange`) — the landscape page hides the status bar only while focused (its chrome — below — keeps 6pt inside the side insets, the notch / Dynamic Island strip; the #359 «‹» that hid in that strip from AVKit's top row went with the native transport in #375), the feed re-pins its page on a height change as the safety net, and iPad gets the iPhone build in compatibility mode (`ios.supportsTablet: false`, owner 27.09, #307; a real iPad version is a registry row). **Landscape chrome (#375, 2026-10-04, board E «Стекло», the owner's pick)**: the native transport is OFF on landscape pages too (`controls={false}`); `components/landscape-chrome.tsx` draws three floating glass capsules over the picture with NO scrims (`GlassSurface` / `GoldGlass` — Liquid Glass on iOS 26+, the espresso fallback elsewhere): top-left «‹» + the show (display face, caps) + «Ep. N · title», top-right AirPlay (iOS) + picture-in-picture, bottom a B1-shaped bar (64pt, 8pt over the bottom inset) — the gold play/pause pill with its label, −10 / +10, elapsed, `components/scrub-bar.tsx` (seeks once, on release; to VoiceOver one adjustable element valued in time, ±10 s), remaining, Episodes, Next. One tap on the picture toggles the chrome, which hides itself 4 s into playback (not while paused, stalled, dragging or with a panel open); a double tap on a side third is ±10 with a mark; hidden = out of the tree except one element, the picture's middle as «Show player controls» (what Switch Control / Full Keyboard Access / Voice Control can reach), and a running screen reader keeps it up — end card or not. No Magic Tap: RN 0.86 on Fabric never passes the JS `onMagicTap` to the native view (it reads `onAccessibilityMagicTap`). The scrub bar answers a VoiceOver double tap with a no-op `onAccessibilityTap` (otherwise iOS sends a synthetic touch at its centre — a jump to mid-episode). A seek while a source loads (the first load, the hourly refresh, a retry) replaces onLoad's restore target — the native player applies a pending seek before it reports the load. Outside the chrome: the 64pt buffering disc, «Skip intro» (only with both intro marks), the end card for the last `END_CARD_SECONDS` (10) with a next episode — over the bar while the bar shows (the bar stays: a pause keeps its Play), in its place once it hides; announced to VoiceOver; autoplay on = a countdown ring to the advance, which stays the feed's own at `ended`; off = it waits; Watch now goes at once; Cancel = this ending does not advance (the page rests paused, until the playhead leaves the window) — and the episodes panel (`components/episodes-panel.tsx`: this session's progress lines, a lock on what `lockedAt` locks, a row goes to that page, which IS the answer — #288 / #316 untouched; a chrome-driven jump — Next, Watch now, a panel row — sets the arm to the target page itself, so even a jump BACK warms the next page only 45s before the end). The scrub preview is Mux's storyboard: `/v1/playback-token` adds an optional `storyboardToken` (aud `s`, the playback token's TTL — the web route is unchanged) and `watch/storyboard.ts` fetches `image.mux.com/<id>/storyboard.vtt?token=…` for the page in view, again with every refreshed token, and crops the tile out of the sprite; no token / a failed fetch = the time alone. Our chrome owns play/pause in landscape too, so the OS-pause settle and headphones-out pause now apply to both orientations. AirPlay (#451): Apple's own route button, `AVRoutePickerView`, in the top-right capsule left of PiP (44pt hit area, the glyph pinned to 24pt inside it; «AirPlay» to VoiceOver; cream, gold while casting; the chrome does not hide itself while the system's device list is open) — iOS only, through the app's **local Expo module** `mobile/modules/route-picker/` (Swift `ExpoView` + `requireNativeView`, found by expo-modules-autolinking in `modules/` with no npm package and no `package.json` line; Android / web / vitest get a component that renders nothing); Control Center keeps working, and both reach the TV only because the player keeps `allowsExternalPlayback`; a token refresh mid-cast is the ordinary source swap (react-native-video keeps its AVPlayer, onLoad seeks back) — the vertical chrome has no AirPlay button; the device checks (TV, refresh mid-cast, PiP, VoiceOver) are registry rows. Plan and phasing: [docs/mobile-app-plan.md](./docs/mobile-app-plan.md); phases 1–2 shipped (#96, #97), the native shell in #245, remaining work is #98 (push) and #99 (store artefacts). **Builds go through EAS** (project `@matvei-dev/matio`, Apple Team `MTFRZQ8SRX` — the owner's Individual membership shared with another app; TestFlight via the `production` profile with `--auto-submit`): runbook [docs/runbooks/mobile-builds.md](./docs/runbooks/mobile-builds.md); the first build's Apple login + 2FA is the owner's, never an agent's. The app's Bearer tokens carry no `azp` claim (native mint, no browser Origin), and the installed `@clerk/backend` rejects such tokens against any `authorizedParties` list — so on `/api/v1/*` `proxy.ts` withholds the list per request for an azp-less header token, read exactly the way Clerk reads the header (`authorizedPartiesForRequest`, #100); do not "simplify" that back to a static options object, and do not widen it past `/api/v1`. **Clerk that will not load (#253)**: `useOptionalAuth()` raises `stalled` on Clerk `status === 'error'` or after 8 s of waiting — a screen behind Clerk never shows an endless spinner (the Account tab and `/sign-in` render the honest «Sign-in is unavailable right now» + Retry); `retry` rests on the internal `IsomorphicClerk.loadHeadlessClerk` behind a feature-detect (registry) — a `<ClerkProvider key>` remount is handed the same stuck instance.

- **Free pivot (2026-07-04): payments are OFF by default — the whole site is free.** `lib/free-mode.ts:paymentsEnabled()` reads `PAYMENTS_ENABLED`; **unset (the current state) = free mode**, `PAYMENTS_ENABLED=1` + redeploy = paid mode back with zero code changes. Every rule below about trials / tiers / paywalls / checkout describes **paid mode** and is dormant while the flag is off. What free mode changes: `/api/playback-token` coerces the effective tier (signed-in → the `member` path, anonymous → the `free` path with its best-effort `kind='episodes'` tracking mint — anonymous funnel analytics + resume keep working) so it never 403s/429s; the watch page (every show on the per-episode path since #462 — there is no `gated` switch any more) presents every episode as `tier:'free'` to the player (the player locks episodes CLIENT-SIDE from that prop — coercing only the token route is not enough), and threads `freeMode` into `Player` so the series-end `ended` handler (also purely client-side) shows the neutral `seriesEnd` overlay instead of the member Paywall / free SignupWall; `saveWatchProgress` skips the subscriber-tier ownership gate and `saveTrialPosition` takes the full-tracking free branch (whose UPDATE is now filtered to `kind='episodes'` rows — a legacy `kind='preview'` row occupying the (cookie, show) slot must never receive uncapped positions or a `lastEpisodeId`); `/subscribe` + `/checkout` `redirect("/")` at the top of the page AND all three checkout server actions guard-return `{kind:'redirect',to:'/'}` as their first statement (they're independently POST-invocable); `proxy.ts` skips the Clerk sign-up bounce for `/subscribe(.*)` (falls through to UTM cookie capture; the page redirect does the bounce); the footer Subscribe link hides via a `paymentsEnabled` prop from `app/layout.tsx` (the header carries no Subscribe link in either mode since #549 — the subscription sits behind the profile icon); indexed copy (layout/twitter descriptions, OG tagline, manifest, about page, show `synopsisFallback`) and the show-page JSON-LD `isAccessibleForFree` switch to free variants; `/terms` renders a payments-disabled notice above the (untouched, counsel-pending) legal sections so the indexed page doesn't sell "$25 today" as a current fact. What free mode does NOT touch: the Stripe/Clerk/Mux webhooks, `mirrorSubscription` + `claimGuestCheckout` + `/welcome` (in-flight checkouts complete for ~24h after the flip and must still mirror/claim), `ACCESS_GRANTING_STATUSES` + `hasActiveSubscription()` (must always mean REAL subscription state — the guest duplicate guard depends on it), the billing portal (legacy subscribers cancel there; footer "Manage subscription" + user-menu item stay visible), the admin panel (tier selects keep working, just unenforced), and all dictionary keys (paid-mode copy stays for re-enable). **Re-enable checklist**: rehearse a test-mode purchase on staging before `PAYMENTS_ENABLED=1` goes anywhere (the #433 Stripe 23 rehearsal was dropped on 2026-10-12 when the business went free, so the upgraded SDK has never taken a payment); set `PAYMENTS_ENABLED=1` in Vercel (all environments) BEFORE the redeploy; verify `STRIPE_PRICE_MONTHLY` still exists (the `next.config.ts` build guard is now scoped to `PAYMENTS_ENABLED==="1"`); (the old caveat about free-mode `kind='episodes'` rows reading as expired 60s previews is moot since #462 — no path grants a preview); annotate PostHog (grain era #5: `trial_play_started`/`paywall_shown`/`checkout_started` flatline during free mode, `free_episode_started` covers all anonymous playback). The ChatGPT Ads conversion switches with the mode by itself (registration → `registration_completed`, purchase → `subscription_created` on the checkout return) — nothing to move. **#164 blockers are done (2026-09-07), except `customers.del`**: erasure via Clerk `user.deleted` sets a live Stripe subscription — or, without one, a sub stored `canceled` that Stripe still holds open (`unpaid`, checked by retrieve) — to `cancel_at_period_end` (best-effort — a Stripe failure is logged + sent to Sentry by id, the erasure still completes) and tombstones in `erased_customers` BEFORE the `users` row goes **every** Stripe customer the account can be reached through — `users.stripe_customer_id` plus every customer `customers.search` finds by the account's address (#223: a guest checkout mints a Customer from the address typed on the form, a later signed-in purchase overwrites the id in `users`, and only Stripe remembers the first; one page ≤100, the cancel's 5s ceiling, no retries, best-effort — a failed search is logged + sent to Sentry by id and left to the hand path in runbook §4, because the address leaves with the row and no script re-run can repeat it). Two guards on that search: it runs only for an account with a Stripe footprint — a customer id on the row or any `subscriptions` row — so a free/gate-era address never reaches Stripe for the first time at erasure (`skipped_no_stripe_footprint`), and only customers whose address IS the account's are tombstoned — Stripe's `:` on a string field matches superstrings (`a@b.com` also returns `a@b.com.mx`), and a wrong tombstone would strand a paying stranger without an account — so a guest-checkout customer's later webhook (`metadata.guest="1"` never expires) can no longer resurrect the account through `claimGuestCheckout` — `mirrorSubscription` and `/welcome` ask `isErasedCustomer` first. Migration 0025 (`erased_customers`, expand-only) is a prerequisite of the RELEASE that carries the handler, not of the flip: the webhook reads the table in free mode too, so staging → prod before that release. The Stripe Customer itself (email, billing address) is NOT deleted — whether to `customers.del` is the owner's decision, tracked in `docs/registry.md`.
- **Signup gate (2026-07-16): `REQUIRE_SIGNUP=1` = no playback without an account — free-mode only.** `lib/free-mode.ts:signupRequired()` is true only when payments are OFF **and** `REQUIRE_SIGNUP === "1"`; in paid mode the flag is a deliberate no-op (the per-episode tier system owns gating there — no second flag matrix). **Since #198 (2026-09-08) the gate is PER-EPISODE, not blanket**: the admin's `episodes.access` decides for anonymous visitors through the one pure rule `resolveEffectiveTier` (`lib/episode-access.ts`) — `free` plays with no account, `member` walls, and `subscriber` **also walls as member while payments are off** (a paywall CTA would lead to `/subscribe`, which redirects home in free mode; flip `PAYMENTS_ENABLED=1` and the paid branch turns it into a real paywall with no code change — for a signed-in viewer; an anonymous one meets the sign-up wall first, #462). Every consumer reads that one rule so the seams cannot drift (the free-pivot lesson): the watch page's `tier` prop (mode `free` + a locked tier ⇒ `isEpisodeLocked` ⇒ `SignupWall` full-surface, **prop-driven with zero token fetches/mints** — the same path a paid-mode member-tier deep link takes), `/api/playback-token` via `resolveRequestTier` (which also knows about the session: signed-in + payments off ⇒ member path) → 403 `reason:'signup_required'` for a walled episode, `saveTrialPosition`, and `saveWatchSegments` (anonymous flushes carry `freeTierOnly`, enforced inside `saveWatchSegmentsFor` on the episode row it already reads). `autoplay` is now switched off only when the STARTING episode is locked, and the wall keeps its copy variant ("Watch for free" / "Mira gratis", dict keys `signupWall.gateKicker`/`gateBody`; PostHog `signup_wall_shown` gains a `gate` property). Show-page JSON-LD `isAccessibleForFree` is computed per episode from `isFreeToWatch` — true only where an anonymous visitor really gets the video (Google treats registration walls like paywalls — claiming "free" for account-gated video reads as cloaking). Signed-in users are untouched: member path plays everything, series-end keeps the neutral `seriesEnd` overlay via `freeMode`. After Clerk sign-up the wall redirects back to `/watch/<slug>?ep=<target>`, where the member branch already does attribution stamping + `CompleteRegistrationPixel` + trial-row linking. The hero teaser on `/` deliberately stays public (inline-minted JWT, not the token route). Analytics: anonymous playback stops ⇒ no new `trial_sessions` rows ⇒ the free/organic dashboard funnel (Sessions/Played/2+/3+, sources rollup, tracked-link stats, show depth) flatlines from the flip (**grain era #6**); the funnel becomes signups (`signup_origin='clerk_signup'`) + `watch_progress` engagement + PostHog `signup_wall_shown(gate:true)` → `signup_completed`. **Dashboard re-point (2026-07-18, SUPERSEDED same day)**: a PostHog-backed "Signup funnel" panel briefly re-pointed the free-mode dashboard; the full v2 redesign (see "Analytics dashboard v2" rule) replaced the whole free-mode page hours later, retiring that panel — `loadSignupFunnelDb` survives only inside the dormant legacy dashboard; `lib/posthog-query.ts` itself is still the live HogQL transport behind `/admin/analytics/sessions` (the `POSTHOG_PERSONAL_API_KEY` env pair stays required for THAT page; `/admin/analytics` itself is first-party).
- **Analytics dashboard v2 + first-party audience measurement (2026-07-18)**: `/admin/analytics` in free mode is the spec'd retention dashboard ("does the content hook people enough that they come back?") — 7 blocks: KPI row (Visitors — unique browsers, the tile was labelled "Visits" until #512 — / Registrations+conv / North-Star deep-watch ≥80% of first episode / release retention), pulse chart (rolling-WAU line over daily new/returning/lost bars + release markers; "lost" = 7 straight days without a watch), cohort funnel (site → show → wall → registered → started → 25/50/80/100%), geo (tile-grid world map + country table), source×geo quality matrix, content block (episode table + clickable YouTube-Studio-style retention curve + watch-time widget), per-show release retention (% of ep-N finishers starting ep N+1 within 7 days of release). Data model: **consent-EXEMPT first-party measurement** — `matio_aid` httpOnly cookie (13 months, minted once in `proxy.ts`, never refreshed, skips bots/non-GET/api/admin; documented on /cookies + /privacy as strictly-necessary audience measurement, legal basis legitimate interests) + `/api/t` sendBeacon endpoint writing `visitors` (write-once first-visit UTM/referrer/country; raw IP never stored) and `visitor_days` (aid×day with home/show/wall flags) — every ledger write goes through `lib/visitor.ts:recordVisitorDay`, which counts an aid with no `visitors` row yet against its hashed IP bucket first (`visit:` key in `guest_checkout_attempts`, `VISIT_RATELIMIT_PER_HOUR`, fail-open) and writes nothing over the cap; the wall flag is also stamped server-side by `markSignupWallShown` and the token route's 403. `linkVisitorToUser` (signed-in watch render, next to `applyUserAttribution`) merges visitor→user ("склейка", first link wins, funnel counts only accounts YOUNGER than the visitor row) and stamps `users.country`. Watch side: `saveWatchProgress` also upserts `watch_days` (user×day) and maintains monotonic `watch_progress.max_position_seconds` (`completed` keeps live flip-on-rewatch semantics — the continue-watching rail depends on it; analytics derive "finished" as `completed OR max_position ≥ 95%·duration`); the player marks 10s buckets on timeupdate (dedupe per continuous pass, seek re-arms — rewatch peaks are intentional) and flushes ≤120 buckets/20s to `saveWatchSegments` → `watch_segments` (episode×day×bucket counters) + `total_watched_seconds`. `episodes.released_at` is stamped write-if-null by the show-publish action AND the Mux ready webhook (published shows only); back-catalog release dates fall back to first observed watch in queries. Data layer `lib/admin-analytics-v2.ts` (fraction params need `::float8` casts — pg types bare numeric params as int against int columns); the single raw-SQL exception is the `generate_series` rolling-WAU query (`gs.d` must be cast `::date`). Page = Suspense islands per block, each inside its own `components/admin/block-error-boundary.tsx` (#512 — Suspense is not an error boundary: one throwing loader used to replace the whole page, filters included; now that block shows a card with `retry` and the rest stand), and each block's header prints which filters it honours (`BLOCK_FILTER_SCOPE` in `lib/analytics-spec-shared.ts` — the source / country lens reaches only some of the loaders); below 5 people a rate prints as the raw fraction (`rateCell`, `lib/admin-analytics-rules.ts`); charts are static server SVG (`components/admin/spec-charts.tsx`; palette validated against `#0f0a07`); admin dict section `analyticsSpec` (ru/en). **Caveats**: ledgers accrue from deploy (older ranges read zero — the migration backfills `first_watched_at`≈`updated_at`, `max_position`≈`position` only); since 2026-09-04 the v2 page is the dashboard in BOTH modes — the legacy page (MRR / subscription mix / paid funnels) is reachable in paid mode only, via `?view=legacy` (`lib/admin-analytics-view.ts`); `/admin/links` still generates tracked links but the legacy link-stats panel lives on that legacy page. 
- **Per-episode access control**: every episode has an `access` tier (`episodes.access` enum, admin-set via the season page's per-row select or the episode edit form, default `subscriber`): `free` (anyone, full episode, 1h auto-refreshing token), `member` (any signed-in user), `subscriber` (active subscription). **Every show is walled per episode** (since #462 — the old derived split, where a show whose ready episodes were ALL subscriber-only got the legacy 60-second preview instead, is gone, and `showHasTierGating` with it). **Registration first, then the paywall (#462, owner 18.10)**: in paid mode an ANONYMOUS viewer meets a `subscriber` episode as `member` — the one rule `resolveEffectiveTier` / `resolveRequestTier` in `lib/episode-access.ts` (`signedIn` is a required argument, so every caller states whose view it computes) — so the watch page presents it as tier `member` in mode `free` and the player renders the `SignupWall` prop-driven, with zero token fetches; signed in, the same episode presents as `subscriber` in mode `member` and the player renders the `Paywall` (its signed-in CTA goes straight to `/checkout` — the watch page's signed-in branch already ran what `/subscribe` would: Clerk mirror sync, trial linking and `applyUserAttribution`, in both modes); a subscriber plays. The player also gets each episode's `accountTier` (the same rule with `signedIn: true`): a `SignupWall` whose target's `accountTier` is `subscriber` says the membership comes next (`paywallNext` — no kicker, `signupWall.thenPaywallBody`, no "No card needed"), the episodes overlay labels such a row «Subscribe», and the tier `Paywall` drops its "Free episodes complete" badge for a "Become a member" kicker when nothing before the locked episode was open to an account. `signup_wall_shown` carries `trigger: "land" | "end_of_tier"` (no playback yet in this visit / after some), independent of the copy and of `gate`. `/api/playback-token` enforces the same from the episode row: anonymous → 403 `signup_required`, signed-in non-subscriber → 403 `subscribe_required` (on every show), subscriber → token; every 403 carries `reason: "signup_required" | "subscribe_required"` and the player routes it to `SignupWall` (Clerk sign-up redirecting BACK to `/watch/<slug>?ep=<locked ep>`) or the tier-variant `Paywall`. The SignupWall's "unlock N more episodes" count is the server's `accountUnlocks` (the listed episodes a SIGNED-IN viewer gets as `member` — same number as before in free mode), never the anonymous tiers, which would count every subscriber episode too. Anonymous tracking reuses `trial_sessions` (`kind='episodes'`, positional `furthest_episode_number`, `last_episode_id`, `signup_wall_at`) with the same cookie/attribution/linking/conversion machinery as the legacy trial; the per-(IP, show) rate limit only degrades tracking, never playback. Signup-completion events (Meta Lead + PostHog) also mount on the watch page. Admin analytics renders a per-show "Episode funnel" (`loadEpisodeFunnels`; wall threshold = last free episode's position). Replaced the show-level positional counts 2026-06-04 (live config backfilled by migration 0014; columns dropped by 0015).
- Trial state survives signup + Stripe checkout via the `trial_session` cookie. `linkTrialSessionsToCurrentUser` (runs on `/subscribe` render and the signed-in non-subscriber `/watch`) links unlinked rows by cookie and, as a fallback, recent (6h) rows of the same IP bucket — but only rows minted as `trial_sessions.client = 'web'`: the app's device rows (`client = 'app'`) and pre-column rows (NULL) are never IP-linked (#349 — behind a carrier CGNAT the match would put a stranger's phone into the account; the two `session_token` shapes are both canonical UUIDs, hence the column; every `mintTrialSession` call states its `client`); Stripe webhook flips `trial_sessions.converted=true` on active subscription.
- **60-second anonymous trial — GONE since #462 (2026-10-18)**: no page renders the player's `mode="trial"` and neither token route grants a preview or mints a `kind='preview'` row any more, for anyone, in either mode — in paid mode an anonymous viewer on a `subscriber` episode gets the `SignupWall`, a signed-in non-subscriber the `Paywall` (see "Per-episode access control"); the expired-trial redirect to `/subscribe` went with the watch page's trial branch, the 429 `Retry-After` with the preview mint. Dead code left behind on purpose (registry): the player's trial mode (countdown card, the trial-token transition, `Paywall` variant `trial`, `trial_play_started`), `lib/trial.ts`'s preview helpers (`mintTrialSession`'s `kind = "preview"` default, `isTrialActive`, `trialRemainingSeconds`; `TRIAL_DURATION_SECONDS` still sets the hero teaser's TTL) and the app feed's preview-end handling. What it was, for the record: triggered when the player on `/watch/[show-slug]` requests its first token — `/api/playback-token` mints the `trial_session` cookie and `trial_sessions` row at that point, after verifying the show is published+ready. Since 2026-06-09 the player **autoplays on land** for capable sessions: a muted-autoplay capability probe (`lib/can-autoplay.ts`, runs only once the tab is visible) decides whether `started` flips on mount — capable sessions fetch the token immediately so the 60s clock starts together with actual playback (deliberate funnel-friction tradeoff, supersedes the 2026-05-31 click-play-only gate), while autoplay-blocked sessions (iOS Low Power Mode, strict Safari/Firefox settings) and background-tab lands keep the poster play-gate so the clock can't burn with zero frames rendered. Crawlers always stay gated (`userAgent().isBot` + a UA supplement in the watch page → `autoplay={false}`). A **pre-gesture 429** (the mount fetch losing the IP bucket to other landers) degrades to the poster gate, not the full-surface `RateLimitedNotice` — only a real tap surfaces the honest error. Constant: `TRIAL_DURATION_SECONDS` in `lib/trial.ts`.
- Trial creation is rate-limited at **10** per (`ip_hash`, `show_id`) per hour (`TRIAL_RATELIMIT_PER_HOUR` in `lib/trial.ts`; was 3 until autoplay-on-land 2026-06-09 — mints are per-land now, not per-play-press). The client IP is sourced from `x-vercel-forwarded-for` only — `x-forwarded-for` is appended-to by Vercel (not replaced) so the leftmost entry is attacker-controlled. Missing header → fallback to `"unknown"`, which puts all unidentified requests in one shared bucket (fail-CLOSED). `ip_hash = HMAC-SHA256(MUX_SIGNING_KEY_PRIVATE_KEY, ipBucket(client_ip))` — no raw IPs in the DB; the bucket (`lib/ip-bucket.ts`, #351) is the IPv4 address (an IPv4-mapped IPv6 one too) and, for IPv6, its **/64** (a client controls its whole prefix and could rotate addresses inside it for a fresh bucket; narrowing to /56 later is the one constant `IPV6_BUCKET_BITS`) — every per-IP limiter (trial mint, reminder capture, guest checkout, the `/ideas` brake) hashes through `hashClientIp`, which does the bucketing, so a new limiter cannot forget it. Cap exceeded → the free-tier tracking row is skipped and playback goes on (both token routes); the 429 with `Retry-After: 3600` belonged to the 60s preview mint and went with it in #462, so the player's `RateLimitedNotice` has no web source left (registry).
- **Subscriptions**: **three tiers since #537 (code 2026-12; on sale on matio.tv since 2026-12-11)**, one monthly interval each, charged at checkout — Standard **$14.99** (`STRIPE_PRICE_STANDARD`), Premium **$25** (`STRIPE_PRICE_MONTHLY`, the name kept; every subscriber before #537 holds it), Superfan **$49** (`STRIPE_PRICE_SUPERFAN`); a tier is offered iff its variable is set, so with only `STRIPE_PRICE_MONTHLY` the site sells exactly what it sold before. The list prices are `TIER_SPECS` in `lib/subscription-tiers.ts` (cents; Stripe stays authoritative for what is charged) — and the ONE price source every surface prints, through `formatTierPrice` (`lib/tier-offer.ts`): the paywall CTA, the chooser, `/subscribe`'s card (#470; the `subscribe.monthlyPrice` dictionary key is gone). The checkout's `amount_subtotal` drift warning is what catches a Stripe price that disagrees with the table. `subscriptions.tier` (the `subscription_tier` enum, NOT NULL DEFAULT `premium`, migration 0031) is written only by the mirror, from the price: env id → `metadata.plan=monthly` + `metadata.tier` → plan-only at exactly $25 = premium → the stored row's tier → `standard` for a new row, with a warn by ids. A portal tier switch updates the row in place (`tier` in the upsert's `values` and `set`) and reports no second Purchase; `subscribe_succeeded` carries `subscription_tier`. Checkout sells the tier from `/checkout?tier=<key>` via `resolveCheckoutPrice` (`lib/checkout-session.ts`) — still ONE line item, the tier's price; with ONE tier on sale an unoffered / garbled / case-variant / array value buys Premium silently; with MORE than one there is no silent Premium (#552) — `lib/checkout-gate.ts:checkoutGate` (pure, read through `lib/checkout-chooser.ts` by the `/checkout` page AND, right after the free-mode guard, by `createCheckoutSession` / `createWalletCheckoutSession`) sends a request with no exact offered key, or from an anonymous visitor, back to `/subscribe` with the validated `show`/`ep`/`resume` (+ an offered tier to preselect) before any Stripe call or checkout-intent event; the tier is never a price id and never goes into `subscription_data.metadata` or a return URL — only the "try again" links keep a non-default tier (hosted `cancel_url`, the guest builder's `/subscribe` fallback, `/subscribe`'s `/checkout` link). `InitiateCheckout` / `checkout_started` value = `tierValue(tier)` and `checkout_started` carries `subscription_tier`; Meta `content_ids` stays `["matio-membership"]` and the ChatGPT Ads `plan_id` `matio-membership-monthly` for every tier — only the value differs. An existing subscriber asking for a non-default tier is redirected to `/subscribe` (its «Manage subscription» → portal); with ONE tier on sale, without a tier to `/` as before; with MORE than one, a request with no tier or an unoffered one meets the #552 gate first and lands on `/subscribe` (its «already subscribed» card) — only an explicit `tier=premium` (every chooser link carries it) reaches the `/` bounce. After every create the builders log `checkout: tier price amount differs from the tier table` (ids + tier key) when `amount_subtotal` disagrees with `TIER_SPECS` — never blocking. The Stripe objects come from `pnpm stripe:tiers` (`lib/stripe-tiers-setup.ts`); ordering, rehearsal and rollback: [docs/runbooks/subscription-tiers.md](./docs/runbooks/subscription-tiers.md). Before #537: a single monthly plan at **$25/mo, charged at checkout** (#207, 2026-09-09) — no annual, **no trial and no intro fee**. Checkout sends ONE line item (the tier's price — `STRIPE_PRICE_MONTHLY` by default) built by `lib/checkout-session-params.ts:buildCheckoutSessionParams` — the same builder for the signed-in and guest flows, so what is sold and on what terms cannot drift between them; its test pins "one line item, nothing named trial". The sub is `status='active'` from day 0 and renews monthly. **Conversion value = the price actually charged**: Meta `Purchase` + PostHog `subscribe_succeeded` fire once, on the transition into an access-granting status, valued at the subscription item's `unit_amount` (`tierValue(tier)` for `InitiateCheckout`/`checkout_started` — `MEMBERSHIP_VALUE` = Premium's 25). The previous $1 / 3-day intro trial (2026-06-11 → 2026-09-09) is gone: `lib/checkout-trial.ts`, `STRIPE_PRICE_TRIAL_FEE` and the day-0-$1 reporting rule went with it, and the `next.config.ts` build guard now requires only `STRIPE_PRICE_MONTHLY`. Nobody was grandfathered because nobody was on the old price: at the switch the table held zero access-granting rows (a Stripe price change never re-prices existing subscriptions anyway — they keep the price they were created with). The guest checkout action is IP/hour rate-limited in-app (see Production context). Stored in `subscriptions` table; mirrored from Stripe via webhook (one source of truth). The `subscription_plan` enum still carries an `'annual'` value for any historical (pre-launch test) rows but no new row is ever written with it. The webhook is idempotent — every delivery claims its `event.id` in `stripe_events` before processing (inserted with `processed_at` NULL, stamped when the handler finishes — #515): a delivery of a PROCESSED event is a 200 with no work; one whose claim is unfinished and younger than the 10-minute lease is a 503 (Stripe retries); an unfinished claim older than the lease — a function killed mid-way, a lost connection — is taken over by one conditional UPDATE, so a crash can no longer swallow an event for good. A handler error still deletes the claim for a fast retry; a DELETE that fails twice is `STRIPE_WEBHOOK_ALERT claim stuck` (Sentry + log, event id and type). Operator rule: Resend in the Stripe Dashboard re-sends the SAME `evt_` id — delete its `stripe_events` row first. Partial unique index on `(user_id) WHERE status IN ('active','trialing','past_due')` guarantees at most one access-granting row per user; historic rows (status='canceled') stay. Every subscription gate also checks `current_period_end > now()` so a dropped `customer.subscription.deleted` webhook can't extend playback past the user's term.
- **Subscription gate**: all read sites (`/api/playback-token`, `/watch/[showSlug]`, `saveWatchProgress`) go through `hasActiveSubscription(userId)` in `lib/subscription-access.ts` — the two playback-token routes through its twin `activeSubscriptionTier(userId)` (#537): the same row (same `liveAccessCondition()`, same `updated_at desc limit 1`), selecting `tier`, so one query answers "may they watch?" and "at what quality?"; `hasActiveSubscription()`'s semantics are unchanged. `past_due` keeps the row's tier and with it the quality (owner decision F9). `ACCESS_GRANTING_STATUSES = ["active","trialing","past_due"]` — past_due grants access (Stripe is mid-retry on a failed invoice; locking the user out makes recovery via Customer Portal impossible). Stripe's `paused` status maps to `past_due` for the same reason. `unpaid` (every retry failed, Stripe no longer collects) maps to `canceled` — no access; paying the open invoice later restores it, and that return reports no second conversion. Because the row cannot tell `unpaid` from cancelled, account erasure asks Stripe about a `canceled` row whose period has not ended and cancels an open one at period end (`lib/erase-user.ts`); and a signed-in user whose sub is `unpaid` meets the paywall, whose `/checkout` sends them home (Layer 2 still counts `unpaid`, so no second sub is sold) — the surface is an owner decision, `docs/registry.md`.
- **In-site checkout (Embedded, 2026-06-14)**: both checkout entry points — the signed-in `/subscribe` CTA and the signed-out pay-first paywall CTA (and, since #462, the paywall's signed-in CTA) — are `<Link>`s to **`/checkout`** (`app/checkout/`), which renders **Stripe Embedded Checkout** (`@stripe/react-stripe-js` `<EmbeddedCheckout>`) in an iframe **on our domain** — the buyer never leaves `matio.tv`. `app/checkout/checkout-client.tsx` calls the unified `createCheckoutSession` server action (`app/checkout/actions.ts`) on mount; it resolves auth **server-side** and dispatches to `createAuthCheckoutSession` (signed-in) or `createGuestCheckoutSession` (guest) — the **same** session builders as before, with **all** prior config intact (the single line item — the tier's price, $25/mo Premium by default; `/checkout?tier=<key>` passes the raw key through, resolved server-side by `resolveCheckoutPrice`, #537; with several tiers on sale a request without an offered key, or from an anonymous visitor, is sent back to the `/subscribe` chooser first, #552 — `automatic_tax`, billing-address collection, ToS-withdrawal `consent_collection`, locale, and the full attribution/CAPI/guest-claim metadata). The only Stripe change is `ui_mode: "embedded_page"` (the pinned API version — `STRIPE_API_VERSION` in `lib/stripe.ts`, held to the installed SDK by `lib/stripe-api-version.test.ts` — names the value `embedded_page`, not the older `embedded`) + `return_url` instead of `success_url`/`cancel_url`; the action returns a `CheckoutSessionResult` (`lib/checkout-session.ts`) the client handles — `embedded` (mount the iframe), `hosted` (full-navigate to Stripe), or `redirect` (guard bounce via `router.replace`). After payment, `redirect_on_completion` defaults to `always` so Stripe sends the **top frame** to `return_url` (`/welcome` for guests, the watch path for signed-in) — the `/welcome` claim + webhook-mirror machinery is **untouched**. **Graceful degradation**: when `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` is unset (server `embeddedCheckoutEnabled()` false), the actions create a **hosted** session and `/checkout` full-navigates to `checkout.stripe.com` — the exact pre-embedded behavior, so a deploy missing the key never breaks checkout. NEXT_PUBLIC is build-time-inlined, so set the key in Vercel **before** the deploy that wants embedded. The checkout-intent events (Meta `InitiateCheckout` + PostHog `checkout_started`) still fire server-side inside the builders (now at `/checkout` mount, not CTA click); `signup_cta_clicked` still fires at the CTAs. **Webview caveat**: Embedded Checkout is an iframe to `js.stripe.com` — in restrictive in-app browsers (Instagram/Facebook), iframes + Apple/Google Pay can be flaky vs. a full hosted page; `OpenInBrowserHint` is kept on the pay-first paywall to nudge those users out to a real browser. Stripe Dashboard → Branding controls the embedded form's look (no client-side `appearance` API for Embedded Checkout). **One open Checkout Session per buyer (#217, 2026-09-15)**: the signed-in builders (`createAuthCheckoutSession` AND `createAuthWalletCheckoutSession`, both through `createSoleOpenSession` in `app/subscribe/actions.ts`) create the session **without an idempotency key** and then `checkout.sessions.list({customer, status:'open'})` + `expire` every other open session of that customer — create-then-sweep, so two same-instant creates cannot both see an empty list (whichever lists last expires the other); a sweep that cannot be completed expires the new session and throws (fail closed — a client secret is handed out only once the invariant is proven). The hour-bucketed `checkout:<userId>:<hour>:<digest>` key is GONE on the auth flow, on purpose: its digest hashed request snapshots (consent cookie, `capi_ip`, `attr_last_*`, the `resume` playhead, the wallet/embedded surface), so two tabs routinely got two keys and two live billable sessions — and next to the sweep a key is worse than none, because Stripe replays the CACHED first response for a key, `status:'open'` included, so a retry would get a dead session back for the rest of the hour with no way to tell. `customers.create` DOES carry `customer:<userId>` (two parallel first checkouts used to mint two customers; the users write-back was last-writer-wins and one session sat on a customer the row no longer named — paid, no access). Clients survive an expired session: the wallet's confirm error hides the slot and shows `checkout.walletFailed` (no re-arm — that would expire the checkout the buyer is paying in elsewhere); `/checkout` keeps the session id (`CheckoutSessionResult.embedded.sessionId`) and on every `visibilitychange`→visible AND every `window` `focus` (two same-instant creates can expire each other — the visible tab never gets a visibilitychange) asks `checkoutSessionState(sessionId)` (`app/checkout/actions.ts`, read-only, uncertainty answers `open`, and it answers only about the CALLER's session — signed-in: `session.customer` = the user's `stripeCustomerId`; guest: `client_reference_id` = the `checkout_claim` cookie; no binding → `open` before Stripe is asked, so an anonymous caller cannot make the server look up arbitrary `cs_…` ids) — `closed` swaps the dead iframe for the retry card with `checkout.expiredBody`; the retry is a reload, i.e. a fresh session, which in turn closes the newer one elsewhere (the tab the buyer is looking at is the live one). The sweep pages by re-listing the first page until `has_more` is false (10 rounds max, then fail closed) — a `starting_after` cursor would point at an object the loop itself just expired out of the filtered list. Removing the key also removed the only brake on session creation for a signed-in buyer (reloads / re-ticks each mint a session + `checkout_started`) — **closed by #227 (2026-09-15)**: `prepareAuthCheckout` runs the guest flow's hourly counter (`lib/checkout-rate-limit.ts:checkoutRateLimited`, the same `guest_checkout_attempts` table, key `user:` + HMAC(userId) with the trial salt — no Clerk id in the table) right after the auth guard and BEFORE `customers.create` / `createSoleOpenSession`, counted on every call, `AUTH_CHECKOUT_RATELIMIT_PER_HOUR` = 10 by default; over it `createAuthCheckoutSession` throws `CheckoutRateLimitedError` (`lib/checkout-session.ts`), which the `createCheckoutSession` dispatcher turns into a `{kind:'rate_limited'}` result (#233 — a code, because a thrown message is masked in prod; only that class, every other throw still rejects), and `/checkout`'s client shows `checkout.rateLimitedBody` ("try again in an hour") on the same card with NO retry button (a retry inside the hour only burns an attempt; every other failure keeps `errorBody` + `retry`) and the wallet answers `unavailable` (the slot simply does not render). Fail-open on a DB error like the guest brake, logged as `startCheckout: rate limited { userId }` — id only (log audit). `resume` stays in `return_url` and the `surface` param stays on `buildCheckoutSessionParams` (it picks the consent pair, not a key). Residual, accepted: a buyer who pays in tab A and, within the ~1s before Stripe lists the new subscription, creates AND pays in tab B — the mirror's partial unique index refuses the second row (manual refund). The guest flow, which has no customer to list by, got its own half of the invariant in #224 (see "Pay-first guest checkout"). Rationale + rejected designs: [ADR 0002](./docs/adr/0002-single-open-checkout-session.md).
- **In-place wallet button on the paywall (`WALLET_EXPRESS_CHECKOUT=1`, #210)**: Apple Pay / Google Pay rendered INSIDE the paywall overlay so a viewer who hits the wall pays without leaving the player. Surface is Stripe's `ExpressCheckoutElement` from **`@stripe/react-stripe-js/checkout`** driven by a **`ui_mode: 'elements'`** Checkout Session — note the enum: on the pinned API version (`STRIPE_API_VERSION`, `lib/stripe.ts`) the installed SDK names exactly `hosted_page` / `embedded_page` / `form` / `elements`; the old `hosted`/`embedded`/`custom` hard-error — at the API, not in `tsc`: the SDK's `UiMode` type ends in an open `| OtherString`. Deliberately the SAME Checkout Session object `/checkout` builds, from the SAME `buildCheckoutSessionParams` (now taking a `surface` discriminator), so price, `automatic_tax`, `billing_address_collection`, `customer_update`, `locale` and the whole `subscription_data.metadata` channel are byte-identical — `planFromPriceId` still resolves, Stripe Tax still persists on the subscription, and the webhook mirror / attribution / CAPI / guest machinery is **untouched**. `lib/checkout-session-params.test.ts` pins that the two surfaces differ in NOTHING but the consent pair. **The consent pair is the one thing that moves**: `custom_text` is hard-rejected under `ui_mode:'elements'` (verified against the live API — `400 … not supported with ui_mode: elements`) and `consent_collection`'s only renderer, `TermsElement`, is beta-locked in the installed SDK with zero options — so **one required checkbox of our own** collects BOTH the Terms acceptance (link to /terms) AND the EU/UK 14-day withdrawal waiver, in English since #445 (`subscribe.walletConsent`; /privacy is a notice link beneath it, never part of the "I agree"), and `subscription_data.metadata` records only `tos_version` (`lib/wallet-checkout.ts`). **No acceptance time in the record, on purpose (#214):** the exact moment is the session's own `created`, and a second clock in the record would be a second, contestable answer to the same question (the original second reason — a clock read rode the create params into the hour-bucketed idempotency digest — went with that key in #217). The tick is client-asserted — the server refuses a client that says "unticked" and cannot prove a human ticked. No new column and no new store on purpose (data minimisation — `/gdpr` data map); unlike the `capi_*` keys `tos_version` is **never scrubbed**. The checkbox necessarily precedes the session (an Element cannot mount without a client secret), which is also why this does NOT mint a Stripe session per wall impression — ticking the box is the intent signal. `InitiateCheckout` + `checkout_started` therefore fire at **confirm** time (`reportWalletCheckoutStarted`), keyed on the session id so Meta dedups, keeping the saved PostHog funnel's meaning. One pure rule decides whether the surface may exist at all — `resolveWalletGate` (`lib/wallet-checkout.ts`): payments off → redirect; flag off / no publishable key / **in-app browser** / anonymous / consent unticked → `unavailable`, which is a normal state where the paywall simply keeps its card CTA (Apple's Acceptable Use Guidelines want the wallet ALONGSIDE other methods, never replacing them). **v1 is signed-in only** — a guest wallet purchase also mints a Clerk account and a sign-in ticket from the wallet's email, i.e. the path the 2026-06-16 webview incident hardened; separate PR, registry row. Elements (unlike hosted Checkout) **requires payment-method-domain registration per hostname, separately in sandbox and live** — `matio.tv` is registered and active, `matio-staging.vercel.app` is not; there is no `/.well-known/` file step any more (Stripe dropped it in early 2025 — proof: matio.tv is active while that URL 404s), though `lib/staging-lock.ts` opens the whole `/.well-known/` prefix defensively since Apple re-verifies on the TLS-certificate lifecycle. Known limits, all in `docs/registry.md`: the owner has not yet picked among the five Lab variants (`lab/wallet-slot-variants.tsx`, ships A), Google Pay may be suppressed outright by `automatic_tax` without `shipping_address_collection` and is unproven on real Android, and on iPhone **fullscreen has no DOM overlay at all**, so the wall — and the button — only exist inline.
- **Pay-first guest checkout (`PAY_FIRST_CHECKOUT=1`, "invisible account", 2026-06-09)**: with the flag on, the paywall's **signed-out** CTA links to `/checkout`, which calls `createGuestCheckoutSession` (`app/subscribe/guest-actions.ts`) — a Checkout session with NO Clerk step (no `customer`/`customer_update`; Stripe creates the Customer from the email typed on the checkout form). The purchasing browser is bound to its session via the httpOnly `checkout_claim` cookie mirrored into `client_reference_id` (cookie reused across tabs, so every tab of one browser is ONE buying party). **One open session per guest buyer (#224, 2026-09-15)**: the create carries **no idempotency key** (the old `checkout:guest:<token>:<hour>:<digest>` hashed drifting snapshots — `resume`, `capi_ip`, `attr_last_*`, the consent cookie — so two tabs got two keys and two live billable sessions, and Stripe replays a key's CACHED `status:'open'` body long after a sweep killed the session); instead, right after the create, `claimSoleGuestSession` (`lib/guest-checkout-sessions.ts`) records the new id in `guest_checkout_sessions` under an **HMAC of the claim cookie** (never the value — the cookie is the /welcome sign-in-ticket binding) with ONE statement, `INSERT … ON CONFLICT DO UPDATE … RETURNING old.session_id` (Postgres 18: `old` is the conflicting row's pre-update value AFTER waiting on its lock, NULL on the insert path — verified on a local PG18 with two sessions; a `(SELECT …)` subquery in RETURNING reads the statement's START snapshot and answers NULL to BOTH parallel claims, which is the bug), and the previous id it hands back is expired by id through `expireIfOpen` (`lib/checkout-session.ts`, shared with the signed-in sweep: an `expire` refused because someone else closed it first is fine; still `open` after a failed expire propagates). Fail closed like `createSoleOpenSession` — a DB or Stripe failure in that step expires the new session and throws (an unrecorded session is one the NEXT creation can never find); and because the claim precedes the expire, a failed expire of a still-open previous session **rolls the claim back** (`rollBackGuestClaim` — `previous` written back with the same upsert, so the next checkout retries that same session; a rollback that displaces a third tab's id, or is itself refused by the DB, leaves one session open and unrecorded until Stripe expires it — logged by ids, ADR 0002 residual + registry). The per-IP brake stays `guestCheckoutRateLimited` (fail-open, anti-abuse). Rows self-prune after 24h (a Checkout Session's own maximum life) on 5% of claims — a technical key, not a `/privacy` window, so not in `lib/retention.ts`; data-map row. The `/checkout` refocus probe already binds a guest by `client_reference_id` = the cookie, so the second tab learns its session is dead the moment it comes back. `subscription_data.metadata` carries `guest=1` + `claim_token` + `trial_token` (the trial cookie, for exact-token trial→paid linkage) plus the usual attr_*/capi_*/ph_consent keys. **Claim** (`lib/guest-checkout.ts:claimGuestCheckout`, idempotent, THROWS on failure): resolve email from the Stripe customer → find-or-create the Clerk user (`createUser({skipPasswordRequirement:true})` — passwordless, email-code is the canonical credential) → upsert the users mirror with `stripeCustomerId` → link trials by exact token + stamp attribution from metadata. Runs from BOTH the webhook (`lib/subscription-mirror.ts` no-user branch — a throw rolls back the `stripe_events` claim so Stripe retries; never warn-and-return a guest sub) AND the `/welcome` success page (closes the webhook-vs-redirect race; both writers idempotent, whichever lands first wins). **The one exception to "never warn-and-return a guest sub" is an ERASED customer** (#164): both callers ask `isErasedCustomer(customerId)` (the `erased_customers` tombstone written by Clerk `user.deleted`) BEFORE the claim — the webhook consumes the event with a warn by id, `/welcome` redirects home — because `guest="1"` never leaves the metadata and the claim would otherwise re-create the Clerk user and the `users` row with the address. That check is data about one customer, not a payments-mode branch, and stays in the mirror/claim path. The **duplicate guard** lives in `mirrorSubscription`: a sub moving into access (a guest one, or a signed-in one returning from `unpaid`) whose user already holds another access-granting row is first RECONCILED (#515): Stripe is asked about that other subscription by id, and a row Stripe no longer holds live (canceled / unpaid / incomplete, or unknown) is closed with one UPDATE and the new subscription mirrored as usual — a stale row can no longer refuse a paying buyer; only when the other subscription really is live at Stripe is the new one NOT mirrored — loud `console.error` + Sentry by ids, manual refund (alert-only by design; never auto-refund from a webhook). The purchase side asks the matching question: every "already subscribed?" check (`prepareAuthCheckout` Layer 1, `/subscribe`, the guest pre-flight) is `liveAccessCondition()` (`lib/subscription-access.ts` — access-granting status AND `current_period_end > now`), so a stale row does not bounce its owner home; Layer 2 still asks Stripe (now including `paused`). `/welcome` mints a Clerk sign-in ticket (`signInTokens.createSignInToken`, 600s) **only when the `checkout_claim` cookie equals the session's `client_reference_id`** — the no-cookie/webview path degrades to email-code sign-in with a masked email, NEVER token minting (the URL-borne `session_id` is shareable; that cookie check is load-bearing security). Ticket consumed client-side via the signal-based `signIn.ticket({ticket})` + `signIn.finalize()` (`components/welcome/ticket-sign-in.tsx`). Lead/CompleteRegistration + signup_completed fire post-sign-in on /welcome (AFTER Purchase — funnel reorder: don't optimize Meta ad sets on Lead while the flag is on). **Unreachable from the player since #462**: an anonymous viewer never reaches the paywall any more (a `subscriber` episode is the sign-up wall for them; the paywall is for the signed-in), so the pay-first CTA no longer renders, and the flag's other job — skipping the expired-trial redirect — went with the trial branch; the flag, `/checkout`'s guest path, `claimGuestCheckout`, `/welcome` and the webhook mirror are untouched (in-flight purchases still complete; registry). With more than one tier on sale there is no guest checkout at all (#552): an anonymous `/checkout` goes to `/subscribe` (sign-up, then the plan chooser), keeping an offered tier for preselection. Flag off → everything falls back to the auth-first flow. **Clerk prod prerequisite: "Email verification code" sign-in must be enabled** (the created accounts have no password). Stripe's no-code Customer Portal login page is the account-less cancel safety net.
- **Subscribe surface**: with ONE tier on sale (production until the tier launch of 2026-12-11, and any environment where the two extra price variables are unset) `/subscribe` shows a single membership card — the price from `TIER_SPECS` via `formatTierPrice` (`$25`) / `month` / "Charged today · cancel anytime" — no plan picker (English only since #445). **With more than one offered tier (#537, #470)** the paywall's signed-in tier wall and `/subscribe` show the plan chooser `components/site/tier-chooser.tsx` instead — rows with one CTA ("Continue with Premium · $25/mo", the owner's phone option A) or a card per tier with its own button (desktop option B), switched by a CONTAINER query on the chooser's own box: on the wall rows below 834px wide or 520px tall, cards otherwise; on `/subscribe` (which scrolls) by width alone; the hidden layout is `display:none`. Every chooser link is `buildCheckoutHref` (`lib/tier-offer.ts`; with several tiers on sale (`multiTier`) every link names its tier, Premium included, #552 — with one, the default adds no `tier` param) with `prefetch={false}`. Perks are data (`tierPerks` / `tierSummary`); the greeting perks render only with `TIER_GREETINGS_ENABLED=1` — /terms §5 promises them regardless (2026-12-11 edition, #555: Premium one in-character greeting from Adrian & Victoria a month + personal greetings on request to maksym@, Superfan one more a month + request priority; delivered by hand by email, no delivery code; /privacy and /support say the same from `lib/tier-greetings.ts`, and `app/(public)/legal-embed.test.tsx` pins every greeting perk the chooser can show to a §5 sentence). Tier copy lives in the web-only `lib/i18n/tiers-dictionaries.ts`, never in `dictionaries.ts` (the app bundles that, and tier copy must not reach it — 3.1.1). The wallet slot is hidden in multi-tier mode (registry). A member on `/subscribe` sees `components/site/subscription-status-card.tsx`: one status line ("Active · next billing date …" / "Cancellation scheduled · access until …" / the past-due sentence), the plan's name only in multi-tier mode, "Manage subscription" and — only when `lib/billing-portal-config.ts:canChangePlan` holds (payments on, `STRIPE_PORTAL_CONFIGURATION` set, more than one tier offered, the row `active`/`trialing` and not cancelling) — "Change plan" (`/api/billing-portal?flow=plan`); both are plain `<a>` (#259). The same rule's first two parts add the plan-switch sentence to `/support`. The in-player paywall (`components/watch/paywall.tsx`) leads with **sign-up**, not pricing — the in-player CTA opens Clerk's `<SignUpButton mode="modal">` with `forceRedirectUrl=/subscribe?show=…`; its pay-first CTA reads `Become a member · $25/mo`. Signed-in non-subscribers skip the sign-up step via a direct `<Link>` to `/checkout` (since #462 — it was `/subscribe`), which since #470 names the price: "Subscribe · $25/mo" over "Charged today · Cancel anytime from your account." (single tier; multi-tier = the chooser above) — and since #462 they are the only viewers who reach the in-player paywall (an anonymous one meets the `SignupWall` first). `/subscribe` keeps working for its other entry points — the footer link and, for a signed-in non-subscriber, the profile menu's "Manage subscription" (`/api/billing-portal` sends them there); the site header has no Subscribe link since #549 (owner, 10.12.2026: subscription settings only behind the profile icon); in paid mode a SIGN-UP started from the header's sign-in pill lands on `/subscribe` (`signUpForceRedirectUrl`, `components/site/user-menu.tsx:headerSignUpRedirect`, `paymentsEnabled` a prop from `app/layout.tsx`, #552) — except on `/watch/*`, where the player's wall is the next step; a plain sign-in and free mode keep no redirect. Checkout's `line_items` is the single $25/mo price; it collects billing address (`customer_update.address: "auto"` when a customer exists, `billing_address_collection: "required"`), runs `automatic_tax: { enabled: true }` on a `tax_behavior=exclusive` price (so tax stacks on top of $25 — currently $0 until a Stripe Tax registration is added), and requires the EU/UK 14-day-withdrawal waiver via `consent_collection.terms_of_service: "required"` + `custom_text.terms_of_service_acceptance` (English since #445). `locale` is passed — always `en`, the site's only language since #445. The `/subscribe` CTA is now a `<Link>` to `/checkout` (in-site Embedded Checkout — see next rule), not a `<form action>` redirect.
- **Autoplay + instant auto-advance (2026-06-09)**: the watch player owns its first-play attempt in an effect (deliberately NOT `<MuxVideo autoPlay="any">` — playback-core's chain retries muted on ANY rejection including the AbortError from a user's own startup pause; ours retries muted **only on `NotAllowedError`**). A muted-fallback start shows a "Tap for sound" pill (gated on a loadstart muted-snapshot so a persisted media-chrome mute pref doesn't trigger it; the pill unmutes via the `mediaunmuterequest` event so the pref updates too). A fully blocked play (element left paused, **no signal**) is detected by a loadedmetadata/canplay+2s probe (loadedmetadata matters: iOS native HLS never reaches canplay while paused) that surfaces a tap-to-play overlay unless the pause was the user's own (`pause`-event ref). `trial_play_started` fires on the first `playing` frame, not token issuance — in the trial mode only, which no page renders since #462, so the saved PostHog funnels that open on it flatline (grain era #8, registry). At `ended` with an unlocked next episode (subscriber/member/free modes), the player advances **instantly on the same `<video>` element**: `EpisodePlayback` is keyed on a `mountKey` that only manual swaps bump, the `<MuxVideo>` key is a `refreshNonce` that only subscriber token-refreshes bump, and the advance changes `playbackId`+`token` together (the wrapper re-derives src in place). Element identity is load-bearing — WebKit's autoplay blessing is **per-element** and survives src changes but not remounts, so never reintroduce `key={current.id}`/`key={token}`. The next episode's token is prefetched 45s before the end (`PRELOAD_LEAD_SECONDS`) and a hidden muted `<MuxVideo display:none>` preloader warms ~30s of the next stream into the browser HTTP cache (Mux segment URLs are deterministic + cacheable ~a week; playlists are no-store but tiny). Per-episode state resets split three ways: refs in the `onEnded` handler, visual state in a render-phase `prevEpisodeId` adjustment (NOT an effect — `react-hooks/set-state-in-effect`; NOT `Date.now()` in render — `react-hooks/purity`), and everything else via the manual-swap remount. The legacy 60s trial kept the countdown card (its prefetched token would be dead on arrival; the preview ends at the paywall) — dead code since #462, no page renders `mode="trial"`. `episode_auto_advanced` fires per transition (PostHog).
- **Player end-states**: token-fetch failures branch into distinct overlays in `components/watch/`: `SignupWall` (403 `signup_required`), `Paywall` (any other 403 — since #462 that is `subscribe_required` for a signed-in non-subscriber; the trial-end variant, "Sign up to keep watching", is dead with the preview), `RateLimitedNotice` (429 → "Too many previews this hour" — no web token path answers 429 since #462, registry), `PlaybackUnavailable` (5xx / network / video decode error → "Try again"). A locked episode never reaches the fetch: the wall renders from the `tier` prop. The latter two used to all dump into the paywall, which framed infrastructure failures as a payment issue. The `<video>` element's own `error` event uses a rolling 10-second 3-error window before tripping `PlaybackUnavailable` — codes `MEDIA_ERR_DECODE` (3) and `MEDIA_ERR_SRC_NOT_SUPPORTED` (4) are terminal and flip immediately; transient `MEDIA_ERR_NETWORK` (2) gives Mux/HLS room to retry. A single buffer-stall on cellular shouldn't kill the player.
- **Token refresh**: subscriber tokens auto-refresh **60 seconds before expiry** (not at expiry). Mux validates the JWT `exp` per-segment-request, so a refresh exactly at the boundary races segment fetches that go out a hair late and 403s mid-playback. 5xx/network failures during refresh retry with exponential backoff (1s/2s/4s, 4 attempts total) before flipping to `PlaybackUnavailable`. The existing token keeps playing through the refresh window — we deliberately don't `pause()` while retrying. **Trial** tokens (60s TTL) are deliberately *not* refreshed: the refresh lead (60s) equals the whole TTL, so the old code re-armed every network round-trip in a tight loop (re-minting the token endlessly, and — since `@mux/mux-video-react` only re-derives its src on a `playbackId` change — never reaching the player); the player now schedules a single transition to the paywall at the trial token's expiry instead.
- **Watch-progress save** (`components/watch/player.tsx`) is gated on `document.visibilityState === "visible"` and flushes immediately on `visibilitychange`/`pagehide`. Without the gate, mobile users lost up to 10s of progress every time they backgrounded the app and burned battery on hidden tabs.
- **Billing portal**: `/api/billing-portal` is the single entry point — it does auth + customer lookup + Stripe billingPortal session + 302 in one server hop. A Stripe customer alone does not open it (#515): the signed-in checkout creates the customer before any payment, so the route first looks for any `subscriptions` row of the user (canceled counts — invoices) and, without one, asks Stripe (`subscriptions.list`, the mirror can lag or refuse); nothing there → `/subscribe` (paid mode) or `/`. Any failure on the way (Stripe, the DB, the Clerk sync) is logged by id + error class, sent to Sentry, and lands the viewer on `/support` instead of a bare 500; every exit is `no-store`. The Clerk user menu's "Manage subscription" item links straight to it; no `/account` page exists. **Plan switching (#537)**: an API-created portal configuration via `STRIPE_PORTAL_CONFIGURATION` — optional; unset = the default configuration, the call exactly `{ customer, return_url }`, and unsetting it (+ redeploy) is the rollback; read only while payments are on (a payment surface — free mode keeps the default). `?flow=plan` deep-links to the plan-switch screen (`flow_data.subscription_update`) on the person's live row. A `StripeInvalidRequestError` steps down instead of stranding the subscriber: the configuration without the deep link (warn `billing-portal: plan flow refused`, ids + code), then the default configuration (warn + Sentry warning, tag `fallback:portal_default`); any other error → `/support` as before. The configuration is written only by `pnpm stripe:tiers`, which never touches the account's default configuration (Dashboard-managed: cancel at period end). A downgrade at period end is a subscription schedule; `subscription_schedule.*` is deliberately not subscribed — the phase change updates the subscription and the mirror follows. Account erasure releases such a schedule only if Stripe refuses the cancel (`lib/erase-user.ts`).
- **Admin role**: set via DB column `users.role`, never via Clerk metadata alone. `proxy.ts` does the lookup on every `/admin/*` request via a module-scoped 5-second cache; `requireAdmin()` does it again inside actions (cache-free) for belt-and-braces.
- **Auth gating**: `proxy.ts` sends unauth'd `/subscribe(.*)` requests to Clerk's **sign-up** page (not sign-in) — most paywall conversions are first-time users; Clerk's sign-up page still links to sign-in for the minority case. Admin routes keep `redirectToSignIn` since admins already have accounts. **Authorized parties (#100)**: `clerkMiddleware` gets `authorizedParties` from `lib/authorized-parties.ts` — built at deploy from the environment (`VERCEL_PROJECT_PRODUCTION_URL` + `NEXT_PUBLIC_APP_URL`) plus the hard-pinned `SITE_URL`, applied only on `VERCEL_ENV === "production"` deployments: prod → `https://matio.tv` + `https://www.matio.tv`, staging → `https://matio-staging.vercel.app` (+ the same matio.tv pair, harmless there), **Vercel previews and localhost → `undefined`** (preview URLs are per-commit and cannot be listed; a fixed list would sign the reviewer out). Garbage in a variable is skipped; `SITE_URL` is always in the list because a valid-but-wrong value would otherwise sign all of prod out (`TokenInvalidAuthorizedParties` is not a handshake reason). The installed `@clerk/backend` (3.18.1 since #242 — the same `!azp || !authorizedParties.includes(azp)` check as 3.17.1) rejects a token with NO `azp` when a list is set, so on **`/api/v1/*` only** the per-request options callback withholds the list when the header token has no `azp` — the app's native `@clerk/expo` tokens — reading the header **exactly as Clerk's `parseAuthorizationHeader` does** (case-sensitive `Bearer`; when Clerk finds a header token it verifies that, never the cookie — a looser reading would let a cookie session skip its `azp` check). Everywhere else the list always applies; a browser-minted token (always with `azp`) replayed as a Bearer is still held to it. Never hard-code the rest of the list, never apply it on previews, never widen the exemption beyond `/api/v1`.
- **One language on the site — English (#445, 2026-10-12; owner: «убрать опцию испанского языка на сайте совсем»)**: the website renders English only (and so does the app since #447 — see "Mobile app"). `lib/i18n/server.ts` keeps `getLocale()` (always `"en"`, `SITE_LOCALE`) and `getDict()` (`{ locale: "en", t: en }`) as the one place a server component / action / route handler asks for the language — no `Accept-Language` negotiation, no `locale` cookie (nothing writes it any more; the `setLocale` action, `lib/i18n/shared.ts`, the `LocaleProvider` context and the header/footer/`/ideas` switcher are gone), no `x-matio-locale` header. Client components call `useT()` (`lib/i18n/client.tsx`, now a plain function returning `en`). `global-error.tsx` imports `en` directly. PostHog no longer registers `locale` / `locale_source` and `unregister`s the stale persisted pair on load. `lib/i18n/dictionaries.ts`: `Dict = typeof en`, and `en` is the only export — the Expo app went English-only too (#447), so the `es` half the app had kept (`SharedDict`, `dictFor`), `Locale` / `SUPPORTED_LOCALES` and `lib/i18n/negotiate.ts` are gone; the app's `useT()` (`mobile/src/i18n/locale.ts`) is `AppT = Dict & { app: AppDict }`. Copy that only the site renders (`ideas-dictionaries.ts`, the legal pages, /about, /press, the reminder email) is English only. Admin's ru/en is untouched (see "Admin locale"). See [architecture → Locale resolution](./docs/architecture.md#locale-resolution-i18n).
- **The retired `/es` URLs (#445)**: from 2026-07-24 to 2026-10-12 the indexable set had Spanish twins under `/es` with reciprocal hreflang. They were indexed and linked from ads, so `proxy.ts` answers **every `/es` and `/es/*` with a permanent 308 to the bare path, query kept** (`?utm_*` / `?fbclid` reach the English page, which does the cookie work; nothing is written on the redirect itself) — a redirect, not a rewrite, so a crafted `/es/admin` just lands on `/admin` and meets its gate. The split is `lib/seo.ts:stripLocalePrefix`. No page emits `alternates.languages` any more (each sets `alternates: { canonical: canonicalUrl(path) }`), the sitemap lists each route once at its bare URL, `websiteJsonLd.inLanguage` is `"en"`, `og:locale` is `en_US` with no alternate, and `/llms.txt` says English. App builds from before #447 open the legal pages as `/es/terms?embed=app` for a viewer who chose Español; that lands on the English document through the same 308. The app itself builds no `/es` URL since #447 (`localizedPath` is gone). `pnpm test:locale` covers the URL helpers.
- **Clerk UI locale**: `ClerkProvider` in `app/layout.tsx` always gets `enUS` from `@clerk/localizations` (#445) — sign-in/sign-up modals, the UserButton menu and validation copy are English.
- **Admin locale (admin panel only)**: the admin panel has its own locale system in `lib/i18n/admin-*` — **Russian by default**, English via the RU|EN toggle in the admin nav (`components/admin/locale-switcher.tsx`). Own `admin_locale` cookie (1y, httpOnly:false, written by `setAdminLocale` + optimistic client mirror — the pattern the public switcher used until #445); no Accept-Language/geo detection (admin is internal). Completely separate from the public site language (English only since #445): flipping it never touches the visitor-facing language. Russian is written first and English mirrors it — since #512 the two blocks of `lib/i18n/admin-dictionaries.ts` are rewritten together (the EN dict no longer reproduces the panel's original hard-coded copy), and `en: AdminDict` makes a key missing from one block a compile error. Server components use `getAdminDict()` (`lib/i18n/admin-server.ts`, React-`cache()`d); client components use `useAdminT()` under `AdminLocaleProvider` (mounted in `app/admin/layout.tsx`). Russian pluralization (3 forms) lives inside the dict's count functions (`ruPlural`) — never reintroduce `n === 1 ? "x" : "xs"` ternaries in admin copy. `components/admin/ui.tsx` is **universal** since #512 — no dictionary read, no hooks, copy arrives as props, so server pages and `"use client"` forms import the same primitives; the two async readers that fetch their own labels (`DangerPanel`, `EpisodeStatusBadge`) live in the server-only `components/admin/ui-server.tsx`, and a client component uses their `*View` twins from `ui.tsx` with labels from `useAdminT()`. `components/admin/charts.tsx` is still **server-only** (it calls `getAdminDict()` internally — don't import it from a client component). Server-action `throw new Error` messages stay English on purpose (masked in prod anyway).
- **Admin UI contract (#512, 2026-12-05)**: the panel is ONE tool, and every admin screen is built from the same parts. **Primitives** — `components/admin/ui.tsx`: `adminButton({variant, size})` (a class for `<button>` AND `<Link>`; `primary`, the gold pill, once per view), `AdminPageHeader` (`crumbs` = the ancestors, outermost first, + `crumbsLabel`; the old `backHref`/`backLabel` are gone), `Panel`, `Field` (`htmlFor`, `hint`, `error`), `Badge` (tones green / red / amber / gold / neutral), `EmptyState` (what is missing + the action that fills it), `Spinner`; never a hand-rolled class string or a pasted copy of one of them. **Formatting** — every date, number, percent, age and duration goes through `lib/admin-format.ts` with the admin locale (`getAdminDict()`'s `locale` / `useAdminLocale()`), all dates UTC and marked so; never a bare `toLocaleString()` (it formats by the SERVER's locale) or an ISO slice. **Selects** — every Base UI `<Select>` gets `items` on its Root (a value→label record or `{value,label}[]`), or the closed trigger prints the raw value / UUID (`status-select`, `orientation-select`, `access-select`, both `fork-panel` selects; pinned by tests against the real `components/ui/select`). **Destructive actions** go through `ConfirmDeleteButton` — a Base UI AlertDialog with a pending state that submits the `<form>` it sits in, its message naming the row and what goes with it; there is no `window.confirm` in the admin (the unsaved-changes question is `UnsavedGuard`, the same dialog shell), and a delete is never the nearest control to a row's main click target. **Feedback** — an edit form says it saved: `SaveBar` on the long forms (show, actor), `TypedActionForm`'s `savedLabel={t.formSubmit.saved}` on the rest (edit forms only, never a create form); a pending action disables its button; an error is inline, typed, in the admin's language (see the `throw new Error` bullet in "What NOT to do"). **Shell** — every page exports `generateMetadata` returning `{ title: t.pageTitle.<key> }` (static, no DB read; the layout's template adds the suffix); a detail page calls `notFound()` for an id that fails `lib/is-uuid.ts:isUuid` BEFORE any query (a malformed uuid is a 22P02 → the masked error page); `loading.tsx` exists at `app/admin`, the show page and the season page, and **never under `app/admin/analytics` or `app/admin/careers`** — their filters navigate to the same page with new search params, and a boundary there would swap the whole page for a skeleton on every click; a server page never hands a FUNCTION that is not a server action to a client component (Next refuses it at render and a tree-inspection test cannot see it — the list pages assert `functionProps(el)` is `[]`, `lib/test-support/server-tree.ts`). The shell's root `<div>` in `app/admin/layout.tsx` carries three classes that are contracts, not styling: `scheme-dark` (native scrollbars, date pickers and select popups drawn for a dark page), `ph-no-capture` (PostHog's replay block class — the replay masks text but records ATTRIBUTES, and the applications pages render candidates' profile URLs as hrefs) and `lang={locale}` (the root `<html>` says `en`). **Colour** — status is the three tokens `admin-green` / `admin-amber` / `admin-red` (`text-`/`bg-`/`border-`, admin-only by convention, pinned on the token sheet), never the literals they replaced and never `text-rust` for error or danger TEXT: rust on espresso is below AA contrast (it stays fine for borders). `tools/qa/no-magic-styles.sh` does not scan `components/admin`, so this is held by review. Text never below `text-cream/55` or 11px; every interactive element has a visible focus ring and a ≥32px hit area. **Lab** — the admin's client components have stories under `Admin/…` (a story that reads the dictionary wraps in `AdminLocaleProvider`, which calls `useRouter` and therefore needs `parameters.nextjs.appDirectory: true`; no `golden()` — the admin has no screenshot baselines). The Lab-first five-variants rule was **waived for this one redesign** by the owner's direct request (2026-12-05) — a later visible admin change goes through the Lab like any other.
- **Actors (2026-07-09)**: a global actor roster (`db/schema/actors.ts`,
  migration 0021) + per-show cast; public `/actors/[slug]` (indexed; its /es
  twin 308s here since #445) and admin `/admin/actors/**`; hover-card chip on the
  show page (touch taps navigate — no tap popup); avatars live in Blob; actors
  are hard-deleted, not soft-deleted.
- **Vertical player**: `shows.orientation` (pgEnum, migration 0018) switches
  the watch player's chrome — one engine, branched chrome
  (`components/watch/vertical-chrome.tsx` vs the horizontal transport), gated
  by `lib/use-vertical-layout.ts` (vertical && viewport ≤768px). Any player
  edit has to be checked in both orientations.
- **Branching video (2026-09-06 #143 schema + admin; 2026-09-07 #144 the
  player)**:
  Bandersnatch-style forks. **A branch is an ordinary `episodes` row** with
  `branch_of_episode_id` set (self-FK, `SET NULL`; migration 0024 —
  expand-only, no contract phase), so the whole upload / webhook / token /
  progress / tier pipeline works on it unchanged; the edges live in
  `episode_choices` (`from` CASCADE, `to` RESTRICT, unique `(from,
  position)`, partial unique `(from) WHERE is_default`). **The meaning of an
  episode's edge set is its SIZE** (`lib/branching.ts:resolveNextStep`): ≥2
  rows = a fork (the parent's `fork_prompt_en/es` is shown for
  `fork_window_seconds` (3–30) before the end; targets MUST be branches of
  that parent), exactly 1 = a silent auto-transition (how a branch
  reconverges; any ready episode), 0 on a branch = an ending, 0 on a regular
  episode = today's linear `episodes[idx + 1]` — one schema covers v1
  reconvergence, multiple endings and nested forks. Prompt and labels are
  VIEWER copy → es/en on the rows (not ru/en, not `dictionaries.ts`); the
  web reads the English since #445, yet the admin still requires both
  (registry).
  **Branches are hidden from every public list**: the show page + its JSON-LD
  `numberOfEpisodes`, `getOrderedReadyEpisodeIds` (funnel positions, the
  app's positional gate — a branch id resolves to position 0), the
  watch page's `accountUnlocks` count, the home hero's "first
  episode" + episode count, the reminder-email picker + `sendShowReminders`
  (a branch answers `episode_invalid` — its reminder deep link would be
  dead), and every list the watch player renders (see the player paragraph
  — the Player's `episodes` prop itself KEEPS the branches, playable but
  unlisted). A branch is **not a release**:
  both `released_at` stamps (publish action + Mux ready webhook) skip it, so
  no pulse marker / release-retention row appears for it.
  `lib/continue-watching.ts` leads a FINISHED branch on to its single silent
  continuation (one extra query, only when a branch row is present) instead
  of dropping the show from the rail, and resumes an UNFINISHED branch under
  its PARENT's number (a `parent_episode` self-join alias in both candidate
  queries — the tile reads "Ep. 2" for branch 902, like the player). The mobile `/api/v1` excludes a branch-bearing
  show WHOLESALE (`linearShowsOnly()` in `lib/api/v1.ts`, WHERE-only in
  `catalog` + `shows/[slug]`, and a filter on `continue`'s tiles since #288;
  DTOs untouched). **`deleteSeason` deletes the
  choices pointing INTO the season first, in the same transaction** — the
  RESTRICT FK is checked per cascaded row, so a branch placed before its
  parent or a cross-season fork otherwise fails the cascade with 23503 and
  the masked generic error.
  **Admin**: the episode page's "Branching" panel (`components/admin/
  fork-panel.tsx` → ONE action, `upsertEpisodeChoices`, bound by the page and
  passed in as the `action` prop; typed `AdminFormState` codes rendered
  inline — never throws for what an owner can get wrong; the only throw is
  the (episode, season, show) chain guard; since #512 removing an option is
  local to the panel and written by Save — `deleteEpisodeChoice` is gone) —
  branch-of select (hidden-input idiom; it does not offer the episode's own
  branches or their descendants — `lib/branching.ts:branchDescendantIds` —
  and `validateForkDraft` answers `branch_parent_invalid` for such a parent),
  prompt es/en, timer, ≤3 options with target + default radio (a target that
  cannot be picked is disabled with the reason in its label), live per-locale
  preview; branches numbered **900+**
  by convention (hint only — `unique(season_id, number)` stays). **Publish
  guard**: `updateShow` with `status=published` runs `validateBranchGraph`
  (DFS from every listed ready episode) and refuses `publish_fork_incomplete`
  (prompt with <2 options) / `publish_branch_not_ready` /
  `publish_choice_target_not_branch` / `publish_branch_cycle` — on EVERY
  published save, not only the draft→published edge. Since #512
  `publish_branch_cycle` also covers a loop that closes through the linear
  run: the guard follows the player's implicit step (a listed ready episode
  with no choice of its own leads to the next listed ready one), over a run
  it orders itself by (season number, episode number) — the caller's query
  has no ORDER BY. `deleteEpisode` on a
  choice target answers the typed `episode_is_choice_target` (#195) — one
  `isChoiceTarget` read in `lib/branching-db.ts`, shared by the episode page
  (which hides the button and says why) and the season page's delete form
  (which has no edge data); the RESTRICT FK stays as the safety net. Where a
  real delete ends is bound by the page (`after: "stay" | "season"`): the
  episode page redirects to the season list (its row is gone), the season
  page stays on `revalidatePath` — a server-action redirect remounts the
  subtree and would wipe the neighbouring add-episode form. The throw registry at
  the top of `app/admin/actions.ts` lists every `throw` that deliberately
  remains — forged-post guards only.
  **Player (#144, `components/watch/player.tsx`)**: the watch page delivers
  ALL ready episodes (branches included — the `isNull(branch_of_episode_id)`
  filter is gone) plus each one's `episode_choices` as a `PlayerEpisode` DTO
  with `branchOfEpisodeId` / `forkPrompt` / `forkWindowSeconds` / `choices`
  (prompt + labels picked on the server via `englishFirst` — English, the
  Spanish row copy only as a fallback for a half-typed row, #445;
  the player reads no locale for row copy). The shell resolves
  `lib/branching.ts:resolveCandidates(current, episodes)` → `fork` (options
  + default) / `next` (linear run or a branch's silent reconvergence) /
  `end` — the `find(...) ?? episodes[0]` over a FILTERED array would restart
  the show from episode 1 the moment a branch id arrived by `?ep=`, which is
  why the branches stay in the array. **Everything shown by position reads
  the LISTED run** (`listedEpisodes` / `listedPosition` / `displayNumber` /
  `listedAncestor`): the episodes overlay, prev/next transport, counts, the
  wall target; a branch prints its parent's number ("Ep. 2" throughout a
  fork on episode 2, never "Ep. 902"), its prev is its parent (the v1 way to
  choose again), and the position-keyed funnel events keep the server's
  meaning (a branch is position 0 — so the Meta Lead check
  `currentPosition === 1` can never fire on a branch). **Prefetch is
  per-candidate** (`prefetches` map + `prefetchAttemptedRef` set): every
  candidate's token from `PRELOAD_LEAD_SECONDS` out; hidden preloaders —
  the default (or single follower) at `preload="auto"` as before, a fork's
  other options only while the prompt is open at `preload="metadata"`, a
  pick promoted to `auto` in place (the wrapper forwards `preload` via
  `setPreload`, no remount); all preloaders keep the HARD-CODED
  `disableTracking`/`disableCookies`/no-`envKey` form. **The prompt**
  (`components/watch/fork-choice-overlay.tsx`, body-portaled like every
  overlay, one for both chromes; Lab-first variant A of five —
  `lab/fork-choice-variants.tsx`, `Lab/Fork choice`) opens from the fourth
  `timeupdate` consumer (skip-intro shape, `el.ended` + snapshot guards)
  while `duration − currentTime ≤ fork_window_seconds`; **its countdown IS
  the video clock** (whole seconds; a pause pauses it; nothing ever pauses
  the video), the pick lands in `forkChosenId` (changeable until the end;
  a seek back out of the window closes the prompt, the pick survives), and
  the transition is the existing gapless `onEnded` path with `target =
  pick ?? default ?? next` — same `<video>`, playbackId + token together,
  no new `key`. The subscriber token-refresh remount is HELD (`refreshHoldRef`,
  polled before the fetch and again before `setRefreshNonce`) while the
  prompt is open or the end is < 15s away — but only for a PLAYING element
  and never longer than `REFRESH_HOLD_MAX_MS` (longest window + 5s) from the
  timer firing: the flag is rewritten only by `timeupdate`, so a paused
  element would otherwise hold until the token expired (test: "the token
  refresh is held on a PLAYING element…"). PostHog: `fork_choice_made
  {show_slug, episode_id, choice_position, is_default, timed_out}` fires at
  the parent's `ended` BEFORE the target branches (so a wall or the trial
  card still record the choice), `episode_auto_advanced` on the gapless path
  only (its `to_episode` is 0 for a branch); no Meta event. The "next"
  of a fork parent is its default on the transport's next button (and was
  on the trial's up-next card, dead since #462).
  Deferred (registry): the owner's live pick among the five variants, the
  device measurement behind the `metadata` preload trade-off, overlays in
  element fullscreen (pre-existing), re-choose on seek-back, choice stats,
  mobile support, the paid-mode trial-mint rate limit. Rationale and
  rejected designs: [ADR 0001](./docs/adr/0001-branching-video-graph.md).
- **Mux re-upload safety**: `createMuxUpload` only creates the upload URL and never clears the episode's playback fields. Since #537/#470 it asks for `new_asset_settings.max_resolution_tier: "2160p"` on every upload — a ceiling, not a target: a 1080p file stays 1080p; a 4K master is stored at 4K (pinned by `app/admin/mux-upload.test.ts`). Two numbers in this path are anti-regressions, not decoration: `uploads.create({ timeout: 86_400 })` (`app/admin/actions.ts` — Mux's one-hour default doesn't survive a multi-GB master and filled the account with `timed_out` uploads, #130), and upchunk's `retryCodes: [0, 408, 429, 500, 502, 503, 504]` + `attempts: 10` + `dynamicChunkSize` capped at 20MB (`components/admin/upload-widget.tsx` — the default list has no `0`, and a dropped connection is exactly status 0, so every network hiccup used to kill the upload on the FIRST try, #131). **Replacing a live episode's video never takes it off the site (#542).** All of it lives in `lib/episode-asset.ts` (server-only, db + Mux injected): every write is ONE conditional UPDATE by primary key whose WHERE keeps it safe against a stale pre-read and a parallel delivery (Mux sends out of order, retries for 24 h, duplicates), and each write is a pure model + a Drizzle builder whose SQL text its test pins. *Playable* = `status = 'ready'` AND a playback id; the invariant, checked after every step of every timeline (`-t "never nulls a playable row"`), is that a `ready` row always has its playback id. Two nullable columns carry a replacement in flight (migration 0032): `mux_pending_upload_id` (PU) and `mux_pending_asset_id` (PA) — R (nothing pending), R·U (PU: upload started, no asset yet), R·P (PU + PA: Mux transcoding), R·F (PA alone: the new version errored, the old video still live). **PU is written at CREATE time, before a byte is sent** (`startReplacement`, only on a playable row) — so a short clip's `ready` can never beat the bookkeeping; in R·P a second upload is refused before Mux is called (`replacement_in_progress`), and starting another upload in R·U supersedes the first (the last upload STARTED wins — never upload two files into one episode at once). A Mux event is the replacement when its asset is PA, or its `upload_id` is PU, or — the payload has no `upload_id` and PA is still empty — the asset's own `assets.retrieve` (3 s, no retries) shows `upload_id` = PU and `passthrough` = the episode; that GET failing is the route's only non-2xx besides the signature (503, Mux redelivers). `created` records PA; `ready` **promotes** — asset, playback id (signed only — a public id fails the replacement), duration, `mux_resolution_tier` and the cleared PU/PA in ONE write, with a log line `mux: episode video replaced` (ids + the duration delta) and a Sentry warning when the length moved by more than 2 s; `errored` → R·F, the old asset stays live. **A replacement is not a release**: promotion never stamps `released_at`; the legacy ready path stamps it only when its write matched AND the pre-read status was not `ready` (a redelivered ready of a live row stamps nothing). A row that is NOT playable keeps the pre-#542 ("legacy") meaning, now atomic: `ready` fills an empty or the same asset id, `errored` never touches a playable row, `created` fills an EMPTY `mux_asset_id` on a row still `processing`, and an asset that is neither the row's nor its pending one is refused with the re-point warn (the anti-spoofing guard — an operator-editable passthrough must not re-point another episode). The upload widget calls `markEpisodeReprocessing(episodeId, uploadId, replacing)` from upchunk's `success`: its own PU → record the asset and settle it at once (`settleKnownAsset`: ready → promote, errored → R·F); someone else's PU → `superseded`; a row that became playable during a legacy upload → adopted as a replacement only when this tab did not start one; a not-playable row → `markLegacyReady` (+ the first-release stamp) / `markLegacyErrored` / `markLegacyProcessing` by what Mux says about the asset (`uploads.retrieve`, trusted only when its `passthrough` is this episode; the ASSET id is stored, never the upload id). **(`processing`, asset) means "transcoding"; (`processing`, no asset) means "never had a video"** (#512 — `episodes.status` defaults to `processing`). The ways out of a stuck replacement are two typed actions on the episode page: «Проверить в Mux» (`reconcilePendingVersion` — asks Mux about PA, or about the upload in R·U: an errored / cancelled / timed-out upload clears PU) and «Отменить новую версию» / «Скрыть» (`discardPendingVersion(episodeId, shownPA)` — clears PU/PA only while PA is still the one the admin saw; losing the race to a promotion answers `promoted`). The widget polls `router.refresh()` every 30 s while a replacement is pending (viewers are unaffected), every 10 s on the legacy path (after its own upload, #136, and on a revisit to a (`processing`, asset) row, #512), up to 60 min, then asks Mux once and says «Mux не подтвердил готовность» if it still is not done; it reads `episodeStatus`, `assetId` and the three pending/duration props from the page — removing any unhooks it. The episode page and the season list show the replacement badge and the live quality (4K / 1440p / 1080p / 720p / «нет данных» — a NULL tier is an asset readied before 0032, at most 1080p). **Nothing in code deletes or cancels anything at Mux**: a superseded asset may still play in an open tab for up to an hour, in the app's cache or as a reminder email's 90-day still — cleanup is a registry row with a date and a filter, joined against our rows, never a sweep of the shared account. **Viewer side**: `/api/playback-token` names the `playbackId` its token was signed for in every 200 (no leak — the token's `sub` carries it), and the player uses that id together with the token at all five sites (initial fetch, refresh — on the refresh's own nonce remount, prefetch, gapless advance, preloader; a response without the field keeps the page's id — an old deployment), so a viewer mid-episode moves to the new video at the next token refresh from the same second; a resume or refresh-restore past the end of a shorter new cut lands 5 s before its end (`lib/resume-position.ts:clampResumeToDuration` — no `ended`, no auto-advance, no `completed`), `GET /api/v1/progress` answers the same clamped position, and intro marks past the current end are hidden in both DTOs (`introMarksWithin`; the stored marks are untouched). Operator rule: re-upload the same cut only — progress, retention buckets, intro marks and the fork window are not migrated (registry). All four admin actions answer typed results (`createMuxUpload` → `mux_unavailable` / `replacement_in_progress` / `start_failed`), so the widget shows its own copy and never a masked `err.message`; only the forged episode id is still a throw.
- **Show artwork (poster/hero)**: drag-and-drop in the show form uploads **client-direct to Vercel Blob** — `components/admin/image-upload-field.tsx` calls `upload()` from `@vercel/blob/client`, which gets a scoped token from `/api/admin/upload-image` (`handleUpload`; admin-gated via `getCurrentAdmin()`, image content-types only, ≤15 MB, pathname pinned to `shows/(poster|hero)-*`, `addRandomSuffix` so nothing is ever overwritten). The file bytes never touch our functions (same philosophy as the Mux/upchunk video path — sidesteps the ~4.5 MB body limit). The returned URL lands in the existing `posterImageUrl`/`heroImageUrl` form fields, so `createShow`/`updateShow` persist it unchanged; `updateShow` best-effort `del()`s the previous Blob object when artwork is replaced/cleared (scoped to our Blob host — legacy same-origin `/shows/*.png` values are left alone and still work) — but only for an artwork field the form actually SENT (#512): a key absent from the FormData is left out of the write and its file is not deleted, an empty string still clears; the field submits its value through a hidden input, and the show form refuses to save while an upload is in flight — a mid-upload save used to wipe the live poster. The browser checks the type and the 15 MB cap before uploading (`lib/artwork-upload.ts` — a copy of the route's two constants, which are the ones that bind). The URL input remains as a fallback for same-origin paths; arbitrary external hosts will throw in `next/image` on the public pages (not in the `remotePatterns` allowlist).
- Playback always goes through `/api/playback-token` → signed Mux JWT. Subscriber TTL: 1 hour (auto-refreshed). Trial TTL: `min(remaining, TRIAL_DURATION_SECONDS)`.
- **Campaign attribution**: `proxy.ts` reads `?utm_source / utm_medium / utm_campaign` on every non-admin request and writes two cookies — `attribution_first` (90d, write-if-absent) and `attribution_last` (30d, overwrite). Helpers in `lib/attribution.ts`. **Both writes are gated on `hasMarketingConsent(cookie_consent)`** — without consent the UTM params still flow through the request but aren't persisted to cookies, so we never drop tracking on any visitor before they've accepted the banner — **and since #466 the two cookies are READ only under the same consent** (`lib/attribution.ts` → empty snapshot otherwise), so a leftover pair from the old geo default is never stamped into a row before the visitor answers (and the banner expires such a pair on mount — `hasStaleConsentRecord` — so it cannot outrank the real first touch after an «Accept all»). **An «Accept all» on the landing itself keeps its campaign (#513)**: the banner writes the yes in the browser and makes no page request, so it then POSTs only the page's `utm_source`/`utm_medium`/`utm_campaign` + `fbclid` (`consentAttributionUrl`, `lib/cookie-consent.ts`) to `/api/consent/attribution` — an empty 204 route; `proxy.ts` sees the yes and the campaign on that one request and writes the cookies itself, so it stays the ONLY writer (not a server action — one that sets a cookie re-renders the page; not `router.refresh()`). A visitor who answers only after leaving the landing URL loses that landing's campaign — nothing is stored before the answer. The cookies are snapshotted at each funnel milestone: `trial_sessions.attribution_*` (six cols) on first play via `mintTrialSession`, `users.attribution_*` on `/subscribe` render via `applyUserAttribution`, and `subscriptions.attribution_*` at Stripe Checkout creation via `subscription_data.metadata` → webhook `mirrorSubscription`. Subscription attribution is **never overwritten on conflict** (renewals would otherwise erase the original conversion campaign months later, when no UTM cookies are present). `clean()` runs every UTM value through `normalizeUtm` (`lib/utm.ts` — trim + lowercase + strip every char outside `[a-z0-9_-]`, keeping the 100-char cap) before persisting, so case drift / encoded spaces / stray junk don't fragment campaigns (numeric Meta `{{campaign.id}}` values pass through unchanged). Admin analytics renders two side-by-side per-campaign tables — first-touch is the default and the right cut for "is this awareness channel working?" since Matio's funnel is delayed-conversion; last-touch is the comparison view for reconciling with Meta/Google dashboards. **Free-mode addendum (2026-07-06)**: `/subscribe` (the historical `applyUserAttribution` + trial-linking surface) redirects home in free mode, so the watch page's signed-in gated branch now runs `applyUserAttribution` too. **Since #462 in both modes**: the paid-mode paywall's signed-in CTA goes straight to `/checkout`, past `/subscribe`, so the watch page is where every signed-in non-subscriber is stamped (idempotent — first touch write-if-NULL). Without it every free-mode signup reads "(direct)".
- **Tracked links + dual-mode dashboard (2026-07-06)**: `/admin/links` generates shareable UTM links for social posts, stored in `marketing_links` (target path + UTM triple; **partial unique on the active triple** — archive frees it). Link stats need NO new instrumentation: `lib/tracked-links.ts` canonicalizes the triple with the SAME `normalizeUtmSource`/`normalizeUtm` the attribution pipeline uses (byte-identical or stats never match — never add a second normalization layer), and `loadTrackedLinks` matches sessions/signups on the **first-touch** triple (`kind='episodes'` only). Target paths are lowercased (App Router matching is case-sensitive). Since #512 the byte identity is pinned by `lib/tracked-links.test.ts` (the same raw inputs through both normalisers, plus the round trip through the attribution cookie), and the generator says when a target will not open: a link may still be created to a draft, but the form warns and the table badges a `/watch|/shows/<slug>` target as unpublished or missing (`lib/link-target-health.ts`). `/admin/analytics` branches on `paymentsEnabled()`: **free mode** = organic funnel (Sessions → Played → 2+ → 3+ eps, all `kind='episodes'`-scoped incl. the campaign table), sources rollup, tracked-links panel, per-show depth cards (`loadFreeShowDepth` — ALL shows, not just tier-gated), 2-metric trend; **paid panels are stubbed** (`loadDashboard(f, paymentsOn)` resolves dead queries to zeros — previews/conversions/subs/MRR/donut/episode-funnels render only when `PAYMENTS_ENABLED=1`, nothing deleted). `loadTrackedLinks` degrades to `[]` on a missing table (42P01) so a premature deploy can't 500 the dashboard — but the migrate-before-deploy order still applies.
- **Episode reminder emails (Resend, 2026-07-13)**: the series-end overlay (last episode's `ended`) captures an email into `show_reminders` via `subscribeToShowReminder` — unique `(show_id, email)`, site locale + hashed IP snapshotted per row, published-show check, works signed-out, **rate-limited at 10 new rows per (hashed IP, rolling hour)** (`REMINDER_RATELIMIT_PER_HOUR` — an unlimited anonymous write would let garbage addresses flood the ledger and tank sender reputation when dispatched). A **resubmit re-arms the reminder** (conflict path sets `notified_at` back to NULL, refreshes locale, coalesce-backfills `user_id`) — "notify me" after an already-dispatched episode means the NEXT one; `created_at`/`ip_hash` keep original values so re-arms don't consume rate-limit budget. Dispatch is deliberately **manual**: the "Episode reminders" panel on the admin show edit page posts to `sendShowReminders` (`app/admin/reminder-actions.ts`), which announces one *ready* episode of a *published* show — claims pending rows in batches of 100, up to 50 batches per click — one press can dispatch up to **5,000 emails** (mind Resend's free tier: 100/day; the two numbers live in `lib/reminder-dispatch.ts`, which the panel's confirmation dialog quotes too — a `"use server"` file may export only async functions) — by stamping `notified_at` (`UPDATE … WHERE id IN (SELECT … FOR UPDATE SKIP LOCKED)` so concurrent clicks claim disjoint rows), renders the email via `lib/reminder-email.ts` (English for every row since #445 — `show_reminders.locale` is still written, as `en`, and no longer read; its CTA reads «Watch now — free» only when the episode costs nothing — `lib/episode-access.ts:isFreeOfCharge`: any episode with payments off, a `free` or `member` one with them on — and plain «Watch now» for a paid-mode `subscriber` episode, #513), batch-sends through Resend (`replyTo` maksym@; idempotency key = `show-reminder/<episodeId>/<sha256 of the SORTED claimed row-id set>` — an identical retry dedupes for 24h regardless of RETURNING order, a changed composition mints a new key instead of 409-wedging; `batchValidation: "permissive"` so one Resend-rejected address fails only its own item — those rows stay STAMPED and are error-logged, never re-queued, or a permanently-bad address would wedge every future send; since #512 the action's result carries their number as `rejected`, in the `ok` and the `error` states, and the panel reports it — `no_pending` is answered only when the FIRST claim is empty, so a backlog whose every address was rejected reads `ok, sent 0, rejected n`), and **un-claims the batch on a failed send** — `notified_at IS NULL` must always mean "still owed an email". Every email carries a footer unsubscribe link (`/unsubscribe` confirm page — never deletes on GET, mail scanners prefetch) plus RFC 8058 `List-Unsubscribe`/`List-Unsubscribe-Post` one-click headers (POST `/api/email/unsubscribe`); both paths verify an HMAC token (salt = `MUX_SIGNING_KEY_PRIVATE_KEY`, same reuse as trial IP hashing) and unsubscribing hard-deletes every `show_reminders` row for the address. `RESEND_API_KEY` unset = graceful degradation: the capture form keeps storing, the admin panel shows a connect hint, nothing throws. Watch links deep-link `?ep=<episode id>` with a normalizeUtm-clean `utm_source=email` triple so email sessions segment in attribution. Both `console.error` paths run Resend's message through `redactEmails` and log `show_reminders.id`, never the address (Resend quotes the rejected address in its error text — #132; do not "simplify" back to raw `e.message`). Reminders are the only app-sent email — Stripe receipts and Clerk auth codes remain those services' own.
- **Story ideas (`/ideas`, #297, 2026-09-27)**: a public, indexed landing (`/ideas`, English only since #445 — `/es/ideas` 308s here; trimmed header: the logo alone, not sticky — it scrolls away with the page and never turns into the frosted bar, #362; background = the landing's own photo `public/ideas/hero.jpg`, anchored on the heroine for phones, unless `?show=<slug>` names a show with a hero — then that hero, #370) where a fan sends a text-only pitch — a continuation of a published series or a brand-new one — with a name or pen name and an email; no account, no files. `submitIdea` (`app/(public)/ideas/actions.ts`) **never throws and never rejects**: honeypot (`website`) → a silent `{ok:true}` with nothing written; `validateIdeaInput` (`lib/idea-submission.ts`, the SAME rules the client form runs) → typed codes; then ONE `try/catch` around the brake, the show lookup and the insert — a failure logs and reports `{ name, code }` only (`describeDbError`, the driver's message quotes the story). The brake is `checkoutRateLimited("idea:" + HMAC(IP), 10/hour)` — an IPv6 client counted per /64 (it can rotate addresses inside it); the IP lives in that counter, never on the row. `idea_submissions` has **no `user_id`, no `ip_hash`, no country** on purpose; the consent record is the row itself + `terms_version` (`IDEA_TERMS_VERSION`, stamped server-side, bumped on ANY wording change of the Terms or the three ticks) + `created_at`; idempotency is the natural key `(email, content_hash)` with `ON CONFLICT DO NOTHING` answering the same `ok` (the stored `marketing_opt_in` is what the success card reports). Everything personal is reached **by the lowercased address**: `eraseUser` — for its three deletion-time callers (the Clerk `user.deleted` webhook, `pnpm erase-user --apply`, the app's «Delete account» `/api/v1/account/delete`, #309) — deletes the rows before `DELETE FROM users` (no FK — only that explicit step erases them); its fourth, LATE caller (`lib/user-mirror.ts`, #380 — a new account's `users_email_unique` conflict whose holder Clerk 404s) deletes address-matched ideas and reminders only from BEFORE the new account's creation and skips the Stripe address search, because by then the address is the new account's — so an address-keyed erasure on that path is deliberately not complete; the art. 15/20 export reads them, `unsubscribeEmail` resets `marketing_opt_in` (the ideas stay), retention deletes every row 24 months after `created_at`. Admin `/admin/ideas` is read + delete only (no edit, no `?email=` in any URL). **No emails in v1** — neither a confirmation nor a studio notification; tick 3 is collected with no sender (registry). Analytics: consent-gated PostHog `idea_submitted {idea_kind, show_slug}` + browser Meta `SubmitApplication {content_category}` — no CAPI, no `Lead`, nothing typed; **no `console.*` in `components/ideas`** (the PostHog replay records the browser console). The Idea Submission Terms and the /privacy ideas section are a DRAFT pending counsel (#168) — ads on `/ideas` wait for the lawyer and for the owner's check that Meta AAM / GA4 automatic user-data detection is off (registry). Copy lives in `lib/i18n/ideas-dictionaries.ts` (English only; the Spanish translation is in git history, and rows sent under it carry `locale = 'es'`), not `dictionaries.ts`.
- **Careers (`/careers`, #376, 2026-10-15)**: a public, indexed, English page (design variant A of the "Matio Careers" canvas, "WE ARE / HIRING." over `public/about/hero.jpg`; the trimmed /ideas header — the logo alone, not sticky; a "Careers" link in the site footer; in the sitemap) with TWO roles defined in code — `lib/careers.ts` (AI Creator, Sales & Distribution Manager; `location` / `employmentType` null = the fact row is not drawn, nothing is invented — registry) — and ONE application form for both: role (segmented picker; a card's Apply or `?role=<id>` preselects), full name, email, where based, optional LinkedIn, a portfolio link (required for AI Creator only), 0–4 social profiles (`@handle` or link), About you (≤2,000 code points), an 18+ tick; links are stored only as `http:`/`https:` (`lib/job-application.ts:isHttpLink`, checked on the server). `submitJobApplication` (`app/(public)/careers/actions.ts`) has the `submitIdea` contract: never throws, honeypot `website` → a silent ok with nothing written, the same pure rules → typed codes, then ONE try/catch around the brake (`checkoutRateLimited("job:" + HMAC(IP bucket), 5/hour)`) and the insert; a failure logs `{ name, code }` only. `job_applications` has no `user_id`, no `ip_hash`, no FK; idempotent on UNIQUE `(email, position, content_hash)` + `ON CONFLICT DO NOTHING`. GDPR as for ideas: `eraseUser` deletes the rows by the lowercased address before `DELETE FROM users` (all four callers; the late #380 one only rows from before the new account), the art. 15/20 exports and `pnpm -s erase-email` / `export-email` read them by address, retention deletes every row 6 months after `created_at` (`/privacy` §6 "Job applications", a DRAFT pending counsel with §2/§3/§8 — #168). Admin `/admin/careers` is read + delete only (`?position=` filter, no address in any URL; links clickable only for http(s), `rel="noopener noreferrer nofollow ugc"`). No emails in v1; PostHog `job_application_submitted {position}` under consent, no Meta event; **the Meta Pixel and GA4 are not loaded on `/careers` until #341** (owner's option (а): `proxy.ts` stamps `x-matio-ad-pixels: off`, `app/layout.tsx` skips those two loaders, `lib/ad-pixels.ts`; consent, PostHog and the ChatGPT Ads pixel untouched; the footer's Careers link is a plain `<a>`, because only a document load re-renders the layout); **no `console.*` in `components/careers`**. **Migration 0029 must reach production before the release that carries this code** — `eraseUser` deletes from the table, so account erasure would 42P01 without it. Deferred (registry): vacancy CRUD, the roles' facts, candidate statuses, emails, `/careers/<id>` pages + `JobPosting` JSON-LD, counsel.
- **Meta Pixel + Conversions API**: consent-gated advertising measurement. The browser pixel (`components/site/meta-pixel.tsx`) only injects `fbevents.js` after `cookie_consent.marketing === true`; the banner's accept/reject broadcasts `CONSENT_CHANGED_EVENT` so it loads/halts without a reload. **Multiple browser pixels** are supported: `META_PIXEL_IDS` (`lib/meta-pixel-events.ts`) = primary `NEXT_PUBLIC_META_PIXEL_ID` + comma-separated extras from `NEXT_PUBLIC_META_PIXEL_IDS`; `meta-pixel.tsx` runs one `fbq('init',…)` + one `<noscript>` img per pixel, and every `fbq('track',…)` (no pixel arg) fires to all of them, so each call site hits every pixel. Browser events (`lib/meta-pixel-events.ts` → `fbq`) follow the **2026-06-10 funnel mapping** (started watching → ViewContent, reached paywall → Lead, started checkout → InitiateCheckout, subscribed → Purchase): `PageView`; `ViewContent` fires on the watch player's **first playing frame** (any mode, once per player mount — moved off `/shows/[slug]` because ad traffic lands directly on `/watch` and never fired it there; the show page keeps only the PostHog `show_viewed`) with `{content_type:"product"}` and nothing else — **no payload our code builds names a video (#466, VPPA)**: no show or episode title, slug or id in a Meta event's custom data, in any CAPI `custom_data` / `event_source_url` (the checkout events report `/subscribe` or `/checkout`, never the `/watch/<slug>?ep=…` the buyer came from; `content_ids` is the plan, `["matio-membership"]`) or in a ChatGPT Ads event's params — pinned by tests on the real call arguments (GA4 has no custom events: no `trackGA` call site) — and Meta's **automatic configuration is off in code**: `meta-pixel.tsx` runs `fbq('set','autoConfig',false,id)` above every `fbq('init',id)` (left on, fbevents.js sends SubscribedButtonClick with the clicked button's text — episode titles in the /watch overlay — and Microdata with the page's title / OpenGraph / JSON-LD; pinned by `meta-pixel.test.tsx`; Automatic Advanced Matching is a separate setting it does not touch). PostHog and Mux Data are processors and keep the show. **The page URL is not covered**: the pixels attach it to every request (Meta's `dl`), so `ViewContent` and `Lead`, both fired on `/watch/<slug>?ep=<episode id>`, still tell Meta the show and the episode — as do `PageView`, `CompleteRegistration` when the account materialises on the watch page, the ChatGPT Ads `page_viewed` / `subscription_created` on the signed-in checkout return to `/watch/<slug>?ep=…&cs=…`, and GA4's `page_view`; a counsel question in `docs/registry.md` (#168); `Lead` fires when a viewer **finishes the first episode of a show** (2026-07-19 remap; the player's `ended` handler in `components/watch/player.tsx`, `currentPosition === 1`, `{content_category:"first_episode_finished", content_type:"product"}` — the hooked-viewer signal, browser-side twin of the dashboard's North-Star deep-watch metric; neither wall fires Meta events anymore — wall impressions are PostHog-only), once per browser via the historical `matio:fb:lead` localStorage flag (Lead ≈ unique hooked prospects; mode-agnostic, so it works identically in free, gate, and paid eras); `InitiateCheckout` fires server-side from both checkout actions (paywall CTA for guests, `/subscribe` submit signed-in); `CompleteRegistration` (no Lead) still fires at account materialization (first authed `/subscribe` or post-sign-in `/welcome`), deduped per user on the historical `matio:fb:creg:` flag. Server-side CAPI (`lib/meta-capi.ts`, plain `fetch` to graph.facebook.com — **no SDK**) fires **`Purchase`** from the Stripe webhook on the *transition into* an access-granting status only (guards renewal double-counts), `event_id=sub.id`, with SHA-256 email/external_id + the `_fbp`/`_fbc`/IP/UA captured at checkout. Those match params ride through Stripe `subscription_data.metadata` (`capi_*` keys + a `capi_consent` sentinel) exactly like UTM attribution — set in `startCheckout`, read back in `mirrorSubscription`, written on INSERT only — **and erased from Stripe right after the Purchase moment** (#165): `mirrorSubscription` ends with a best-effort `subscriptions.update` setting `capi_fbp/fbc/ip/ua` to `""` (Stripe deletes a key set to the empty string; `capi_consent` stays — a flag, not data) once the row is access-granting or the sub is terminal at Stripe, never while it is still `incomplete`; the predicate is "keys still present", so a failed scrub is retried by the next event whose payload carries them and a genuine renewal costs no call. The raw IP is the only one the project ever stores, and it must not outlive the event. Subscriptions from before this: `STRIPE_SECRET_KEY=… pnpm stripe:scrub-capi` (dry-run by default, `--apply` to erase; never reads `.env.local`). `_fbc` is also derived from `?fbclid` in `proxy.ts` under the same consent gate. CAPI is best-effort (never throws, 3s-bounded) so a Meta outage can't roll back the webhook idempotency claim. `sendCapiEvents` **fans out to every pixel that has its own token**, in parallel: primary (`NEXT_PUBLIC_META_PIXEL_ID` + `META_CAPI_ACCESS_TOKEN`) plus each extra in `NEXT_PUBLIC_META_PIXEL_IDS` paired with `META_CAPI_ACCESS_TOKEN_{n}` (2-based, by position) — same never-throws/3s-bounded contract, webhook unchanged. Extra pixels **without** a token stay browser-only. Env: `NEXT_PUBLIC_META_PIXEL_ID` + `NEXT_PUBLIC_META_PIXEL_IDS` (public), `META_CAPI_ACCESS_TOKEN` + `META_CAPI_ACCESS_TOKEN_{n}` (secret), optional `META_CAPI_TEST_EVENT_CODE` / `META_GRAPH_API_VERSION`. No DB migration — match params are carried in Stripe metadata, not new columns.
- **Mux Data + engagement analytics**: Mux Data (watch-time / unique viewers / QoE) is wired onto the watch `<MuxVideo>` and hero `<MuxPlayer>` via `envKey={NEXT_PUBLIC_MUX_DATA_ENV_KEY}` (public token). **Consent-gated**: `lib/use-marketing-consent.ts` (live `cookie_consent.marketing` via `CONSENT_CHANGED_EVENT`) → the players pass `disableTracking`/`disableCookies` and omit `envKey` unless the key is set AND consent is given, so no beacons/viewer-id cookies fire pre-consent (this also closed the AUDIT.md H2 pre-consent leak). Leave the env key blank to keep Mux Data fully off. The admin analytics dashboard (`app/admin/analytics/page.tsx`) also derives **approximate** engagement from `watch_progress` (completion rate, avg % watched, avg watched/viewer, per-show viewers/completion) + trial preview depth from `trial_sessions.last_position_seconds` — approximate because `position_seconds` is the last-saved resume playhead, not cumulative watch time. For **real** watch-time it has a "Watch time · Mux Data" panel that pulls totals (watch time, views, unique viewers) + per-show breakdown from the **Mux Data API** server-side (`lib/mux-data.ts`, Basic auth, cached 5 min, hero excluded via `filters[]=!player_name:matio-hero`). That needs a separate **secret** token with Mux Data: Read — `MUX_DATA_API_TOKEN_ID`/`MUX_DATA_API_TOKEN_SECRET` (distinct from the public env key and the video token); unconfigured → a connect hint, never breaks the page. The Mux panel renders in its **own `<Suspense>` island** (`MuxDataSection`) and the API fetch is bounded by `AbortSignal.timeout(3500)` — the external call must never gate the DB-backed sections. **Dashboard metric grains (2026-06-06; grain shift 2026-06-09)**: autoplay-on-land changed what a `trial_sessions` row means — since 2026-06-09 rows (both kinds) mint when a **visible, autoplay-capable session lands** (playback starts in the same moment), not when the user presses play; blocked-autoplay sessions still mint on tap. Pre/post series aren't comparable (third grain era after the 2026-05-31 click-play fix). Every trial metric is `trial_sessions.kind`-scoped — the acquisition funnel / depth histogram / "Превью" KPI are `kind='preview'` only (free-tier rows aren't 60s-capped and used to inflate them; preview positions are also `LEAST`-capped at 60 in queries AND clamped at the save source in `app/watch/actions.ts`); the conversion cohort + campaign-table "Sessions" count both kinds; the trend chart has a separate free-tier metric. The campaign table is **flow-grain**: Subs/MRR = subscriptions *created in range* (access-granting), plus a "Wall %" engagement column (preview ≥55s OR `signup_wall_at` reached) — the buy/kill signal while conversion volume is tiny. The "Subs" filter scopes the status-mix donut (`statusSet` → `inArray`). Time-series granularity auto-coarsens past `MAX_SERIES_BUCKETS` (750) so hourly×all-time can't truncate the chart. Range scans are indexed: `trial_sessions(kind, started_at)` + `subscriptions(created_at)` (migration 0016). **Pay-first adaptations (2026-06-10)**: the Signups KPI / trend / campaign column scope to `users.signup_origin='clerk_signup'` (guest-checkout accounts are created AT purchase and would double-read "New subs"; `signup_origin` added in migration 0017, stamped `'guest_checkout'` by `claimGuestCheckout` on insert only); the campaign table's "Wall %" episodes-kind arm has a **positional fallback** (`furthest_episode_number >= last free position`, via `loadLastFreePositions` — the `signup_wall_at` stamp is member-tier-only and never fires on member-less shows like post-retier thunder-lady); the per-show episode funnel renders **tier-adaptively** (member stages hidden when `memberCount===0`, wall stage relabeled to the subscription paywall); `/welcome` emits `welcome_signin_succeeded/failed` + `welcome_fallback_shown(reason)`. The 7 saved PostHog funnels were redefined same day (no `/subscribe` step; conversion = `trial_play_started → checkout_started → subscribe_succeeded`) — see docs/posthog-funnel.md.
- **Funnel analytics (PostHog)**: consent-gated PostHog EU Cloud for funnel measurement (where visitors drop, which campaigns convert). `components/site/posthog-provider.tsx` dynamically imports `posthog-js` only after `cookie_consent.marketing === true` (same pattern as the Meta Pixel); on withdrawal, `opt_out_capturing()` + `reset()`. Sign-in stitches the person with `identify(userId)` — the Clerk id and no person properties, no email (#466; persons identified earlier carry `{email}`, which the main session removes through the PostHog API after #466 merges). Autocapture OFF; feature flags OFF on purpose (`advanced_disable_feature_flags`, #295 — the project has none, and `/flags` would still ship `distinct_id` + person properties on every `identify`/`reset`; never `advanced_disable_flags`, which also kills remote config and with it replay + heatmaps); curated named events (`lib/posthog-events.ts`): `$pageview` (fired manually on every route change — App Router doesn't trigger posthog-js's default), `show_viewed`, `trial_play_started`, `paywall_shown`, `signup_cta_clicked`, `signup_completed`, `checkout_started`. Server-side `subscribe_succeeded` fires from the Stripe webhook via `posthog-node` `captureImmediate` (`lib/posthog-server.ts`), under the same `metadataHasCapiConsent` guard as CAPI. Ingestion reverse-proxied through `/ingest` (Next.js rewrite) to bypass ad blockers; `/ingest` excluded from the `proxy.ts` Clerk matcher. Session replay + heatmaps enabled, all inputs/text masked (attributes are not — an `href` is recorded as is). **Not on the admin panel or `/unsubscribe`**: neither document mounts the loader (the `x-matio-ad-pixels` stamp, `lib/ad-pixels.ts` — see Cookie consent), and a document loaded on either never starts the SDK even if a `router.refresh()` mounts the loader there later (#529); a public document that reaches `/admin` or `/unsubscribe` by a client-side link never starts the SDK there, sends no `$pageview` for such a page, pauses replay until the way out (`stopSessionRecording` / `startSessionRecording()` with no override) and its `before_send` drops any event carrying such a page's URL in a property (`$snapshot` excepted). UTM values are **normalized** to match the app: a `before_send` hook in `posthog.init` runs auto-captured `utm_campaign/utm_source/utm_medium` (and thus the derived `$initial_utm_*` person props) through the same `normalizeUtm` rule as `lib/utm.ts`; the saved "Ads funnel" breakdown insights use the matching HogQL `replaceRegexpAll(lower(trim(properties.utm_campaign)), '[^a-z0-9_-]', '')` (the hook is forward-only, the HogQL also fixes history). Live "Ads funnel" dashboard (EU project, id 714865): overall (`/watch` landing) + by-UTM-source + by-UTM-campaign + `/shows`-landing variant. Env: `NEXT_PUBLIC_POSTHOG_KEY` (public, build-time), `NEXT_PUBLIC_POSTHOG_HOST=/ingest`, `POSTHOG_HOST=https://eu.i.posthog.com`. All blank → PostHog fully off. See [docs/posthog-funnel.md](./docs/posthog-funnel.md) for the funnel recipe.
- **ChatGPT Ads pixel (OpenAI `oaiq`, 2026-09-03)**: consent-gated advertising measurement, same pattern as the Meta Pixel and GA4 — `components/site/openai-pixel.tsx` injects `oaiq.min.js` (loaded directly, **no npm SDK**) only after `cookie_consent.marketing === true`, sharing the layout's `initialConsent`. OpenAI's SDK has a first-class consent switch: on withdrawal the loader calls `oaiq('consent', false)` (halts every ping; the SDK persists the denial in its own `__oaiq_consent` cookie) and stops its own calls via `consentRef`; a re-grant calls `oaiq('consent', true)`. The SDK defaults consent to TRUE at init — acceptable only because we never init before consent. `page_viewed` is measured by the snippet on load and by the loader on App-Router route changes (the SDK fires nothing on navigation by itself). **The campaign conversion is `subscription_created`** (`type: plan_enrollment`) — the event the owner configured in OpenAI Ads Manager — and its placement follows the mode (2026-09-04): **free mode** → `components/site/complete-registration-pixel.tsx` at account materialization (`plan_id: "free-membership"`, `event_id: signup:<userId>`) because creating an account is the only plan enrollment that exists; **paid mode** → `components/site/purchase-pixel.tsx` on the checkout return — `/welcome` for pay-first guests (session verified PAID server-side, amount = `session.amount_total`) and the watch page / home for signed-in buyers, where `app/subscribe/actions.ts` appends `cs={CHECKOUT_SESSION_ID}` to `return_url` and `lib/checkout-return-verify.ts` verifies that session at Stripe exactly like /welcome does for guests — completed, PAID, and its customer = THIS user's `stripeCustomerId` (a forged or foreign id yields nothing, so the beacon cannot fabricate conversions) — then runs the idempotent `mirrorSubscription` inline (closing the redirect-before-webhook race for signed-in buyers) and renders the beacon on every watch branch (`plan_id: OAIQ_MEMBERSHIP_PLAN_ID`, `amount`/`currency` = what Stripe actually charged, `purchaseKey`/`event_id` = the **subscription id** — the same key Meta CAPI uses, so a future OpenAI Conversions-API call dedupes by construction). In paid mode a registration reports `registration_completed` instead (`paymentsEnabled` prop). Every beacon is once-per-key via localStorage and burns its flag only under LIVE consent. Only documented fields go into params — the SDK rejects unknown ones. `debug` is on only in `development`. Env: `NEXT_PUBLIC_OPENAI_PIXEL_ID` (public/build-time) — **blank → fully off**; **set on 2026-09-04** in the prod project (Production + Development; Preview deliberately skipped) and in the staging project (verified baked into the staging build) — prod picks it up at the next release build. Helpers in `lib/openai-pixel-events.ts` (`measureOaiq` / `onOaiqReady`, no-ops until loaded). Cookie policy (`/cookies`) lists `__oppref` / `__oaiq_consent` and names OpenAI Ireland Ltd.
- **Google Analytics 4**: consent-gated site analytics, same pattern as the Meta Pixel — `components/site/google-analytics.tsx` injects `gtag.js` (loaded directly, **no npm SDK**, like `fbevents.js`) only after `cookie_consent.marketing === true`, sharing the layout's server-parsed `initialConsent` so an already-consented returning visitor is tracked on first paint. The tag can't be unloaded once injected, so on withdrawal it (1) flips GA's `ga-disable-<id>` kill-switch so gtag stops sending **all** hits incl. the otherwise-unstoppable cookieless Consent-Mode pings, (2) pushes a **Consent Mode v2** `gtag('consent','update', …'denied')`, and (3) stops emitting via `consentRef` — together the real equivalent of Meta's `fbq('consent','revoke')` (Consent Mode 'denied' alone only drops cookies, it keeps beaconing). `page_view` is sent on App-Router route changes (the inline `config` fires the first one; `trackedPathRef` avoids the double-count). Env: `NEXT_PUBLIC_GA_MEASUREMENT_ID` (GA4 `G-…`, public/build-time) — **blank → GA fully off** (loader renders `null`). Helpers in `lib/ga-events.ts` (`trackGA` / `onGAReady`, no-ops until loaded). Cookie policy (`/cookies`) lists `_ga`/`_ga_*` and names Google Ireland Ltd.
- **Cookie consent (every country, #466)**: the banner is for **every visitor, everywhere** — nothing marketing-related (Meta Pixel, the CAPI `capi_consent` sentinel, GA4, PostHog, ChatGPT Ads, Mux Data, the attribution cookies, `_fbc` from `?fbclid`) runs until an explicit "Accept all". Until 2026-10-19 consent was geo-aware: outside the EU/EEA/UK/CH `proxy.ts` wrote `cookie_consent` (`marketing:true`) itself on the first request and forwarded it to the render, so the Americas saw no banner; the owner dropped that after a legal-risk review (VPPA, CIPA, UK GDPR) — `marketingConsentRequired()` / `CONSENT_REQUIRED_COUNTRIES` are gone and `proxy.ts` neither writes nor forwards a consent record, nor reads `x-vercel-ip-country` for it. **`CONSENT_VERSION` is 2**: the auto-granted v1 records cannot be told apart from explicit ones, so every v1 cookie parses to `null` (`parseConsent`) — the banner asks once more, and every loader (they all take the layout's one server-side parse or `readConsentFromDocument`), `hasMarketingConsent` gate and attribution read treats the visitor as undecided until they answer. Expected cost, accepted: measurement outside Europe drops to consenting visitors (PostHog grain era #9, registry). `components/site/cookie-banner.tsx` (mounted in root layout) renders a bottom bar when no valid `cookie_consent` cookie is present — on every page but the admin panel, whose documents mount neither the banner nor the four third-party loaders (`proxy.ts` stamps an admin's request `x-matio-ad-pixels: admin`, `lib/ad-pixels.ts`; `/unsubscribe` is stamped `trackers-off` — its URL carries the subscriber's address — and keeps the banner). The stamp is per document, so each loader also guards itself with the same path rule (`isTrackerFreePath`, `lib/use-tracker-free.ts`, #529): a document loaded on a tracker-free page never loads a third-party SDK, even after a `router.refresh()` mounts the loaders, and elsewhere nothing is sent while the current path is tracker-free. Two buttons of the same size side by side ("Essential only" / "Accept all") make refusing one tap, like accepting (ICO/AEPD/CNIL: no harder to refuse than to accept); they are NOT visually equal — "Accept all" is the filled gold CTA, "Essential only" the outlined one — and that asymmetry is a counsel question (registry, #466 counsel row; a change goes through the Lab). "Essential only" runs `clearMarketingCookies()`, which expires every Marketing cookie `/cookies` lists — the fixed names plus GA4's `_ga` / `_ga_*` and PostHog's `ph_*_posthog` matched by pattern on what the browser holds, host-only and on the registrable domain; a record that no longer parses (v1, or damaged) makes the banner run it once on mount (`hasStaleConsentRecord`), so a geo-default-era attribution pair or `_fbc` (both write-if-absent) cannot become the visitor's own first touch after an «Accept all». The banner reads its initial state server-side (`cookies().get(CONSENT_COOKIE)`) so it doesn't flash for returning users. The SiteFooter has a "Cookie preferences" button that dispatches `COOKIE_PREFS_EVENT` to reopen the banner. `lib/cookie-consent.ts` exports the parse/serialize helpers and is universal (imported by `proxy.ts` and `lib/attribution.ts` for the attribution gate and by the client banner + loaders).
- **Catalog cache**: `lib/catalog.ts:getPublishedShows()` wraps the published-shows query in `unstable_cache` (tag `'catalog'`, 1h fallback TTL). Consumed by both `/` and `/sitemap.xml`. Admin server actions that mutate `shows.status` or `shows.deleted_at` call `revalidateTag('catalog', { expire: 0 })` (`bustCatalog` in `app/admin/actions.ts`; Next 16 requires the second argument, and since #512 it is `{ expire: 0 }`, not the profile name `'default'` — a profile is a stale-while-revalidate window, so `'default'` only marked the tag stale and the first reader other than the home page (`/sitemap.xml`, `/llms.txt`, `/ideas`, the truncated-slug redirects) could be handed the old list once; with expire 0 the next read is a cache miss) so the catalog reflects publish/unpublish/soft-delete immediately. The page itself stays `force-dynamic` because the hero mints a fresh Mux JWT per request. **Since #469 `/shows/[slug]` and `/watch/[showSlug]` read it on a MISS too**: a slug that is a prefix (≥6 chars, trailing `.`/`…` stripped, case folded) of exactly ONE published slug — `/shows/the-scarlet-oa..`, the truncated YouTube link — is a `permanentRedirect` (308) to the real path with the query kept (`lib/slug-prefix.ts:resolveSlugByPrefix` + `withSearchParams`, pure); 0 or ≥2 matches, a shorter prefix or an exact slug fall through to `notFound()` as before, `proxy.ts` is not involved, and a show published within the cache's hour simply does not redirect yet.
- **Legal pages**: `/terms`, `/privacy`, `/cookies` live in `app/(public)/` and are English only since #445 (their Spanish versions left with the site's Spanish; `/es/terms` etc. 308 to them). **The app opens them as `?embed=app` (#310)** — `/v1/config` sends those URLs and the app's `legalUrl` adds the parameter itself; `proxy.ts` (`lib/app-embed.ts`, exactly these three paths; the `/es` URL an app build from before #447 asks for after an Español choice is first 308'd to the bare one, query kept) stamps `x-matio-embed` and writes no cookie, and `app/layout.tsx` then renders the page alone — no header (its account menu leads to a purchase outside the App Store, 3.1.1), footer, banner, tracker loaders or `/api/t` beacon; the variant is `noindex` with the normal URL as canonical, has no «back home» link, and its cross-links stay in the embed (`components/site/legal-link.tsx`) — never mount a new chrome or tracker component outside the layout's non-embed branch. Filled 2026-05-28 with the real sole-trader details (the pre-Ltd identity, England & Wales, no DPO). **Public contact is `maksym@matio.tv`. The registered-office address (66 Paul Street, London EC2A 4NA) IS published on the legal pages, JSON-LD and email footers since 2026-08-16 — it's DEEP ORDINARY LTD's Companies-House address, public by definition. (The pre-Ltd rule «no street address on the site» protected the sole trader's home address and is retired.)** **Still marked DRAFT pending a counsel review** — the facts are in, the legal wording hasn't been lawyer-checked. ToS §6's EU 14-day right-of-withdrawal waiver is now live on Checkout (`consent_collection.terms_of_service: "required"` + `custom_text`), and the matching ToS/Privacy URLs are set in the Stripe account's Public Details. Privacy/terms say "business address" not "registered office" (sole trader has no Companies House registered office).

## What NOT to do

- Don't add new dependencies without asking. Lock the stack.
- Don't bypass Stripe webhooks (e.g., don't mark a user "subscribed" from the
  client after Checkout success — wait for the webhook).
- Don't add `paymentsEnabled()` branches to the webhook/mirror/claim path
  (`app/api/webhooks/*`, `lib/subscription-mirror.ts`, `lib/guest-checkout.ts`,
  `/welcome`) or to `ACCESS_GRANTING_STATUSES` / `hasActiveSubscription()` —
  those must always reflect REAL subscription state, in both modes. The flag
  belongs at access-gate call sites and payment SURFACES only. (The
  `isErasedCustomer` check in front of `claimGuestCheckout` is not a mode
  branch — it is a fact about one customer, true in both modes — and stays.)
- Don't delete `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET` /
  `STRIPE_PRICE_MONTHLY` from Vercel while any live subscriber exists, even in
  free mode — the webhook mirror needs all three at runtime and
  the build guard no longer trips on them when payments are off. The same
  holds for `STRIPE_PRICE_STANDARD` / `STRIPE_PRICE_SUPERFAN` while any
  subscriber on that tier exists (#537): without the var the mirror still
  recognises a price stamped `metadata.plan` + `metadata.tier` (what
  `pnpm stripe:tiers` creates), but an unstamped one falls to the #514
  unknown-price path. And `STRIPE_PORTAL_CONFIGURATION` is unset FIRST (then
  a redeploy) before any code rollback while it is live.
- Don't rotate the price by pointing `STRIPE_PRICE_MONTHLY` at a new one and
  forgetting the old (#514). A price change never moves existing subscriptions:
  they stay on the OLD price id. The mirror recognises a price by the env var
  OR by the price's own `metadata.plan="monthly"` (`classifyPrice`,
  `lib/subscription-tiers.ts`, since #537 — `pnpm stripe:setup` and
  `pnpm stripe:tiers` stamp it), and a row
  that already exists keeps being mirrored on its stored plan whatever the
  price says — so renewals and cancellations always land. Only a NEW
  subscription on a price with neither is refused, loudly
  (`STRIPE_MIRROR_ALERT`, console + Sentry, ids only): that buyer paid and
  has no access until the price is recognised — recovery in
  [gotchas → Webhook idempotency](./docs/gotchas.md).
- Don't mint a playback token with `{ quality: "uhd" }` outside the subscriber branch of the two token routes, and don't take the cap's value from input (#537).
- Don't issue playback tokens with TTL > 1 hour. (The rule is about PLAYBACK tokens, `aud: 'v'`. The reminder email's hero image uses a **thumbnail** token, `aud: 't'`, valid 90 days on purpose — mail-client proxies fetch it days later, and it cannot mint video. See `signMuxThumbnailToken`.)
- Don't store credit card details. Stripe handles all of that.
- Don't roll our own auth or password handling. Clerk owns that.
- Don't `db:push` against production — use `db:generate` + `db:migrate` so changes are tracked.
- Don't read `subscription.current_period_end` or `invoice.subscription` off the Stripe object root — both moved in 2024+ API. See [gotchas](./docs/gotchas.md#stripe-api-2024-moves).
- Don't put `asChild` on shadcn `Button` — there is no such prop. Use `buttonVariants()` on the Link instead.
- Don't `throw new Error` for typable validation in admin form server actions — production masks the message behind a digest, so the admin gets the generic error page with zero explanation (the 2026-07-16 slug incident). Return typed codes rendered inline by the form (`AdminFormState` in `app/admin/actions.ts`, `CreateLinkState` in `app/admin/links/actions.ts`); reserve throws for forged-post integrity guards a real UI flow can't reach.
- Don't drive critical-path UI state with CSS `:has()` (or Tailwind's `group-has-[*]:` variants) — iOS Safari < 15.4 silently no-ops the selector, leaving older iPhones with unselectable plans / invisible toggles. Use `peer-*:` (sibling combinator, Safari 3+) or React-controlled state. See [gotchas → cross-browser CSS](./docs/gotchas.md#cross-browser-css-ios-safari--154).
- Don't add a new `oklch()` color to `globals.css` without a hex/rgb fallback **declared first** (double-declaration pattern). Safari < 15.4 can't parse `oklch()` and drops the line entirely — without the fallback the whole dark theme collapses to default light on older iPhones.
- Don't pin UI to the bottom of the player / page without `pb-[max(env(safe-area-inset-bottom),...)]`. `viewport-fit=cover` is set via `viewport` export in `app/layout.tsx`, so the inset values are non-zero on notched iPhones — collisions with the home indicator are a 30-second fix when authored, an UX bug otherwise.

## Production context

- Vercel projects — TWO: **prod** `mad-matttts-projects/matio` (id `prj_bT5c7cdVTRzAIPX7uLGYjQLBF5EI`, `matio.tv`, follows the `production` branch) and **staging** `mad-matttts-projects/matio-staging` (`matio-staging.vercel.app`, follows `main`; whole origin behind Basic Auth via `lib/staging-lock.ts` + `STAGING_LOCK_PASSWORD`, `/api/healthz` open and answering `"environment":"staging"`)
- Prod URL: `https://matio.tv` (apex is canonical; `www.matio.tv` 307-redirects to apex; legacy Vercel alias `matio-ten.vercel.app` still resolves)
- Functions pinned to **`fra1`** (Frankfurt) via `vercel.json` so they co-locate with Neon's `aws-eu-central-1`. Without this every DB query was a trans-atlantic round-trip; warm TTFB dropped from ~1s to ~300ms after pinning.
- Neon project: `little-base-06482402` (org owner account, aws-eu-central-1, Postgres 18, pooled endpoint) — **Launch plan since 2026-09-17** (`subscription_type: launch_v3`; free before that). Compute autoscales 0.25–8 CU and suspends after 5 idle minutes — anything that hits a DB-backed URL every minute (an uptime monitor pointed at `/` instead of `/api/healthz`) keeps it awake 24/7, which is what exhausted the free quota (#257)
- **Business entity**: UK **limited company** — **DEEP ORDINARY LTD**, company
  no. 17381666, incorporated 2026-08-04, registered office 66 Paul Street,
  London EC2A 4NA (a registered-office service address, safe to publish — it
  IS published on /terms, /privacy, in the Organization JSON-LD and the
  reminder-email footer since 2026-08-16). Replaces the sole-trader identity
  (the former sole-trader identity) everywhere user-facing. Not VAT-registered
  (yet); ICO data-protection fee + EU digital-VAT (OSS) remain open admin
  tasks — now for the Ltd. Vendor accounts (Stripe legal entity, Clerk,
  domain registrant) still name the old identity — migrating them is owner
  ops work, tracked on the board.
- **Stripe is in LIVE mode** (`sk_live_…`) as of 2026-05-27. Since 2026-12-11 three recurring prices are on sale (#537): Premium below, plus Standard `price_1UlZJHCGXbzphNyznlIW3Gs6` ($14.99/mo) and Superfan `price_1UlZJICGXbzphNyzmmpArgSb` ($49/mo) on their own products, and the API-created portal configuration `bpc_1UlZJICGXbzphNyzYAdYOf2s` (plan switching; the Dashboard-managed default configuration is untouched). Product (`prod_UatJzLBiTYS8pS` "Matio Membership"), recurring price **`price_1UDhk3CGXbzphNyzGUObyyrc` — $25/mo USD, `tax_behavior=exclusive`** — Premium (since #207, 2026-09-09; the legacy `price_1TbhWl…` $38/mo and the one-time $1 "Matio — 3-day trial" price are archived — no trial exists any more). A `next.config.ts` guard **fails the production build** if `STRIPE_PRICE_MONTHLY` is unset (scoped to `VERCEL_ENV==="production"`), so a premature push fails the build and the previous deployment keeps serving — it never ships broken checkout. Webhook endpoint `we_1Tbdh2CGXbzphNyzsw1zWSZf` at `https://matio.tv/api/webhooks/stripe` (apex, not www — Stripe doesn't follow redirects). Stripe Tax `status=active`, head office GB, but **collects $0 until a tax registration is added** (none yet) — checkout already collects the billing address so tax will switch on automatically once registered. ToS + Privacy URLs set in Public Details (powers the Checkout withdrawal-waiver checkbox). Customer Portal default config has `subscription_cancel.enabled=true, mode=at_period_end`. **Full purchase verified end-to-end 2026-05-28** (checkout → 3 webhooks 200 → active row → playback-token 200 → cancel).
- **Clerk is in production instance** with custom domain (`clerk.matio.tv`, `accounts.matio.tv`). DNS CNAMEs are all live (`accounts`, `clerk`, `clk._domainkey`, `clk2._domainkey`, `clkmail`). Webhook URL: `https://matio.tv/api/webhooks/clerk` (apex — needs verifying / updating from www in Clerk dashboard if not yet on apex).
- **Mux**: webhook URL also should be on apex — `https://matio.tv/api/webhooks/mux`. Add referrer restriction on the signing key (`matio.tv`) in Mux dashboard for defence in depth on the hero preview JWT.
- **Mux: paid plan, and the account is SHARED with another project of the
  owner's.** The free-plan 10-asset cap is history — as of 2026-08-31 the
  account holds 42 `ready` assets. Some belong to the owner's second project
  (**courseplayer** — its direct uploads carry `cors_origin:
  http://courseplayer.…sslip.io`), so: (1) storage/encoding billing is shared,
  and unfamiliar assets in the dashboard are **not matio garbage — do not
  delete them**; (2) matio's own assets are the ones whose `passthrough`
  matches an `episodes.id` — any inventory/cleanup script must join against
  the DB, never sweep "everything in the account"; (3) the old symptom
  "`uploads.create` 400s on the free-plan cap" no longer reproduces — a
  failing upload has some other cause (see
  [gotchas → Mux](./docs/gotchas.md#mux-sdk-14)). Still open: no playback
  referrer restriction is configured (`/video/v1/playback-restrictions` → `[]`).
  Since #537/#470 new assets can be stored at 4K (`max_resolution_tier:
  "2160p"` on every upload; existing ones stay ≤1080p until re-uploaded —
  a re-upload no longer takes the episode off the site, #542), and
  encoding, storage and delivery are billed per resolution — delivery per
  resolution actually delivered, so a 4K asset watched on a phone costs what
  the phone's rendition costs. Masters are uploaded by the owner in the admin
  panel; the procedure is the runbook's «4K-мастера». Migration 0032 (the
  three #542 columns, expand-only, `lock_timeout` 5s) goes to staging BEFORE
  the PR merges (the merge deploys staging and the new selects name the
  columns → 42703), to production BEFORE the release; rolling a release back
  while an episode is mid-replacement needs the pending check in `/devops`
  first (an old webhook refuses the new asset).
- **Vercel Blob**: store `matio-blob` in **Frankfurt** (co-located with fra1 functions; chosen over iad1), **Public** access (required — `next/image` fetches by bare URL), connected to the project so `BLOB_READ_WRITE_TOKEN` is set on all environments. Store host `waoyoctqyyvecbhm.public.blob.vercel-storage.com` (listed by name in `remotePatterns` via `lib/blob-artwork.ts` — the only public store; staging has none of its own, #306). Round-trip (put → public fetch → del) verified 2026-06-03.
- **Pay-first checkout (`PAY_FIRST_CHECKOUT`): the var IS present in Vercel Production** (set 2026-06-10 under paid mode; value Encrypted — re-read it in the Vercel dashboard before re-enabling payments, don't assume it's off). **Set and live since 2026-09-09** (paid mode, next bullet), but **unreachable from the player since #462** — an anonymous viewer meets the `SignupWall`, never the paywall whose signed-out CTA led here — **and closed outright in production since the tier launch (2026-12-11)**: with more than one tier on sale an anonymous `/checkout` (the page and both actions, `lib/checkout-gate.ts`, #552) goes to `/subscribe` and no guest session is created. The flag, the claim, `/welcome` and the webhook mirror stay as they are for purchases in flight and for single-tier mode (registry). Prerequisites (written for the re-enable, kept as the checklist they were): (1) ~~Clerk email-code sign-in~~ **DONE — enabled in prod** (verified during the 2026-06-16 webview incident); (2) activate Stripe's **no-code Customer Portal login page** (`billing.stripe.com/p/login/…`, email + OTP) as the account-less cancel safety net; (3) ~~Vercel WAF rate-limit~~ **DONE in-app (2026-06-13)** — `startGuestCheckout` is now rate-limited per (IP hash, clock-hour) via the `guest_checkout_attempts` table (`lib/checkout-rate-limit.ts`, default 30/hr, env `GUEST_CHECKOUT_RATELIMIT_PER_HOUR`), checked right after the auth guard, before any Stripe session / Meta+PostHog work; over-limit degrades into the auth flow. Done in code rather than a WAF rule because that server action shares the `POST /watch/*` endpoint with `saveWatchProgress` — a path-level rule would throttle progress saves. **The signed-in builders got the same brake on 2026-09-15 (#227)**: `checkoutRateLimited("user:" + HMAC(userId), AUTH_CHECKOUT_RATELIMIT_PER_HOUR)` in `prepareAuthCheckout`, default 10/hour per account (env-overridable, same table, same fail-open) — over it `/checkout` says "try again in an hour" with no retry button (#233) and the wallet slot does not render; no separate Vercel env var is set for it today (the default applies). Funnel note: with the flag on, Meta `Lead`/`CompleteRegistration` + PostHog `signup_completed` fire AFTER `Purchase` (on /welcome), so don't optimize ad sets on `Lead` and annotate PostHog (trial-metrics grain era #4 for the funnel reorder).
- **PAID MODE — back since 2026-10-18 (owner, #459); the site was free 2026-10-13 → 2026-10-18 (#446).** `PAYMENTS_ENABLED=1` is set again in Vercel Production and on staging (18.10); production got it by a re-deploy of matio-v0.21.0 through `deploy-production` (`workflow_dispatch`, approved) — an env flip needs a deploy, and the release door is the only one. Before the prod flip the owner rehearsed a test-mode purchase on staging on Stripe 23 / API `2026-09-30.endive` (18.10) — the rehearsal #433 had skipped. The 4 subscriptions the main session set to cancel on 12.10 renew again (restored 18.10 on the owner's order); the 3 that were cancelling before stay cancelling. The signup gate is dormant again (next bullet) and the ChatGPT Ads conversion is back on the purchase. Paid mode as set on 2026-09-09: `PAYMENTS_ENABLED=1` is set in Vercel Production, together with `STRIPE_PRICE_MONTHLY=price_1UDhk3CGXbzphNyzGUObyyrc` ($25/mo, #207/#208), `PAY_FIRST_CHECKOUT` (guest checkout on), `NEXT_PUBLIC_APP_URL=https://matio.tv` (the checkout return origin — #202 came from the bench returning localhost) and `CRON_SECRET`; `WALLET_EXPRESS_CHECKOUT` is **not** set in prod (staging only, until the #217 two-tab rehearsal, #215 and the lawyer). Access is the per-episode tier system again (the "Per-episode access control" rule): `free` plays anonymously, `member` walls to sign-up, `subscriber` walls to the $25 paywall — since #462 (owner, 18.10: "all episodes paid; watch asks for registration, then the paywall") an anonymous viewer meets a `subscriber` episode as the sign-up wall first, and no show has a 60s preview; the data half (every episode `subscriber`) is set by the main session after that deploy, the previous tiers recorded in #462 for a rollback. PostHog: `trial_play_started` stops for good with the preview, so the saved conversion funnels that open on it need redefining (registry). Live layout (prod DB, 2026-10-19, #462): **every episode of every show was set to `subscriber`** — an anonymous viewer gets the sign-up wall first, a signed-in non-subscriber the paywall, and no 60-second preview exists any more (v0.22.0); the layout before the flip is recorded on #462 for a rollback. **Re-read 2026-12-11**: three first episodes have since been opened by the admin — `the-prophecy` S1E1 is `free`, `the-scarlet-oath` S1E1 and `the-heather-oath-two-blades` S1E1 are `member`; every other ready episode is `subscriber`. Admin-set on the season page; re-read the DB before quoting it. Staging rehearses the same thing with **test-mode Stripe** (sk_test/pk_test, its own `STRIPE_WEBHOOK_SECRET`, a sandbox payment-method domain for `matio-staging.vercel.app`, a test-mode Stripe Tax head office) and its own tier layout copied from prod — the end-to-end test purchase passed there on 2026-09-09; **a live $25 purchase on prod has not been verified yet** (owner item). What the switch did NOT change: zero access-granting `subscriptions` rows existed at the flip (7 historical), so nobody was re-priced; the Stripe env vars must stay (build guard + mirror); the "Free pivot" rule above still documents free mode exactly, for the day the var is unset again (runtime read: unset + redeploy = free). PostHog grain era #7 starts 2026-09-09: `trial_play_started` / `paywall_shown` / `checkout_started` / `subscribe_succeeded` accrue again, `free_episode_started` covers only the `free`-tier episodes.
- **Subscription tiers (#537) — ON SALE in production since 2026-12-11 (owner).** That day: release 0.28.0 (sign-up → plan chooser, #552; the Terms edition, #555), then `pnpm -s stripe:tiers --premium-price price_1UDhk3CGXbzphNyzGUObyyrc --downgrade immediate --apply` against live Stripe (run by the owner — Standard `price_1UlZJHCGXbzphNyznlIW3Gs6`, Superfan `price_1UlZJICGXbzphNyzmmpArgSb`, portal configuration `bpc_1UlZJICGXbzphNyzYAdYOf2s`; the Premium price `price_1UDhk3…` stamped `metadata.tier=premium`), then `STRIPE_PRICE_STANDARD` / `STRIPE_PRICE_SUPERFAN` / `STRIPE_PORTAL_CONFIGURATION` / `TIER_GREETINGS_ENABLED=1` in Vercel Production and a `deploy-production` `workflow_dispatch` of `matio-v0.28.0` (approved, live 19:47 UTC; PostHog annotation 263571). Staging carries the same four variables with its own test-mode ids. What a visitor sees now: the plan chooser on the wall and on `/subscribe`, "Change plan" for a member, `/checkout` without an offered plan → the chooser, no guest checkout. At the launch every access-granting row was Premium (63 rows, one of them a hand-made owner row; the script's audit found 62 live Stripe subscriptions on the Premium price and 1 on another price with no row of ours — #559). **What went live unproven** (registry): only sign-up → chooser → a Standard purchase was walked on staging — the portal plan switch (rehearsal R1–R12) has never run against Stripe, production stays on `--downgrade immediate` until R8 passes, and no purchase of Standard / Superfan or portal switch has happened in production yet. Standard and Premium deliver the same 1080p picture until 4K masters are uploaded (the `max_resolution: "1080p"` claim in non-premium tokens has no effect on today's masters). The order that was followed, and that a new environment repeats: migration 0031 (`subscription_tier` enum + `subscriptions.tier`, expand-only, `SET LOCAL lock_timeout = '5s'` — a timeout fails it cleanly, re-run) on staging, then production, BEFORE the release that carries the code (the mirror's upsert and the playback gate's SELECT name the column → 42703 otherwise) → the release → `pnpm stripe:tiers --apply` in that environment (writes nothing a running build reads) → `STRIPE_PRICE_STANDARD` / `STRIPE_PRICE_SUPERFAN` / `STRIPE_PORTAL_CONFIGURATION` at the tiers' UI launch (owner decision; then `deploy-production` `workflow_dispatch` of the live tag). Production `stripe:tiers` runs `--downgrade immediate` until staging rehearsal R8 (erasure with a pending downgrade) passes. The tier UI (#537, #470 — the chooser on the wall and on `/subscribe`, the member status card) follows the variables: with one tier on sale the only visible changes are the price on the paywall CTA, the status line for members and the new §5; the chooser and "Change plan" appear when the two price vars (and the portal configuration) are set — **rollback of the launch = unset `STRIPE_PORTAL_CONFIGURATION` and the two price vars in one env change, then `deploy-production` of the live tag** (the portal keeps offering plan switches for as long as its variable is set, whatever the storefront shows; a Standard / Superfan subscriber stays mirrored through the price's own `metadata` stamp — "What NOT to do"); **with the price vars set, the code-rollback floor is `matio-v0.28.0`** — an older build has no `checkoutGate` (#552), so going below it needs the storefront rollback first; the launch checklist is the runbook's «Запуск витрины тарифов». Owner decisions 11.12.2026 (#555): the Terms edition naming the three plans and the greetings (`TOS_VERSION` 2026-12-11 — published in production that same day with release 0.28.0) is published with the launch; existing members keep Premium at $25 and get a courtesy email the owner sends by hand; Premium / Superfan greetings are promised from the edition date and delivered by hand (no delivery code — `lib/tier-greetings.ts` holds the facts); `TIER_GREETINGS_ENABLED=1` is set together with the two price vars. Counsel review of the edition is still pending (#168). Runbook + rehearsal: [docs/runbooks/subscription-tiers.md](./docs/runbooks/subscription-tiers.md); infra map: `/devops` → «Тарифы подписки».
- **Signup gate — DORMANT since 2026-09-09 (live 2026-07-16 → 2026-09-09, and again 2026-10-13 → 2026-10-18 while the site was free, #446/#459)**: `REQUIRE_SIGNUP=1` is still set
  in Vercel Production, but `signupRequired()` is false by construction in paid
  mode (the tier system owns gating there); the var stays for the day payments
  are switched off again. The history below describes the free-mode era. One-command
  check (free mode only): `curl -s https://matio.tv/api/v1/config | jq .signupGate` →
  `{"mode":"after_episodes","episodes":1}` (the app's positional gate; the web
  wall is total), corroborated by `"isAccessibleForFree":false` in show-page
  JSON-LD. Reverting = remove the var + redeploy (runtime read, no build
  guard). PostHog is annotated (grain era #6): the anonymous organic funnel
  stopped accruing on the flip — `trial_sessions` is effectively frozen (last
  row 2026-08-20); the live ledgers are `visitors` / `visitor_days` /
  `watch_days` / `watch_segments`. The analytics-v2 redesign retired the
  PostHog signup-funnel panel — but `POSTHOG_PERSONAL_API_KEY` /
  `POSTHOG_PROJECT_ID` **must NOT be removed**: they power the live
  `/admin/analytics/sessions` event feed (in prod since 2026-07-20). Deploy
  order note for migration 0023 is history (applied 2026-07-18).
- **Sentry — LIVE in prod since v0.5.0 (2026-08-16)**: org `deep-ordinary`
  (region EU), project `javascript-nextjs`. `NEXT_PUBLIC_SENTRY_DSN` is baked
  at build time. The staging project carries its own `NEXT_PUBLIC_SENTRY_DSN`
  AND `NEXT_PUBLIC_APP_ENV=staging` (both since 2026-08-15, verified
  2026-09-06 via `vercel env ls` on the staging project — an earlier note
  claiming the bench lacked `APP_ENV` was wrong), so bench events report
  `environment: staging`; `request.url` remains the belt-and-braces
  discriminator. Source maps are off (`SENTRY_ORG/PROJECT/AUTH_TOKEN` unset)
  — prod stack traces name minified chunks (registry row).
- **Resend email — LIVE.** Domain `matio.tv` verified (region eu-west-1), DNS
  in place: DKIM at `resend._domainkey`, `send.matio.tv` MX →
  `feedback-smtp.eu-west-1.amazonses.com` + SPF `include:amazonses.com`, and
  `_dmarc` = `v=DMARC1; p=none;` (root SPF `include:_spf.google.com` — domain mail is Google Workspace since ~10.2026, #414 — and Clerk's
  `clk*` records untouched). `RESEND_API_KEY` is set in Vercel Production
  (since mid-July 2026). Real send history so far: exactly ONE reminder
  dispatched (July, quedate-conmigo); the scarlet-oath queue (~30 rows) awaits
  the owner's button — the audited dispatch mechanics are in the "Episode
  reminder emails" rule. Sender `Matio <updates@matio.tv>`, replies to
  maksym@. Free tier: 100 emails/day, 3,000/mo. Dropping `RESEND_API_KEY`
  degrades gracefully by design. Open tail: DMARC is `p=none` with no `rua=`
  — no delivery reports.
- GitHub auto-deploy is wired to the TWO-STEP model (live since 2026-08-12):
  merging to `main` deploys **staging** (`matio-staging.vercel.app`, Basic Auth;
  see `/devops`); **production deploys only from a published GitHub Release**,
  through `.github/workflows/deploy-production.yml`, after the owner approves
  the `release-production` GitHub Environment. The prod Vercel project follows
  the `production` branch, which no automation pushes — it is the break-glass
  lever: `git push --force origin <sha>:production` deploys production even
  with Actions down. Emergency deploy = `workflow_dispatch` of
  deploy-production (any ref), or that push. CLI deploys (`vercel --prod`)
  from this machine get stuck in BLOCKED state. `git push` remains the source
  backup either way.
