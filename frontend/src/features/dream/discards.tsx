import { Check, SquareCheck, SquareCheckBig, Trash2, X } from "lucide";
import { createEffect, createMemo, createSignal, Loading, onCleanup, Show } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { choices, choose } from "../../app/gallery/gallery-state";
import {
  clearSelection,
  selecting,
  selection,
  setSelecting,
  setSelection,
  setSelectionMenu,
} from "../../app/gallery/selected";
import { useOpenViewer } from "../../app/viewer/viewer-link";
import { desktop } from "../../lib/screen/viewport";
import { documentScroller } from "../../lib/scroll/document-scroll";
import { usePreferences } from "../../queries/account/settings";
import { useMediaList } from "../../queries/media/media";
import { useModels } from "../../queries/models/models";
import { SelectionBar } from "../../ui/bars/selection-bar";
import { ShowMenu, Toolbar } from "../../ui/bars/toolbar";
import { Zoom } from "../../ui/bars/zoom";
import { Button } from "../../ui/buttons/button";
import { Confirm } from "../../ui/dialogs/confirm";
import { SwitchRow } from "../../ui/fields/switch";
import { FilterPopup } from "../../ui/filters/filter-popup";
import { Empty, LoadingState } from "../../ui/marks/empty";
import { Icon } from "../../ui/marks/icon";
import { Menu, MoreButton } from "../../ui/menus/menu";
import { More } from "../../ui/pages/load-more";
import { clearFilters, filtersChanged } from "../gallery/filters/defaults";
import { FilterChips } from "../gallery/filters/filter-chips";
import { FilterBody } from "../gallery/filters/filter-preload";
import { listFilter, narrowed } from "../gallery/filters/filters";
import { useTypedSearch } from "../gallery/filters/typed-search";
import { Grid } from "../gallery/grid/grid";
import { columnsOf, setColumns } from "../gallery/layout/columns";
import { CLOSE, type Cell } from "../gallery/layout/layout";
import { galleryShow } from "../gallery/views/display-rows";
import { DisplayMenu } from "../gallery/views/view-menu";
import { type Reason, REASONS } from "./deck/verdict";
import { useAcceptDiscard, useDeleteDiscards } from "./queries/deck";

const KINDS = [
  { value: "all", label: "All" },
  { value: "image", label: "Images" },
  { value: "video", label: "Videos" },
];

const NONE = new Map<number, never>();

/**
 * Settings › Discards: what Dream's deck discarded, in the gallery's grid with its search and
 * filters, each of which can still be kept, and Delete All.
 */
export function Discards() {
  const c = () => choices("discards");
  const [text, type] = useTypedSearch(() => "discards");
  const list = useMediaList(() => listFilter("discards"));
  const accept = useAcceptDiscard();
  const purge = useDeleteDiscards();
  const openViewer = useOpenViewer();
  const prefs = usePreferences(),
    models = useModels();
  const [confirming, setConfirming] = createSignal(false);
  const [includeUnreviewed, setIncludeUnreviewed] = createSignal(false);
  // What was listed stays until a changed search or filter has its first page.
  const items = createMemo<StoreMedia[] | undefined>((was) =>
    list.isSuccess ? list.items() : was,
  );
  const ids = createMemo(() => (items() ?? []).map((m) => m.id));
  const cells = createMemo((): Cell[] => {
    const close = list.close();
    return (items() ?? []).map((item) => ({ item, ...(close.has(item.id) && { under: CLOSE }) }));
  });
  /** Whether the list may leave out some of the discards. */
  const partial = () => c().view !== "all" || narrowed("discards");
  const empty = () => !!items() && !ids().length && !partial();
  // Events patch an item without its reason, so one read before stays.
  const reasons = createMemo<Map<number, string>>(
    (was) =>
      new Map([
        ...(was ?? []),
        ...(items() ?? []).flatMap((m) =>
          m.discard
            ? [[m.id, [REASONS[m.discard as Reason], m.fault].filter(Boolean).join(" · ")] as const]
            : [],
        ),
      ]),
  );
  const unreviewedCount = createMemo(
    () => (items() ?? []).filter((m) => reasons().has(m.id) && !m.viewedAt).length,
  );
  // A changed search or filter empties the selection, so nothing off screen is accepted.
  createEffect(
    () => JSON.stringify({ ...listFilter("discards"), from: c().date }),
    (now, was) => {
      if (was !== undefined && now !== was) clearSelection("discards");
    },
  );
  // The layer's section scrolls on desktop and the window on a phone.
  const [grid, setGrid] = createSignal<HTMLElement>();
  const [pane, setPane] = createSignal<HTMLElement>();
  createEffect(grid, (el) => void setPane(el?.closest<HTMLElement>(".pane") ?? undefined));
  onCleanup(() => setSelecting("discards", false));
  const acceptSelected = () => {
    for (const id of selection("discards")) accept.mutate(id);
    setSelecting("discards", false);
  };
  return (
    <>
      <Toolbar
        noun="Discards"
        start={
          <ShowMenu
            value={c().view}
            options={KINDS}
            onChange={(view) => choose("discards", { view })}
          />
        }
        filters={
          <FilterPopup
            active={filtersChanged("discards")}
            onReset={() => clearFilters("discards", c().q)}
            class="w-128 outline-none"
            disabled={empty()}
          >
            <Loading fallback={<LoadingState label="Loading Filters" />}>
              <FilterBody kind="discards" />
            </Loading>
          </FilterPopup>
        }
        q={text()}
        onQ={type}
        searchDisabled={empty()}
        after={
          <Show when={desktop()}>
            <FilterChips kind="discards" inline />
          </Show>
        }
        zoom={
          // A feed has one column, so there are no tiles to size.
          <Show when={desktop() && c().layout !== "feed"}>
            <Zoom
              class="mx-2"
              columns={columnsOf("discards")}
              onChange={(n) => setColumns("discards", n)}
            />
          </Show>
        }
        tools={<DisplayMenu kind="discards" />}
        select={
          <Button
            variant="ghost"
            label="Select"
            aria-pressed={selecting("discards") ? "true" : "false"}
            disabled={!ids().length && !selecting("discards")}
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
                disabled: !ids().length && !partial(),
                onSelect: () => {
                  setIncludeUnreviewed(false);
                  setConfirming(true);
                },
              },
            ]}
          />
        }
      />
      <Show when={!desktop()}>
        <FilterChips kind="discards" />
      </Show>
      <Show
        when={ids().length}
        fallback={
          // Reading the list waits for its first page, or shows why it failed.
          <Show when={items() ?? list.data}>
            <Empty>{partial() ? "No Matches" : "No Discards"}</Empty>
          </Show>
        }
      >
        {/* Tiles reach the layout's media inset, as the gallery's do. */}
        <div ref={setGrid} class="-mx-(--media-text-inset)">
          <Show when={pane()}>
            {(el) => (
              <Grid
                kind="discards"
                cells={cells()}
                days={false}
                columns={columnsOf("discards")}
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
                more={false}
                onEnd={() => {}}
                onOpen={(m: StoreMedia) =>
                  openViewer({ id: m.id, kind: m.kind }, ids(), (id) => accept.mutate(id))
                }
                onAccept={(m: StoreMedia) => accept.mutate(m.id)}
              />
            )}
          </Show>
        </div>
      </Show>
      <More query={list} />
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
          when={partial() || unreviewedCount() > 0}
          fallback={<p>Discarded results are permanently deleted. Kept ones stay.</p>}
        >
          <div class="space-y-3">
            <p>
              {partial() && "This deletes every discard, not only those listed. "}
              Reviewed discards are permanently deleted. Kept results and unreviewed results set
              aside by Dream stay.
            </p>
            <SwitchRow
              label="Also Delete Unreviewed"
              hint={
                partial()
                  ? "Deletes those Dream set aside that have not been reviewed yet."
                  : `${unreviewedCount()} set aside by Dream have not been reviewed yet.`
              }
              checked={includeUnreviewed()}
              onChange={setIncludeUnreviewed}
            />
          </div>
        </Show>
      </Confirm>
    </>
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
      divider: true,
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
