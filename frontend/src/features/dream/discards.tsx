import { Check, Trash2 } from "lucide";
import { createSignal, For, Loading, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import { follow } from "../../lib/link";
import { desktop } from "../../lib/viewport";
import { useAcceptDiscard, useDeleteDiscards, usePast } from "../../queries/dream-projects";
import { Button } from "../../ui/button";
import { Confirm } from "../../ui/confirm";
import { Empty, LoadingState } from "../../ui/empty";
import { DISLIKE, Icon } from "../../ui/icon";
import { Sheet } from "../../ui/sheet";
import { useOpenViewer } from "../viewer/link";
import { KINDS } from "./deck-head";
import { discardsOpen, prefs, setDiscardsOpen } from "./state";

/** This week's discards of the deck's kind, each of which can still be kept, and Delete All. */
export function Discards() {
  // Held here, as the list closes when a discard opens in the viewer, which accepts through it too.
  const accept = useAcceptDiscard();
  return (
    <Sheet
      open={discardsOpen()}
      onOpenChange={setDiscardsOpen}
      title={`Discarded ${KINDS.find((k) => k.value === prefs.kind)!.label}`}
      placement="right"
      tall={!desktop()}
      actions={
        <Show when={discardsOpen()}>
          <Loading fallback={null}>
            <DeleteAll />
          </Loading>
        </Show>
      }
    >
      <Show when={discardsOpen()}>
        <Loading fallback={<LoadingState label="Loading Discards" />}>
          <List accept={(id) => accept.mutate(id)} />
        </Loading>
      </Show>
    </Sheet>
  );
}

const useDiscards = () =>
  usePast(
    () => prefs.kind,
    () => "discarded",
  );

/** Deletes every discard of the kind, after asking. */
function DeleteAll() {
  const past = useDiscards();
  const purge = useDeleteDiscards();
  const [confirming, setConfirming] = createSignal(false);
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        class="text-danger"
        disabled={!past.data.pages.some((p) => p.results?.length)}
        onClick={() => setConfirming(true)}
      >
        <Icon of={Trash2} />
        Delete All
      </Button>
      <Confirm
        open={confirming()}
        onOpenChange={setConfirming}
        title="Delete All Discards"
        action="Delete"
        danger
        onConfirm={() => purge.mutate()}
      >
        Discarded results are permanently deleted. Kept ones stay.
      </Confirm>
    </>
  );
}

function List(props: { accept: (mediaId: number) => void }) {
  const openViewer = useOpenViewer();
  const past = useDiscards();
  const results = () => past.data.pages.flatMap((p) => p.results ?? []);
  const open = (mediaId: number, kind: string) => {
    setDiscardsOpen(false);
    openViewer(
      { id: mediaId, kind },
      results().map((x) => x.mediaId),
      props.accept,
    );
  };
  return (
    <div class="flex flex-1 flex-col gap-3 pb-4">
      <Show
        when={results().length}
        fallback={<Empty title="No Discards">This week's discards show here.</Empty>}
      >
        <div class="grid grid-cols-3 gap-1">
          <For each={results()} keyed={(r) => r.mediaId}>
            {(r) => (
              <div class="relative aspect-square overflow-hidden rounded-sm bg-default">
                <a
                  href={openViewer.href(
                    { id: r().mediaId, kind: r().kind },
                    results().map((x) => x.mediaId),
                  )}
                  onClick={(e) => follow(e, () => open(r().mediaId, r().kind))}
                  draggable="false"
                  aria-label={r().prompt}
                  class="block size-full outline-none focus-visible:status-focused"
                >
                  <img
                    src={thumbUrl({ id: r().mediaId })}
                    alt=""
                    loading="lazy"
                    class="size-full object-cover opacity-50"
                  />
                </a>
                <Show when={r().hidden}>
                  <Icon of={DISLIKE} class="pointer-events-none absolute bottom-1 left-1" />
                </Show>
                <Button
                  variant="secondary"
                  size="sm"
                  label="Accept"
                  class="absolute top-1 right-1"
                  onClick={() => props.accept(r().mediaId)}
                >
                  <Icon of={Check} />
                </Button>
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
    </div>
  );
}
