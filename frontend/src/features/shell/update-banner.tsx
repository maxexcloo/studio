import { createSignal, onCleanup, Show } from "solid-js";

import { onUpdateReady } from "../../pwa/register";
import { Button } from "../../ui/button";

/** A newer build's worker has taken control; the banner offers a reload, which never happens by itself. */
export function UpdateBanner() {
  const [updateReady, setUpdateReady] = createSignal(
    new URLSearchParams(location.search).has("update"),
  );
  onCleanup(onUpdateReady(() => setUpdateReady(true)));
  return (
    <Show when={updateReady()}>
      <div
        role="status"
        class="mx-2 mb-1 flex items-center gap-3 nest-bar border border-border bg-surface px-3 text-sm [--nest-inset:--spacing(1.5)] md:mx-auto md:w-full md:max-w-xl"
      >
        <span class="flex-1">A new version of Studio is ready.</span>
        <Button size="sm" variant="tertiary" onClick={() => setUpdateReady(false)}>
          Later
        </Button>
        <Button size="sm" onClick={() => location.reload()}>
          Update
        </Button>
      </div>
    </Show>
  );
}
