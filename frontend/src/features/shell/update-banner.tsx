import { createSignal, lazy, Loading, Show } from "solid-js";

import { onUpdateReady, update } from "../../pwa/register";
import { isAdmin, useMe } from "../../queries/account/settings";
import { UpdateNotice } from "../../ui/notices/update-notice";

const BinaryUpdateBanner = lazy(() => import("./binary-update-banner"));
const RestartBanner = lazy(() => import("../settings/studio/restart-banner"));

const [updateReady, setUpdateReady] = createSignal(
  new URLSearchParams(location.search).has("update"),
);
onUpdateReady(() => setUpdateReady(true));

function AdminBanners() {
  const me = useMe();
  return (
    <>
      <Show when={me.data?.updates}>
        <BinaryUpdateBanner />
      </Show>
      <Show when={isAdmin(me)}>
        <RestartBanner />
      </Show>
    </>
  );
}

/**
 * A newer build's worker has taken control, or (for administrators on a standalone binary) a new
 * GitHub release is available to install.
 */
export function UpdateBanner() {
  return (
    <>
      <Show when={updateReady()}>
        <UpdateNotice
          message="A new version of Studio is ready."
          action="Update"
          onAction={() => void update()}
          onLater={() => setUpdateReady(false)}
        />
      </Show>
      <Show when={!updateReady()}>
        <Loading fallback={null}>
          <AdminBanners />
        </Loading>
      </Show>
    </>
  );
}
