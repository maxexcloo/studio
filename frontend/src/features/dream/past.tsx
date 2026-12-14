import { Check, Trash2 } from "lucide";
import { createSignal, For, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import { useAcceptDiscard, useDeleteDiscards, usePast } from "../../queries/dream-projects";
import { Button } from "../../ui/button";
import { Confirm } from "../../ui/confirm";
import { Empty } from "../../ui/empty";
import { DISLIKE, LIKE, Icon } from "../../ui/icon";
import { Segmented } from "../../ui/segmented";
import { useOpenViewer } from "../viewer/link";
import { KindSwitch } from "./deck-head";
import { Note } from "./note";
import { prefs } from "./state";
import { REASONS } from "./verdict";

type Filter = "all" | "kept" | "discarded";
const reason = (r: string) => REASONS[r as keyof typeof REASONS] ?? "Disliked";

/** Past: this week's results and what you decided, with discards you can still keep. */
export function Past() {
  const openViewer = useOpenViewer();
  const [filter, setFilter] = createSignal<Filter>("all");
  const past = usePast(
    () => prefs.kind,
    () => {
      const choice = filter();
      return choice === "all" ? "" : choice;
    },
  );
  const results = () => past.data.pages.flatMap((p) => p.results ?? []);
  const accept = useAcceptDiscard();
  const purge = useDeleteDiscards();
  const [confirming, setConfirming] = createSignal(false);
  const week = () => past.data.pages[0].week;
  return (
    <div class="flex w-full flex-1 flex-col space-y-3 px-(--page-inset) pb-8">
      <div class="space-y-0.5 py-1">
        <p class="text-sm tabular-nums">
          This week: Made {week().made} · Decided {week().decided} · Kept {week().kept}
        </p>
        <p class="text-xs text-muted">
          {(week().reasons ?? []).map((r) => `${reason(r.reason)} ${r.count}`).join(" · ")}
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <KindSwitch />
        <Segmented
          label="Show"
          value={filter()}
          onChange={setFilter}
          options={[
            { value: "all", label: "All" },
            { value: "kept", label: "Kept" },
            { value: "discarded", label: "Discarded" },
          ]}
        />
        <span class="flex-1" />
        <Button variant="ghost" size="sm" class="text-danger" onClick={() => setConfirming(true)}>
          <Icon of={Trash2} />
          Delete All Discards
        </Button>
      </div>
      <Show
        when={results().length}
        fallback={
          <Empty>
            <Note title="Nothing This Week">Cards you judge this week show here.</Note>
          </Empty>
        }
      >
        <div class="grid grid-cols-3 gap-1 md:grid-cols-6">
          <For each={results()}>
            {(r) => (
              <div class="group relative aspect-square overflow-hidden rounded-sm bg-default">
                <button
                  type="button"
                  aria-label={r.prompt}
                  onClick={() =>
                    openViewer(
                      { id: r.mediaId, kind: r.kind },
                      results().map((x) => x.mediaId),
                    )
                  }
                  class="size-full outline-none focus-visible:status-focused"
                >
                  <img
                    src={thumbUrl({ id: r.mediaId })}
                    alt=""
                    loading="lazy"
                    class={["size-full object-cover", { "opacity-50": r.choice === "pass" }]}
                  />
                </button>
                <Show when={r.choice === "like"}>
                  <Icon
                    of={LIKE}
                    class="pointer-events-none absolute bottom-1 left-1 fill-white text-white"
                  />
                </Show>
                <Show when={r.hidden}>
                  <Icon
                    of={DISLIKE}
                    class="pointer-events-none absolute bottom-1 left-1 text-white"
                  />
                </Show>
                <Show when={r.choice === "pass"}>
                  <Button
                    variant="ghost"
                    size="sm"
                    label="Keep"
                    class="absolute top-0 right-0 bg-transparent! text-white drop-shadow md:top-1 md:right-1 md:bg-black/50! md:[@media(hover:hover)]:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100"
                    onClick={() => accept.mutate(r.mediaId)}
                  >
                    <Icon of={Check} />
                  </Button>
                </Show>
              </div>
            )}
          </For>
        </div>
      </Show>
      <Show when={past.hasNextPage}>
        <div class="flex justify-center">
          <Button
            variant="secondary"
            disabled={past.isFetchingNextPage}
            onClick={() => past.fetchNextPage()}
          >
            Load More
          </Button>
        </div>
      </Show>
      <Confirm
        open={confirming()}
        onOpenChange={setConfirming}
        title="Delete All Discards"
        action="Delete"
        danger
        onConfirm={() => purge.mutate()}
      >
        Results you discarded are deleted for good. Kept ones stay.
      </Confirm>
    </div>
  );
}
