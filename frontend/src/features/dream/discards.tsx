import { Check, SquareCheck, SquareCheckBig, Trash2, X } from "lucide";
import { createMemo, createSignal, onCleanup, onSettled, Show } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { documentScroller } from "../../lib/document-scroll";
import { kept } from "../../lib/entry";
import { desktop } from "../../lib/viewport";
import type { DreamKind } from "../../queries/dream";
import { useAcceptDiscard, useDeleteDiscards, usePast } from "../../queries/dream-projects";
import { useItems } from "../../queries/media";
import { useModels } from "../../queries/models";
import { usePreferences } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Confirm } from "../../ui/confirm";
import { Empty } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { More } from "../../ui/load-more";
import { Menu, MoreButton } from "../../ui/menu";
import { SelectionBar } from "../../ui/selection-bar";
import { ShowMenu } from "../../ui/show-menu";
import { SwitchRow } from "../../ui/switch";
import { Toolbar } from "../../ui/toolbar";
import { Grid } from "../gallery/grid";
import type { Cell } from "../gallery/layout";
import {
  selecting,
  selection,
  setSelecting,
  setSelection,
  setSelectionMenu,
} from "../gallery/selection-state";
import { choices, columnsOf } from "../gallery/state";
import { DisplayMenu, galleryShow } from "../gallery/view-menu";
import { useOpenViewer } from "../viewer/link";
import { type Reason, REASONS } from "./verdict";

const KINDS: { value: DreamKind | ""; label: string }[] = [
  { value: "", label: "All" },
  { value: "image", label: "Images" },
  { value: "video", label: "Videos" },
];

const NONE = new Map<number, never>();

/**
 * Settings › Discards: what Dream's deck discarded, in the gallery's grid, each of which can still be
 * kept, and Delete All.
 */
export function Discards() {
  const [kind, setKind] = kept<DreamKind | "">("discards:kind", "");
  const past = usePast(kind, () => "discarded");
  const accept = useAcceptDiscard();
  const purge = useDeleteDiscards();
  const openViewer = useOpenViewer();
  const prefs = usePreferences(),
    models = useModels();
  const [confirming, setConfirming] = createSignal(false);
  const [includeUnreviewed, setIncludeUnreviewed] = createSignal(false);
  const ids = createMemo(() =>
    past.data.pages.flatMap((p) => p.results ?? []).map((r) => r.mediaId),
  );
  // The discards as the gallery's own items, less any accepted since they were read.
  const read = useItems(() => (past.isSuccess ? ids() : []), true);
  const cells = createMemo((): Cell[] => {
    const listed = new Set(ids());
    return (read.data ?? [])
      .filter((m) => listed.has(m.id))
      .map((item) => ({ type: "media" as const, item }));
  });
  const reasons = createMemo(
    () =>
      new Map(
        past.data.pages
          .flatMap((p) => p.results ?? [])
          .flatMap((r) => (r.reason ? [[r.mediaId, REASONS[r.reason as Reason]] as const] : [])),
      ),
  );
  const unreviewedCount = createMemo(() => {
    const setAside = reasons();
    return cells().filter((c) => c.type === "media" && setAside.has(c.item.id) && !c.item.viewedAt)
      .length;
  });
  // The layer's section scrolls on desktop and the window on a phone.
  let root!: HTMLDivElement;
  const [pane, setPane] = createSignal<HTMLElement>();
  onSettled(() => void setPane(root.closest<HTMLElement>(".pane") ?? undefined));
  onCleanup(() => setSelecting("discards", false));
  const acceptSelected = () => {
    for (const id of selection("discards")) accept.mutate(id);
    setSelecting("discards", false);
  };
  return (
    <div ref={root} class="flex w-full flex-1 flex-col space-y-3 pb-8">
      <Toolbar
        noun="Discards"
        start={
          <ShowMenu value={kind()} options={KINDS} onChange={(v) => setKind(v as DreamKind | "")} />
        }
        tools={<DisplayMenu kind="discards" />}
        select={
          <Button
            variant="ghost"
            label="Select"
            aria-pressed={selecting("discards") ? "true" : "false"}
            disabled={!ids().length}
            onClick={() => setSelecting("discards", !selecting("discards"))}
          >
            <Icon of={SquareCheck} />
          </Button>
        }
        primary={
          <Menu
            label="More"
            trigger={(p) => <MoreButton {...p} />}
            items={[
              {
                label: "Delete All",
                icon: <Icon of={Trash2} />,
                danger: true,
                disabled: !ids().length,
                onSelect: () => {
                  setIncludeUnreviewed(false);
                  setConfirming(true);
                },
              },
            ]}
          />
        }
      />
      <Show when={ids().length} fallback={<Empty>No Discards</Empty>}>
        <Show when={pane()}>
          {(el) => (
            // Tiles reach the layout's media inset, as the gallery's do.
            <div class="-mx-(--media-text-inset)">
              <Grid
                kind="discards"
                cells={cells()}
                days={false}
                columns={columnsOf(choices("discards"))}
                layout={choices("discards").layout}
                show={galleryShow(prefs.data)}
                compactDays={false}
                models={models.isSuccess ? models.data : undefined}
                lines={NONE}
                differs={NONE}
                reasons={reasons()}
                upscaling={NONE}
                scroller={() => (desktop() ? el() : documentScroller())}
                shown
                pane={el()}
                onEnd={() => {}}
                onOpen={(m: StoreMedia) =>
                  openViewer({ id: m.id, kind: m.kind }, ids(), (id) => accept.mutate(id))
                }
                onAccept={(m: StoreMedia) => accept.mutate(m.id)}
              />
            </div>
          )}
        </Show>
      </Show>
      <More query={past} />
      <Show when={selecting("discards")}>
        <Selected ids={ids()} onAccept={acceptSelected} />
      </Show>
      <Confirm
        open={confirming()}
        onOpenChange={setConfirming}
        title="Delete All Discards"
        action="Delete"
        danger
        onConfirm={() => purge.mutate(includeUnreviewed())}
      >
        <Show
          when={unreviewedCount() > 0}
          fallback={<p>Discarded results are permanently deleted. Kept ones stay.</p>}
        >
          <div class="space-y-3">
            <p>
              Reviewed discards are permanently deleted. Kept results and unreviewed results set
              aside by Dream stay.
            </p>
            <SwitchRow
              label="Also Delete Unreviewed"
              hint={`${unreviewedCount()} set aside by Dream have not been reviewed yet.`}
              checked={includeUnreviewed()}
              onChange={setIncludeUnreviewed}
            />
          </div>
        </Show>
      </Confirm>
    </div>
  );
}

/** The selection's bar, held at the section's foot, and the same choices on a right-click. */
function Selected(props: { ids: number[]; onAccept: () => void }) {
  const exit = () => setSelecting("discards", false);
  const all = () => setSelection("discards", props.ids);
  const menu = () => [
    { label: "Exit Selection", icon: <Icon of={X} />, onSelect: exit },
    { label: "Select All", icon: <Icon of={SquareCheckBig} />, onSelect: all },
    {
      label: "Accept",
      icon: <Icon of={Check} />,
      disabled: !selection("discards").size,
      onSelect: props.onAccept,
    },
  ];
  setSelectionMenu(() => menu);
  onCleanup(() => setSelectionMenu((cur) => (cur === menu ? undefined : cur)));
  return (
    <div class="pointer-events-none sticky bottom-(--kb) mt-auto z-(--layer-raised) pb-[max(--spacing(3),calc(env(safe-area-inset-bottom)-var(--kb)))]">
      <SelectionBar
        inline
        count={selection("discards").size}
        onExit={exit}
        total={props.ids.length}
        onAll={all}
      >
        <Show when={selection("discards").size}>
          <Button variant="ghost" size="sm" class="shrink-0" onClick={props.onAccept}>
            Accept
          </Button>
        </Show>
      </SelectionBar>
    </div>
  );
}
