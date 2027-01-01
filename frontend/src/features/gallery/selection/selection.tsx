import { Columns2, Download, Ellipsis, LayoutDashboard, SquareCheckBig, Trash2, X } from "lucide";
import { createMemo, For, onCleanup, Show } from "solid-js";

import type { StoreMedia } from "../../../api/types.gen";
import { type Kind } from "../../../app/gallery/gallery-state";
import {
  chosen,
  finished,
  selection,
  setSelecting,
  setSelection,
  setSelectionMenu,
} from "../../../app/gallery/selected";
import { usePostRows } from "../../../app/pages/slots";
import { desktop } from "../../../lib/screen/viewport";
import { useMe } from "../../../queries/account/settings";
import { useShownItems } from "../../../queries/media/media";
import { ActionButton, BarDivider, NamedAction } from "../../../ui/bars/action-bar";
import { SelectionBar as Bar } from "../../../ui/bars/selection-bar";
import { DISLIKE, LIKE, Icon, icon } from "../../../ui/marks/icon";
import { Menu, type MenuItem } from "../../../ui/menus/menu";
import { group, menuSection } from "../../../ui/menus/menu-items";
import { openMoodboard } from "../../items/dialogs/dialogs";
import { createAction, useItemActions } from "../../items/menus/actions";
import { keptSeed } from "../../items/menus/recreate-menu";
import {
  animateDefault,
  animateItems,
  editItems,
  HANDED,
  recreateItems,
  upscaleItems,
  useChatAboutThese,
  useCollectionItems,
  useCompareSelected,
} from "../../items/menus/selection-menus";
import { BOARD, galleryToAdd, useAddToProject } from "../../items/send/add-to-project";
import { downloadAll, shareItem } from "../../items/send/share";
import { useBulkRun } from "./bulk-run";
import { selectAll, selectingAll } from "./keys";

/**
 * The selection bar: the count, quick selects and only the bulk actions that apply. A finished
 * action keeps just the items it failed on selected.
 */
export function SelectionBar(props: { kind: Kind; items: StoreMedia[] }) {
  const actions = useItemActions();
  const me = useMe();
  const chatAboutThese = useChatAboutThese();
  const { run, remove, busy } = useBulkRun(() => props.kind);
  // What runs on each item, rather than on Studio, needs them all loaded. Select All may reach
  // past the loaded pages: up to a hundred items beyond them are read here, and more hide those actions.
  const beyond = () => {
    const have = new Set(props.items.map((m) => m.id));
    const ids = [...selection(props.kind)].filter((id) => !have.has(id));
    return ids.length <= 100 ? ids : [];
  };
  const read = useShownItems(beyond);
  // A new result can push a chosen item off the loaded pages; it stays picked while it is read again,
  // so what acts on it, and any menu open from there, stays too.
  const picked = createMemo<StoreMedia[]>((was = []) => {
    const now = [...props.items, ...(read.data ?? [])];
    const have = new Set<number>();
    return [...now, ...was].filter(
      (m) => selection(props.kind).has(m.id) && !have.has(m.id) && have.add(m.id),
    );
  });
  const loaded = () => picked().length === selection(props.kind).size;
  const clear = () => setSelection(props.kind, []);
  const each = (fn: (m: StoreMedia) => void) => () => {
    picked().forEach(fn);
    clear();
  };
  // A verdict every selected item already has shows pressed, and another tap takes it back.
  const all = (verdict: string) =>
    picked().length > 0 && picked().every((m) => m.verdict === verdict);
  const collectionItems = useCollectionItems();
  const toProject = useAddToProject();
  const toPost = usePostRows();
  const compareSelected = useCompareSelected();
  const sel = () => {
    const items = picked(),
      asked = items.map((m) => m.id);
    const done = (failed: number[] = []) => finished(props.kind, asked, failed);
    return { picked: items, actions, done };
  };
  /** Whether sound is among the selection, which nothing for pictures and videos takes. */
  const heard = () => picked().some((m) => m.kind === "audio");
  const chatItems = (): MenuItem[] =>
    picked().length <= HANDED && !heard() ? chatAboutThese(picked) : [];
  const boardItems = (): MenuItem[] =>
    props.kind === "image" &&
    picked().length >= BOARD.min &&
    picked().length <= BOARD.max &&
    me.data?.access.features?.promptAssistant
      ? [
          {
            label: "Moodboard",
            description: "Finds the look these share.",
            icon: icon(LayoutDashboard),
            onSelect: () => openMoodboard(picked()),
          },
        ]
      : [];
  const like = () => (all("star") ? "Undo Like" : "Like"),
    dislike = () => (all("hide") ? "Undo Dislike" : "Dislike");
  const rate = (verdict: "star" | "hide") => () => run(all(verdict) ? "neutral" : verdict);
  // Each create menu's rows are built as it opens, not each time the bar reads its actions.
  const recreate = (): MenuItem => ({
    ...createAction("recreate"),
    ...(picked().some((m) => m.prompt) && {
      split: true,
      onSelect: each((m) => m.prompt && actions.again(m, keptSeed(m))),
    }),
    get items() {
      return recreateItems(sel());
    },
  });
  const create = (): MenuItem[] => {
    // Sound is only made again, where it has text to run; an upload has none.
    if (heard()) return picked().some((m) => m.prompt) ? [recreate()] : [];
    const clips = picked().every((m) => m.kind === "video");
    return [
      // A selection of clips extends them; one with pictures in it animates.
      {
        ...createAction("animate", undefined, clips),
        ...animateDefault(sel()),
        get items() {
          return animateItems(sel());
        },
      },
      ...(props.kind === "image" || clips
        ? [
            {
              ...createAction("edit"),
              ...(props.kind === "image" && {
                split: true,
                onSelect: () => {
                  actions.menus.edit.reference(picked());
                  clear();
                },
              }),
              get items() {
                return editItems(sel());
              },
            },
          ]
        : []),
      recreate(),
      ...(picked().some(actions.menus.upscale.grows)
        ? [
            {
              ...createAction("upscale"),
              split: true,
              onSelect: () => {
                picked()
                  .filter(actions.menus.upscale.grows)
                  .forEach(actions.menus.upscale.runDefault);
                clear();
              },
              get items() {
                return upscaleItems(sel());
              },
            },
          ]
        : []),
    ];
  };
  // The bulk actions in the shared item-action order, each group its own section; the bar and
  // both menus show them from here.
  const groups = (): Record<"create" | "rate" | "share" | "record" | "delete", MenuItem[]> => ({
    create: loaded() ? create() : [],
    rate: [
      { label: like(), icon: icon(LIKE), onSelect: rate("star") },
      { label: dislike(), icon: icon(DISLIKE), onSelect: rate("hide") },
    ],
    share: [
      {
        label: "Download",
        icon: icon(Download),
        onSelect: () => {
          downloadAll(picked(), chosen(props.kind));
          clear();
        },
      },
      ...(loaded() ? toPost(picked(), sel().done) : []),
      ...(loaded() ? shareItem(picked(), sel().done) : []),
    ],
    record: menuSection([
      ...(loaded() && compareSelected(sel())
        ? [{ ...compareSelected(sel())!, icon: icon(Columns2) }]
        : []),
      collectionItems(chosen(props.kind), props.kind),
      ...(loaded() ? chatItems() : []),
      ...(loaded() ? boardItems() : []),
      ...(loaded() && !heard() ? toProject(galleryToAdd(picked())) : []),
    ]),
    delete: [
      {
        label: "Delete",
        icon: icon(Trash2),
        danger: true,
        onSelect: remove,
      },
    ],
  });
  const sections = (keys: (keyof ReturnType<typeof groups>)[]) => {
    const g = groups();
    return selection(props.kind).size ? keys.flatMap((k) => group(g[k])) : [];
  };
  // As the viewer's bar: the create actions by name, a hairline, the likes, then everything else in
  // one ⋯, Delete last. Select All leads it on a phone, whose bar has no room for All beside them.
  const selectEvery = (): MenuItem => ({
    label: "Select All",
    icon: icon(SquareCheckBig),
    disabled: selectingAll(props.kind),
    onSelect: () => void selectAll(props.kind),
  });
  const tight = () => !desktop() && selection(props.kind).size > 0;
  const overflow = (): MenuItem[] => [
    ...(tight() ? [selectEvery()] : []),
    ...sections(["record", "share", "delete"]),
  ];
  // Right-click while selecting offers everything the bar does.
  const menu = () => [
    { label: "Exit Selection", icon: icon(X), onSelect: () => setSelecting(props.kind, false) },
    selectEvery(),
    ...sections(["create", "rate", "record", "share", "delete"]),
  ];
  setSelectionMenu(() => menu);
  onCleanup(() => setSelectionMenu((cur) => (cur === menu ? undefined : cur)));

  return (
    <Bar
      count={selection(props.kind).size}
      busy={busy()}
      onExit={() => setSelecting(props.kind, false)}
      onAll={() => void selectAll(props.kind)}
      all={selectingAll(props.kind)}
      tight={tight()}
    >
      {/* As tall as the bar's actions, so choosing the first item never changes its height. */}
      <span class="ml-auto h-12 @max-xs:h-11" />
      <Show when={selection(props.kind).size}>
        <Show when={groups().create.length}>
          {/* On a phone these narrow first, as Dream's, so the rest keep their 44 px. */}
          <div
            class={
              desktop()
                ? "contents"
                : "flex min-w-0 flex-1 justify-end [&_button]:w-auto! [&_button]:max-w-12 [&_button]:min-w-0! [&_button]:flex-1"
            }
          >
            <For each={groups().create} keyed={(i) => i.label}>
              {(i) => <CreateAction item={i()} />}
            </For>
          </div>
          <BarDivider />
        </Show>
        <ActionButton label={like()} on={all("star")} mark onClick={rate("star")}>
          <Icon of={LIKE} class={all("star") ? "fill-star text-star" : undefined} />
        </ActionButton>
        <ActionButton label={dislike()} on={all("hide")} mark onClick={rate("hide")}>
          <Icon of={DISLIKE} class={all("hide") ? "fill-danger text-danger" : undefined} />
        </ActionButton>
        <Menu
          label="More"
          placement="top-end"
          items={overflow()}
          trigger={(p) => (
            <ActionButton {...p} label="More">
              <Icon of={Ellipsis} />
            </ActionButton>
          )}
        />
      </Show>
    </Bar>
  );
}

/** A create action by name, opening its menu, or running its one row. */
function CreateAction(props: { item: MenuItem }) {
  return (
    <Menu
      label={props.item.label}
      placement="top-start"
      items={props.item.items!}
      trigger={(p) => <NamedAction {...p} label={props.item.label} icon={props.item.icon} menu />}
    />
  );
}
