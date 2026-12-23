import { Check } from "lucide";
import { createSignal, For, Show } from "solid-js";

import { displayUrl, thumbUrl } from "../../api/media";
import { kept } from "../../lib/entry";
import { follow } from "../../lib/link";
import type { DreamKind } from "../../queries/dream";
import { useAcceptDiscard, useDeleteDiscards, usePast } from "../../queries/dream-projects";
import { Button } from "../../ui/button";
import { Confirm } from "../../ui/confirm";
import { Empty } from "../../ui/empty";
import { DISLIKE, Icon } from "../../ui/icon";
import { More } from "../../ui/load-more";
import { Segmented } from "../../ui/segmented";
import { HoverClip, useHoverPlay } from "../../ui/tile-media";
import { Toolbar } from "../../ui/toolbar";
import { useOpenViewer } from "../viewer/link";

const KINDS: { value: DreamKind | ""; label: string }[] = [
  { value: "", label: "All" },
  { value: "image", label: "Images" },
  { value: "video", label: "Videos" },
];

/** Settings › Discards: this week's discards from Dream's deck, each of which can still be kept, and Delete All. */
export function Discards() {
  const [kind, setKind] = kept<DreamKind | "">("discards:kind", "");
  const past = usePast(kind, () => "discarded");
  const accept = useAcceptDiscard();
  const purge = useDeleteDiscards();
  const openViewer = useOpenViewer();
  const [confirming, setConfirming] = createSignal(false);
  const results = () => past.data.pages.flatMap((p) => p.results ?? []);
  const ids = () => results().map((x) => x.mediaId);
  return (
    <div class="flex w-full flex-1 flex-col space-y-3 pb-8">
      <Toolbar
        noun="Discards"
        start={<Segmented label="Kind" value={kind()} options={KINDS} onChange={setKind} />}
        tools={
          <Button
            variant="secondary"
            size="sm"
            class="text-danger"
            disabled={!results().length}
            onClick={() => setConfirming(true)}
          >
            Delete All
          </Button>
        }
      />
      <Show when={results().length} fallback={<Empty>No Discards</Empty>}>
        <div class="grid grid-cols-[repeat(auto-fill,minmax(7rem,1fr))] gap-1 md:grid-cols-[repeat(auto-fill,minmax(10rem,1fr))]">
          <For each={results()} keyed={(r) => r.mediaId}>
            {(r) => (
              <Tile
                kind={r().kind}
                id={r().mediaId}
                prompt={r().prompt}
                hidden={r().hidden}
                href={openViewer.href({ id: r().mediaId, kind: r().kind }, ids())}
                onOpen={() =>
                  openViewer({ id: r().mediaId, kind: r().kind }, ids(), (id) => accept.mutate(id))
                }
                onAccept={() => accept.mutate(r().mediaId)}
              />
            )}
          </For>
        </div>
      </Show>
      <More query={past} />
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
    </div>
  );
}

/** A discard's dimmed still, which opens it, with Accept; a video plays under the mouse as other tiles' do. */
function Tile(props: {
  kind: string;
  id: number;
  prompt: string;
  hidden?: boolean;
  href: string;
  onOpen: () => void;
  onAccept: () => void;
}) {
  const clip = useHoverPlay(() => props.kind === "video");
  return (
    <div class="relative aspect-square overflow-hidden rounded-sm bg-default">
      <a
        href={props.href}
        onClick={(e) => follow(e, props.onOpen)}
        onPointerEnter={clip.enter}
        onPointerLeave={clip.leave}
        draggable="false"
        aria-label={props.prompt}
        class="relative block size-full outline-none focus-visible:status-focused"
      >
        <img
          src={thumbUrl({ id: props.id })}
          alt=""
          loading="lazy"
          class="size-full object-cover opacity-50"
        />
        <HoverClip src={displayUrl({ id: props.id })} playing={clip.playing()} />
      </a>
      <Show when={props.hidden}>
        <Icon of={DISLIKE} class="pointer-events-none absolute bottom-1 left-1" />
      </Show>
      <Button
        variant="secondary"
        size="sm"
        label="Accept"
        class="absolute top-1 right-1"
        onClick={props.onAccept}
      >
        <Icon of={Check} />
      </Button>
    </div>
  );
}
