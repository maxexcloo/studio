import { Show } from "solid-js";

import { Button } from "../../ui/button";
import { setUpdateReady, updateReady } from "./worker";

export function UpdateBanner() {
  return (
    <Show when={updateReady()}>
      <div
        role="status"
        class="mx-2 mb-1 flex items-center gap-3 rounded-lg border border-border bg-surface px-3 py-1.5 text-sm md:mx-auto md:w-full md:max-w-xl"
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
