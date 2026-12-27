import { useNavigate } from "@solidjs/router";
import {
  Columns2,
  Download,
  Ellipsis,
  FolderPlus,
  LayoutDashboard,
  MessageSquare,
  type IconNode,
  SquareCheckBig,
  Trash2,
  X,
} from "lucide";
import { createMemo, For, onCleanup, Show } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { chatAbout } from "../../lib/handover";
import { desktop } from "../../lib/viewport";
import { useShownItems } from "../../queries/media";
import { hasPlugin, useMe } from "../../queries/settings";
import { ActionButton, BarDivider, NamedAction } from "../../ui/action-bar";
import { DISLIKE, LIKE, Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { byLabel, group } from "../../ui/menu-items";
import { SelectionBar as Bar } from "../../ui/selection-bar";
import { galleryToAdd, useAddToProject } from "../browse/add-to-project";
import { createAction, useItemActions } from "./actions";
import { useBulkRun } from "./bulk-run";
import { BOARD, confirmDelete, openMoodboard } from "./dialogs";
import { keptSeed } from "./recreate-menu";
import { selectAll } from "./select-all";
import {
  animateItems,
  editItems,
  recreateItems,
  upscaleItems,
  useCollectionItems,
  useCompareSelected,
  useReferenceSelected,
} from "./selection-menus";
import { chosen, selection, setSelecting, setSelection, setSelectionMenu } from "./selection-state";
import { downloadAll, shareItem } from "./share";
import { type Kind } from "./state";

const icon = (of: IconNode) => <Icon of={of} />;

/**
 * The selection bar: the count, quick selects and only the bulk actions that apply. A finished
 * action keeps just the items it failed on selected.
 */
export function SelectionBar(props: { kind: Kind; items: StoreMedia[] }) {
  const actions = useItemActions();
  const me = useMe();
  const navigate = useNavigate();
  const { media, run, remove, busy } = useBulkRun(() => props.kind);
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
  const keep = (failed: number[]) => setSelection(props.kind, failed);
  const each = (fn: (m: StoreMedia) => void) => () => {
    picked().forEach(fn);
    keep([]);
  };
  // A verdict every selected item already has shows pressed, and another tap takes it back.
  const all = (verdict: string) =>
    picked().length > 0 && picked().every((m) => m.verdict === verdict);
  const collectionItems = useCollectionItems();
  const toProject = useAddToProject();
  const compareSelected = useCompareSelected();
  const referenceSelected = useReferenceSelected();
  const sel = () => ({ picked: picked(), actions, keep });
  // Chat gets the items themselves, so "all of these" means them; audio clips don't attach to chat.
  const chatItems = (): MenuItem[] =>
    props.kind !== "audio" && hasPlugin(me, "chat") && picked().length <= 100
      ? [
          {
            label: "Chat About These",
            icon: icon(MessageSquare),
            onSelect: () => {
              chatAbout(picked());
              navigate("/chat");
            },
          },
        ]
      : [];
  const boardItems = (): MenuItem[] =>
    props.kind === "image" &&
    picked().length >= BOARD.min &&
    picked().length <= BOARD.max &&
    hasPlugin(me, "chat") &&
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
  // The bulk actions in the shared item-action order, each group its own section; the bar and
  // both menus show them from here.
  const groups = (): Record<"create" | "rate" | "share" | "record" | "delete", MenuItem[]> => ({
    create: !loaded()
      ? []
      : props.kind === "audio"
        ? // Uploaded clips have no text to run again.
          picked().some((m) => m.prompt)
          ? [
              {
                ...createAction("recreate"),
                split: true,
                onSelect: each((m) => m.prompt && actions.again(m, keptSeed(m))),
                items: recreateItems(sel(), each),
              },
            ]
          : []
        : [
            // A selection of clips extends them; one with pictures in it animates.
            {
              ...createAction(
                "animate",
                undefined,
                picked().every((m) => m.kind === "video"),
              ),
              items: animateItems(sel()),
            },
            ...(props.kind === "image" || picked().every((m) => m.kind === "video")
              ? [
                  {
                    ...createAction("edit"),
                    ...(props.kind === "image" && {
                      split: true,
                      onSelect: () => referenceSelected(sel()),
                    }),
                    items: editItems(sel(), referenceSelected),
                  },
                ]
              : []),
            {
              ...createAction("recreate"),
              ...(picked().some((m) => m.prompt) && {
                split: true,
                onSelect: each((m) => m.prompt && actions.again(m, keptSeed(m))),
              }),
              items: recreateItems(sel(), each),
            },
            ...(upscaleItems(sel()).length
              ? [
                  {
                    ...createAction("upscale"),
                    split: true,
                    onSelect: () => {
                      for (const m of picked().filter((x) => actions.menus.upscale.grows(x)))
                        actions.menus.upscale.runDefault(m);
                      keep([]);
                    },
                    items: upscaleItems(sel()),
                  },
                ]
              : []),
          ],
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
          keep([]);
        },
      },
      ...(loaded() ? shareItem(picked, keep) : []),
    ],
    record: byLabel([
      ...(loaded() && compareSelected(sel())
        ? [{ ...compareSelected(sel())!, icon: icon(Columns2) }]
        : []),
      {
        label: "Add to Collection",
        icon: icon(FolderPlus),
        items: collectionItems(chosen(props.kind), props.kind),
      },
      ...(loaded() ? chatItems() : []),
      ...(loaded() ? boardItems() : []),
      ...(loaded() && props.kind !== "audio" ? toProject(galleryToAdd(picked())) : []),
    ]),
    delete: [
      {
        label: "Delete",
        icon: icon(Trash2),
        danger: true,
        onSelect: () => confirmDelete(media().length, remove),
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
