import { useNavigate } from "@solidjs/router";
import {
  Columns2,
  Download,
  Ellipsis,
  FolderPlus,
  MessageSquare,
  type IconNode,
  SquareCheckBig,
  Trash2,
  X,
} from "lucide";
import { For, onCleanup, Show } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { chatAbout } from "../../lib/handover";
import { desktop, wide } from "../../lib/viewport";
import { useItems } from "../../queries/media";
import { hasPlugin, useMe } from "../../queries/settings";
import { ActionButton, NamedAction } from "../../ui/action-bar";
import { DISLIKE, LIKE, Icon } from "../../ui/icon";
import { buttonLabel, Menu, type MenuItem } from "../../ui/menu";
import { group } from "../../ui/menu-items";
import { SelectionBar as Bar } from "../../ui/selection-bar";
import { galleryToAdd, useAddToProject } from "../browse/add-to-project";
import { createAction, useItemActions } from "./actions";
import { useBulkRun } from "./bulk-run";
import { confirmDelete } from "./dialogs";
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
  const read = useItems(beyond);
  const picked = () =>
    [...props.items, ...(read.isSuccess ? (read.data ?? []) : [])].filter((m) =>
      selection(props.kind).has(m.id),
    );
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
  // Chat gets the items themselves, so "all of these" means them.
  const chatItems = (): MenuItem[] =>
    hasPlugin(me, "chat") && picked().length <= 100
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
          ? [{ ...createAction("recreate"), items: recreateItems(sel(), each) }]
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
            ...(compareSelected(sel())
              ? [{ ...compareSelected(sel())!, icon: icon(Columns2) }]
              : []),
            ...(props.kind === "image"
              ? [{ ...createAction("edit"), items: editItems(sel(), referenceSelected) }]
              : []),
            { ...createAction("recreate"), items: recreateItems(sel(), each) },
            { ...createAction("upscale"), items: upscaleItems(each, actions) },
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
    record: [
      {
        label: "Add to Collection",
        icon: icon(FolderPlus),
        items: collectionItems(chosen(props.kind), props.kind),
      },
      ...(loaded() ? chatItems() : []),
      ...(loaded() && props.kind !== "audio" ? toProject(galleryToAdd(picked())) : []),
    ],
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
  // A phone's bar keeps the likes in reach; everything else is in one ⋯, Delete last. A portrait
  // tablet names the create actions too, so the bar stays one row.
  const overflow = (): MenuItem[] =>
    sections(desktop() ? ["record", "share", "delete"] : ["create", "record", "share", "delete"]);
  // Right-click while selecting offers everything the bar does.
  setSelectionMenu(() => () => [
    { label: "Exit Selection", icon: icon(X), onSelect: () => setSelecting(props.kind, false) },
    { label: "Select All", icon: icon(SquareCheckBig), onSelect: () => void selectAll(props.kind) },
    ...sections(["create", "rate", "record", "share", "delete"]),
  ]);
  onCleanup(() => setSelectionMenu(undefined));

  return (
    <Bar
      count={selection(props.kind).size}
      busy={busy()}
      onExit={() => setSelecting(props.kind, false)}
      onAll={() => void selectAll(props.kind)}
    >
      {/* As tall as the bar's actions, so choosing the first item never changes its height. */}
      <span class="ml-auto h-12 @max-xs:h-11" />
      <Show when={selection(props.kind).size}>
        <Show when={desktop()}>
          <For each={groups().create} keyed={(i) => i.label}>
            {(i) => <BarAction item={i()} start />}
          </For>
        </Show>
        <ActionButton label={like()} on={all("star")} mark onClick={rate("star")}>
          <Icon of={LIKE} class={all("star") ? "fill-star text-star" : undefined} />
        </ActionButton>
        <ActionButton label={dislike()} on={all("hide")} mark onClick={rate("hide")}>
          <Icon of={DISLIKE} class={all("hide") ? "fill-danger text-danger" : undefined} />
        </ActionButton>
        <Show
          when={wide()}
          fallback={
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
          }
        >
          <For
            each={[...groups().record, ...groups().share, ...groups().delete]}
            keyed={(i) => i.label}
          >
            {(i) => <BarAction item={i()} />}
          </For>
        </Show>
      </Show>
    </Bar>
  );
}

/**
 * A selection row as a bar button, opening its submenu as a menu; `start` is a create action, shown
 * by name and opening from the bar's left, and the rest are their icons alone.
 */
function BarAction(props: { item: MenuItem; start?: boolean }) {
  const button = (p: object) => (
    <Show
      when={props.start}
      fallback={
        <ActionButton
          {...p}
          label={props.item.label}
          class={props.item.danger ? "text-danger" : undefined}
        >
          {props.item.icon}
        </ActionButton>
      }
    >
      <NamedAction
        {...p}
        label={props.item.label}
        icon={props.item.icon}
        menu={!!props.item.items}
      />
    </Show>
  );
  return (
    <Show
      when={props.item.items}
      fallback={button({
        get disabled() {
          return props.item.disabled;
        },
        onClick: () => props.item.onSelect?.(),
      })}
    >
      {(items) => (
        <Menu
          label={props.item.label}
          placement={props.start ? "top-start" : "top-end"}
          items={items()}
          trigger={button}
          lone={(item) => (
            <BarAction item={{ ...item, label: buttonLabel(item.label) }} start={props.start} />
          )}
        />
      )}
    </Show>
  );
}
