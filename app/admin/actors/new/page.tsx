import type { Metadata } from "next";
import { requireAdmin } from "@/lib/admin";
import { getAdminDict } from "@/lib/i18n/admin-server";
import { ActorForm, EMPTY_ACTOR_FORM } from "@/components/admin/actor-form";
import { AdminPageHeader } from "@/components/admin/ui";
import { createActor } from "@/app/admin/actions";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getAdminDict();
  return { title: t.pageTitle.actorNew };
}

export default async function NewActorPage() {
  // The layout checks too; a page with a write on it checks for itself.
  await requireAdmin();
  const { t } = await getAdminDict();
  return (
    <div className="mx-auto max-w-4xl space-y-7">
      <AdminPageHeader
        crumbs={[{ label: t.actorEdit.backToActors, href: "/admin/actors" }]}
        crumbsLabel={t.adminUi.breadcrumbs}
        title={t.actorsList.newActor}
      />
      <ActorForm
        action={createActor}
        mode="create"
        defaultValues={EMPTY_ACTOR_FORM}
        cancelHref="/admin/actors"
      />
    </div>
  );
}
