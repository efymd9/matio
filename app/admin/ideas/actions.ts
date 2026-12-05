"use server";

import * as Sentry from "@sentry/nextjs";
import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { ideaSubmissions } from "@/db/schema";
import { requireAdmin } from "@/lib/admin";
import { describeDbError } from "@/lib/db-errors";
import { isUuid } from "@/lib/is-uuid";
import type { DeleteRecordState } from "@/components/admin/record-delete-form";

// The one write the admin panel has on story ideas (#297): delete — for spam,
// and for a fan who asks by email to maksym@ (runbook
// docs/runbooks/gdpr-requests.md). There is no edit on purpose.
//
// A TYPED answer, not a throw (#512, the deleteJobApplication shape): a
// failed DELETE comes back as `{ ok: false, error: "failed" }` and the form
// says so inline — a thrown message is masked in prod (the 2026-07-16
// lesson). The admin check stays a redirect (requireAdmin), as everywhere in
// the panel. `after` is bound by the page, the deleteEpisode idiom: the list
// stays on revalidatePath (its row simply disappears), the detail page
// leaves for the list because its own row is gone. useActionState calls the
// bound action with (prevState, formData); neither is read, so neither is
// declared.
export async function deleteIdeaSubmission(
  id: string,
  after: "list" | "detail",
): Promise<DeleteRecordState> {
  await requireAdmin();
  // The id is bound by the page itself; a forged post with garbage would
  // be a 22P02 at the driver — answered like any other failure.
  if (!isUuid(id)) return { ok: false, error: "failed" };
  try {
    await db.delete(ideaSubmissions).where(eq(ideaSubmissions.id, id));
  } catch (e) {
    // The id, the error's class and its SQLSTATE — never the driver's
    // message: the statement binds only the id, but the rule is the same
    // for every path that reports a DB failure (the log audit).
    const { name, code } = describeDbError(e);
    console.error("deleteIdeaSubmission: failed", { id, name, code });
    Sentry.captureMessage("deleteIdeaSubmission: failed", {
      level: "error",
      tags: { code: code ?? "none", name },
    });
    return { ok: false, error: "failed" };
  }
  revalidatePath("/admin/ideas");
  if (after === "detail") redirect("/admin/ideas");
  return { ok: true };
}
