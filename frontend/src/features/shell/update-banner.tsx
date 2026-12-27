import { createSignal, lazy, Loading, Show } from "solid-js";

import { desktop } from "../../lib/viewport";
import { onUpdateReady, update } from "../../pwa/register";
import { isAdmin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { SNACKBAR } from "../../ui/notice-slot";

const BinaryUpdateBanner = lazy(() => import("./binary-update-banner"));
const RestartBanner = lazy(() => import("./restart-banner"));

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
 * GitHub release is available to install. A bar under a phone's top bar, and on desktop a snackbar
 * that stays in the toaster.
 */
export function UpdateBanner() {
  return (
    <>
      <Show when={updateReady()}>
        <div
          role="status"
          class={
            desktop()
              ? SNACKBAR
              : "mx-2 mb-1 flex items-center gap-3 nest-bar border-border bg-surface px-3 text-sm [--nest-inset:--spacing(1.5)]"
          }
        >
          <span class="flex-1">A new version of Studio is ready.</span>
          <Button size="sm" variant="tertiary" onClick={() => setUpdateReady(false)}>
            Later
          </Button>
          <Button size="sm" onClick={() => void update()}>
            Update
          </Button>
        </div>
      </Show>
      <Show when={!updateReady()}>
        <Loading fallback={null}>
          <AdminBanners />
        </Loading>
      </Show>
    </>
  );
}
