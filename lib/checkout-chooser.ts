import "server-only";
import { checkoutGate, chooserHref } from "@/lib/checkout-gate";
import { getOfferedTiers, type CheckoutTargetInput } from "@/lib/checkout-session";
import { resolveCheckoutTarget } from "@/lib/checkout-target";

// The server half of lib/checkout-gate.ts (#552): the offered tiers from the
// env and the watch-flow params validated against the DB, then the pure rule.
// Returns the /subscribe path to send the buyer to, or null to proceed. The
// DB is read only on the way back to the chooser — with one tier on sale, or
// a signed-in buyer with a valid choice, it is not touched.
export async function checkoutChooserRedirect(
  input: CheckoutTargetInput,
  signedIn: boolean,
): Promise<string | null> {
  const gate = checkoutGate({
    offered: getOfferedTiers().map((t) => t.key),
    tier: input.tier,
    signedIn,
  });
  if (gate.kind === "proceed") return null;
  return chooserHref(await resolveCheckoutTarget(input), gate.tier);
}
