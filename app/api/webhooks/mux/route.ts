import type { NextRequest } from "next/server";
import { db } from "@/db";
import {
  applyAssetEvent,
  loadEpisodeForPassthrough,
  matchReplacement,
  toAssetEvent,
  type AssetEventType,
} from "@/lib/episode-asset";
import { getMux } from "@/lib/mux";

// Webhooks need the raw body for signature verification + DB writes via
// postgres-js; both want the Node runtime.
export const runtime = "nodejs";

const ASSET_EVENTS: Record<
  "video.asset.created" | "video.asset.ready" | "video.asset.errored",
  AssetEventType
> = {
  "video.asset.created": "created",
  "video.asset.ready": "ready",
  "video.asset.errored": "errored",
};

// Dispatch only (#542): which write an asset event makes, and why it is safe
// against redelivery, reordering and parallel delivery, lives in
// lib/episode-asset.ts. In short — an event about the replacement pending on
// a PLAYABLE episode switches the row in one write once the new asset is
// ready (or records its failure while the old video keeps playing); any
// other event keeps the pre-#542 semantics, now as one conditional UPDATE
// each, and can never touch a playable row on behalf of another asset.
//
// The answer is 200 for everything that was handled or deliberately refused
// (a malformed or foreign passthrough, an orphaned asset): a non-2xx makes
// Mux retry for 24 hours. The one 503 is "cannot tell yet" — the asset's own
// GET failed while deciding whether the event belongs to the replacement —
// and that is exactly what the retry is for.
export async function POST(req: NextRequest) {
  const signingSecret = process.env.MUX_WEBHOOK_SIGNING_SECRET;
  if (!signingSecret) {
    console.error("MUX_WEBHOOK_SIGNING_SECRET not set");
    return new Response("Webhook signing secret not configured", {
      status: 500,
    });
  }

  const body = await req.text();
  const mux = getMux();

  let event: Awaited<ReturnType<typeof mux.webhooks.unwrap>>;
  try {
    event = await mux.webhooks.unwrap(body, req.headers, signingSecret);
  } catch (err) {
    console.error("Mux webhook signature verification failed:", err);
    return new Response("Bad signature", { status: 400 });
  }

  if (
    event.type === "video.asset.created" ||
    event.type === "video.asset.ready" ||
    event.type === "video.asset.errored"
  ) {
    const type = ASSET_EVENTS[event.type];
    const asset = event.data;
    const row = await loadEpisodeForPassthrough(db, asset.passthrough, asset.id, event.type);
    if (row) {
      const ev = toAssetEvent(asset);
      const match = await matchReplacement(row, ev, mux);
      const outcome = await applyAssetEvent(db, row, type, ev, match);
      if (outcome.kind === "retry") {
        return new Response("Asset lookup unavailable, retry", { status: 503 });
      }
    }
  }

  return new Response("OK", { status: 200 });
}
