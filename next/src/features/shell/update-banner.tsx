import { createSignal, Show } from "solid-js";

import { Button } from "../../ui/button";

/** `?update=1` stands in for the service worker finding a new version; Studio never reloads on its own. */
const [ready, setReady] = createSignal(new URLSearchParams(location.search).has("update"));

export function UpdateBanner() {
  return (
    <Show when={ready()}>
      <div
        role="status"
        class="mx-2 mb-1 flex items-center gap-3 rounded-lg border border-border bg-surface px-3 py-1.5 text-sm md:mx-auto md:w-full md:max-w-xl"
      >
        <span class="flex-1">A new version of Studio is ready.</span>
        <Button size="sm" variant="tertiary" onClick={() => setReady(false)}>
          Later
        </Button>
        <Button size="sm" onClick={() => location.reload()}>
          Update
        </Button>
      </div>
    </Show>
  );
}
