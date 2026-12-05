import "server-only";

import { getAdminDict } from "@/lib/i18n/admin-server";
import {
  DangerPanelView,
  EpisodeStatusBadgeView,
  type EpisodeVideoState,
} from "@/components/admin/ui";

// The two admin primitives that fetch their OWN copy. They are async and
// read the request's locale cookie through getAdminDict(), so they can only
// be rendered by server components — which is why they live apart from the
// universal ./ui.tsx. A client component uses the *View twins there and
// passes the labels it already has from useAdminT().

export async function DangerPanel({
  description,
  children,
}: {
  description: React.ReactNode;
  children: React.ReactNode;
}) {
  const { t } = await getAdminDict();
  return (
    <DangerPanelView label={t.adminUi.dangerZone} description={description}>
      {children}
    </DangerPanelView>
  );
}

export async function EpisodeStatusBadge({
  state,
}: {
  state: EpisodeVideoState;
}) {
  const { t } = await getAdminDict();
  return (
    <EpisodeStatusBadgeView
      state={state}
      labels={{
        none: t.adminUi.noVideo,
        processing: t.adminUi.processing,
        ready: t.adminUi.ready,
        errored: t.adminUi.error,
      }}
    />
  );
}
