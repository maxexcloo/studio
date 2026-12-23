import { createEffect, createSignal, Show } from "solid-js";

import { persisted } from "../../lib/persisted";
import { release, releaseNotes } from "../../lib/release";
import { desktop } from "../../lib/viewport";
import { onUpdateReady, update } from "../../pwa/register";
import { useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { SNACKBAR } from "../../ui/notice-slot";
import { toast } from "../../ui/toast";

const [seen, saveSeen] = persisted("release", { tag: "" }, true);

/** Tells of a newer release once, after the reload onto it; a first visit only notes the release. */
export function useReleaseNotice() {
  const me = useMe();
  createEffect(
    () => release(me.data?.version)?.tag,
    (tag) => {
      if (!tag || tag === seen.tag) return;
      if (seen.tag)
        toast(`You're on ${tag}`, {
          action: {
            label: "See What's New",
            onClick: () => window.open(releaseNotes(tag), "_blank", "noopener,noreferrer"),
          },
        });
      saveSeen({ tag });
    },
  );
}

const [updateReady, setUpdateReady] = createSignal(
  new URLSearchParams(location.search).has("update"),
);
onUpdateReady(() => setUpdateReady(true));

/**
 * A newer build's worker has taken control; the prompt offers a reload, which never happens by
 * itself. A bar under a phone's top bar, and on desktop a snackbar that stays in the toaster.
 */
export function UpdateBanner() {
  return (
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
  );
}
