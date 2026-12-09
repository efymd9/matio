# 0002. One open Checkout Session per buyer: an expire-sweep after every create, no idempotency key on the signed-in flow

Date: 2026-09-15
Status: Accepted

## Context

Issue #217 (found by the adversarial review of PR #216): one signed-in buyer
could hold two live, billable Stripe Checkout Sessions and pay twice. The
guards in `prepareAuthCheckout` (an access-granting row in our DB, a live
subscription at Stripe) run at *creation*; two sessions that both passed them
both stay payable. The only thing standing between the buyer and a double
charge was the hour-bucketed idempotency key
`checkout:<userId>:<hour>:<digest>`, and the digest hashed request snapshots
that legitimately change between two tabs: the consent cookie (and with it the
`capi_*` / `ph_consent` sentinels), `capi_ip`, `attr_last_*`, the `resume`
playhead in the return URL, and the `surface` discriminator that separated the
paywall's wallet button from `/checkout`. Four confirmed paths to two keys,
two sessions, two subscriptions. A fifth defect on the same page:
`customers.create` had no key, so two parallel *first* checkouts minted two
Stripe customers, `users.stripe_customer_id` was last-writer-wins, and a
buyer could pay on a customer the row no longer named — no webhook match, the
`cs=` return refusing the mismatch, money taken and no access.

The owner fixed the design direction on 2026-09-11: a deterministic key on
`customers.create`; an invariant "not more than one open session per
customer" enforced with `checkout.sessions.list({customer, status:'open'})`
+ `expire`, independent of any key; clients that survive an expired session;
no claim table in the DB; the guest flow out of scope. Two questions were left
to the PR: whether the residual race of a sweep-then-create needs closing, and
whether `surface` in the digest and `resume` in `return_url` are still needed.

Three shapes of the invariant were compared:

1. **Sweep, then create, keep the key** (the issue's literal wording). Two
   creates in the same instant both list an empty set and both survive — the
   residual race is real, and it is exactly the bug class. Worse, next to a
   sweep the key is actively harmful: Stripe replays the *cached* first
   response for a key — `status: 'open'` included — regardless of what has
   happened to the session since. A single-user flow already breaks it: open
   `/checkout` (S1), go back to the player, tick the wallet box (S2 expires
   S1), the sheet fails, click the card CTA → `/checkout` → the same key →
   S1 comes back, dead, and every "Try again" for the rest of the hour gets
   it again. No response field reveals this; only a `retrieve` would.
2. **Create, then sweep the others, keep the key.** No residual race (see
   below), but the same dead-replay dead-end whenever two different keys have
   crossed — the wallet ↔ `/checkout` walk above.
3. **Create with no key, then expire every other open session of the
   customer; fail closed when the sweep cannot be completed.** Chosen.

## Decision

Both signed-in builders (`createAuthCheckoutSession`,
`createAuthWalletCheckoutSession`) create their session through one helper,
`createSoleOpenSession` in `app/subscribe/actions.ts`:

- `checkout.sessions.create(params)` with **no idempotency key**;
- `checkout.sessions.list({ customer, status: "open", limit: 100 })` and
  `expire` for every session but the one just created; an `expire` that
  fails is followed by a `retrieve`, and only a session that is *still open*
  makes the failure propagate (somebody else closing it first — a parallel
  sweep, the buyer paying in the other tab — is the state wanted);
- if the sweep throws, the new session is expired (best effort) and the error
  propagates: a client secret is handed out only once every other open
  session of that customer is provably gone. Fail closed on the money path.

Create-then-sweep has no same-instant race: each call lists *after* its own
create is committed, so of two concurrent calls the one whose list runs last
necessarily sees the other's session and expires it — once both return, at
most one is open. (Assumption: Stripe's list endpoint reads its primary store;
only the Search API is documented as eventually consistent.)

`customers.create` carries `customer:<userId>`, so parallel first checkouts
converge on one customer and the users write-back converges with them.

Clients: the wallet's confirm error hides the slot and shows one human line
(`checkout.walletFailed`), never re-arming — a new session there would expire
the checkout the buyer is presumably paying in elsewhere. `/checkout` keeps
its session id and, on every return of the tab to the foreground
(`visibilitychange` → visible) and on every `window` `focus`, asks
`checkoutSessionState(sessionId)`; `closed` swaps the iframe for the retry
card (`checkout.expiredBody`); the retry is a reload, i.e. a fresh session,
which in turn closes the newer one elsewhere — the tab the buyer is looking
at is the live one. The probe answers `open` on every uncertainty so it can
never tear down a working form — and it answers only about a session that is
provably the caller's (a signed-in buyer's own Stripe customer, or a guest's
`checkout_claim` cookie as `client_reference_id`); with neither binding it
answers before Stripe is asked, so an anonymous caller cannot make the server
look up arbitrary session ids.

The sweep is paged by re-listing the first page until `has_more` is false
(bounded at ten rounds), not by cursor: every expired session leaves the
`status: 'open'` result set, and a `starting_after` cursor pointing at an
object this loop just removed from the filtered list has no documented
meaning.

`resume` stays in `return_url` (safe now; moving it to DB progress on the
return leg is a separate UX call) and `surface` stays on
`buildCheckoutSessionParams` (it selects the consent pair, it was never the
key). The guest flow kept its digest key at first — it has no customer to
list by — and got its own half of the invariant in #224 (addendum below).

## Addendum — the guest flow (#224, 2026-09-15)

The pay-first guest (`createGuestCheckoutSession`) has no Stripe customer
before payment, and `checkout.sessions.list` cannot filter by
`client_reference_id` (`Stripe.Checkout.SessionListParams`: `customer`,
`customer_details.email`, `payment_intent`, `subscription`, `status`,
`created`), so "the buyer's other open sessions" are not findable at Stripe.
The buying party the guest flow already has is the `checkout_claim` cookie
(one per browser, reused across tabs), so the previous session is remembered
on our side and expired **by id**:

- a table `guest_checkout_sessions (claim_token_hash PK, session_id,
  created_at)` — the key is an HMAC of the cookie value (same salt as the
  trial IP hash), never the value: the cookie is what `/welcome` compares
  against `client_reference_id` before minting a sign-in ticket, so a table
  of raw tokens would be a table of sign-in tickets;
- `claimSoleGuestSession(db, hash, newId)` (`lib/guest-checkout-sessions.ts`)
  — **one statement**: `INSERT … ON CONFLICT (claim_token_hash) DO UPDATE SET
  session_id = …, created_at = now() RETURNING old.session_id`. `ON CONFLICT
  DO UPDATE` waits on the conflicting row's lock and updates its *latest*
  version; `old.session_id` (Postgres 18) is that version's value before the
  update, NULL on the plain-insert path. So of two parallel claims for one
  cookie the second sees the first's id — they can never both answer "nothing
  to expire". Verified on a local Postgres 18: session A's uncommitted upsert
  held for 8s, session B's upsert blocked 4s and returned A's id. The
  alternatives were rejected on the same bench: a `(SELECT session_id …)`
  subquery in RETURNING reads the statement's START snapshot, taken before A
  committed, and returned NULL in that very scenario (both callers would get
  NULL — the bug); a `SELECT … FOR UPDATE` + `UPDATE` pair in a transaction
  is correct but three round-trips through the pooler for what one statement
  says. Where the guarantee is pinned: the statement's TEXT, rendered by the
  real dialect through a pg-proxy recorder, in
  `lib/guest-checkout-sessions.test.ts` (a change to the upsert fails there
  by name), plus the two-session check on Postgres 18.4 above; the guest
  action's own suite (`app/subscribe/guest-actions.test.ts`, the "parallel
  tabs" case) proves only the action's create → claim → expire ORDER on an
  in-memory claim — it is not what proves the atomicity;
- **the claim precedes the expire, so a failed expire rolls the claim
  back.** By the time `expireIfOpen(previous)` throws — Stripe 429/5xx and
  `retrieve` still says `open`, or the retrieve itself failed — the table
  already names the NEW session, which the action is about to close. Left
  like that, the next checkout would be handed a dead id, find nothing to
  expire, and the buyer would hold `previous` + the newest session — the
  #224 defect one step later. So on that path `previous` is written back
  with the same upsert before the error leaves (`rollBackGuestClaim`), and
  the next checkout tries the same session again (test "(г′)"). Not rolled
  back when Stripe reported the previous session closed — nothing open to
  keep on record then;
- the sweep, in `createGuestCheckoutSession`, is create → claim → `expireIfOpen(previous)`
  (`lib/checkout-session.ts`, the one step shared with the signed-in sweep:
  an `expire` refused because someone else closed the session first is the
  state wanted; a session still `open` after a failed expire propagates).
  Fail closed like `createSoleOpenSession`: a failure to record the id (a DB
  error here is NOT the rate limiter's fail-open — an unrecorded session is
  one the next creation can never find) or to prove the previous session
  closed expires the new session and throws;
- the guest create carries **no idempotency key** any more, for the reason
  given above for the signed-in flow (the cached-replay dead end); the brake
  on creation is `guestCheckoutRateLimited` (30/h per IP, fail-open);
- rows self-prune after 24h (a Checkout Session's own maximum life) on 5% of
  claims, like the rate limiter's table — a technical key, not a `/privacy`
  window, so not a `lib/retention.ts` policy; the data map has the row.

Rejected: creating a Stripe Customer for the guest up front so the sweep
could list by it — that changes what `claimGuestCheckout` reads (the e-mail
comes from the Customer Stripe creates from the form) and mints an empty
Customer per rate-limited call. Also rejected: `list({ created: {gte},
status: 'open' })` filtered by `client_reference_id` on our side — a scan of
the whole account per checkout.

The `/checkout` client already binds a guest's refocus probe by
`client_reference_id` = the cookie, so the older tab learns its session is
dead when it comes back into view, exactly like a signed-in buyer's.

## Consequences

- Easier: the invariant no longer depends on any create param staying
  byte-identical; adding a field to the metadata channel can no longer open a
  double-charge path. Two Stripe calls (+N expires) per session creation —
  creations happen on an intentful click / a ticked box, not per wall
  impression.
- Harder: a same-intent double submit is no longer a free replay — the newer
  one wins and the older tab must retry. The clients' `startedRef` guards
  keep this to genuinely separate tabs. `checkout_started` / Meta
  `InitiateCheckout` now fire per creation rather than once per hour-key;
  Meta dedups on the session id, PostHog counts a reload as a new start.
- Accepted residuals: a buyer who pays in tab A and, inside the ~1s before
  Stripe lists the new subscription, creates *and* pays in tab B — the
  mirror's duplicate guard asks Stripe about the first subscription, finds it
  live and refuses the second row (#515): it prints
  `PAY_FIRST_ALERT SUBSCRIPTION DUPLICATE` with ids, reports it to Sentry and
  returns — the event is consumed, the second subscription stays unmirrored
  and the refund is manual, prompted by that alert (no throw: the guard's
  reconcile already handles the ordering a retry could heal, so a retry would
  only redeliver the same event for days) (the same residual exists for a guest whose first session is
  `complete` when the second is created — `expireIfOpen` sees it closed and
  the second session lives; the mirror's duplicate guard is the backstop);
  a guest's rollback after a failed expire displacing a THIRD tab's id (that
  tab claimed between the failed tab's claim and its rollback) — the third
  tab's session stays open and unrecorded until Stripe expires it (≤24h),
  logged by ids, third-order (a Stripe failure AND a third tab inside the
  same second; registry); and the double fault of that rollback itself
  being refused by the database — the table keeps naming the closed session
  and `previous` stays open and unrecorded for the same ≤24h, logged;
  a mid-3DS session expired by a newer checkout fails that payment,
  which is the intended outcome; two creates in the same instant can expire
  *each other* (each one's sweep sees the other's session) — zero open
  sessions, both tabs holding a dead secret, which is safe (nobody can pay
  twice) but means neither form works until the buyer acts: the visible tab
  gets no `visibilitychange`, so the `/checkout` probe also runs on `window`
  `focus`, and the wallet learns at confirm; either way the recovery is one
  click on the retry card, never a second charge. Removing the key also
  removed the only brake on session creation for a signed-in buyer — closed
  by #227: `prepareAuthCheckout` runs the guest flow's hourly counter
  (`lib/checkout-rate-limit.ts:checkoutRateLimited`, same table, key
  `user:` + HMAC of the userId) after the auth guard and before any Stripe
  call, `AUTH_CHECKOUT_RATELIMIT_PER_HOUR` = 10 by default; over it,
  the signed-in builder throws `CheckoutRateLimitedError`, which the
  `/checkout` dispatcher answers as a `rate_limited` code since #233 (an
  "in an hour" card with no retry button), and the wallet answers
  `unavailable`. Fail-open on a DB error, like
  the guest brake — the limiter protects Stripe quotas and the funnel, not
  money, so it must never block a real buyer.
- Revisit if: Stripe's `list` stops being read-your-writes consistent; the
  guest flow gains a customer before payment (then it joins the list-based
  sweep and the table can go); Stripe's list learns to filter by
  `client_reference_id` (same); the database leaves Postgres 18 (the
  `RETURNING old.…` form is 18+ — the `FOR UPDATE` transaction is the
  fallback); or Stripe adds a first-class "single open session per
  customer" setting.
