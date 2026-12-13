import { ChevronDown } from "lucide";

import type { StoreMedia } from "../../api/types.gen";
import { useAddToCollection, useCollections, useRemoveFromCollection } from "../../queries/views";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import type { useItemActions } from "./actions";
import { askText } from "./dialogs";
import { noop } from "./item-jobs";
import { openSavePerson } from "./save-person";
import { setSelection } from "./selection-state";
import { choices, type Kind } from "./state";

type Actions = ReturnType<typeof useItemActions>;
type Each = (fn: (m: StoreMedia) => void) => () => void;
type Applied = { picked: StoreMedia[]; actions: Actions; keep: (ids: number[]) => void };

/** A ghost menu button with a chevron, as the selection bar's menus use. */
const trigger = (label: string) => (p: object) => (
  <Button {...p} variant="ghost" size="sm" class="shrink-0">
    {label}
    <Icon of={ChevronDown} />
  </Button>
);

/** The first item's choices, each applied to every selected item. */
const applied = (
  sel: Applied,
  menu: (m: StoreMedia) => MenuItem[],
  keepAsIs: (i: MenuItem) => boolean,
) =>
  menu(sel.picked[0]).map((i) =>
    keepAsIs(i)
      ? i
      : {
          ...i,
          onSelect: () => {
            sel.picked.forEach((m) =>
              menu(m)
                .find((x) => x.label === i.label)
                ?.onSelect?.(),
            );
            sel.keep([]);
          },
        },
  );

export const animateItems = (sel: Applied): MenuItem[] =>
  applied(
    sel,
    sel.actions.menus.animate,
    (i) =>
      i.checked !== undefined ||
      i.label.includes("Composer") ||
      /^(Custom|Review Motion)/.test(i.label),
  ).filter((i) => !i.label.includes("Composer") && !/^(Custom|Review Motion)/.test(i.label));

export const editItems = (sel: Applied): MenuItem[] => {
  const people = sel.picked.filter((m) => m.kind === "image").map((m) => m.id);
  return [
    ...applied(
      sel,
      sel.actions.menus.edit,
      (i) => i.checked !== undefined || !!i.section?.includes("Model"),
    ).filter(
      (i) =>
        !i.label.includes("Composer") &&
        i.label !== "Ask for a Change…" &&
        i.label !== "Save Person…",
    ),
    {
      divider: true,
      label: "Save Person…",
      disabled: !people.length || people.length > 12,
      onSelect: () => openSavePerson(people),
    },
  ];
};

export const upscaleItems = (each: Each, actions: Actions): MenuItem[] => [
  { label: "2×", onSelect: each((m) => actions.upscale(m, { scale: 2 })) },
  { label: "4×", onSelect: each((m) => actions.upscale(m, { scale: 4 })) },
];

export const recreateItems = (each: Each, actions: Actions): MenuItem[] => [
  { label: "Run Again", onSelect: each((m) => m.prompt && actions.again(m)) },
  {
    label: "Same Seed",
    onSelect: each((m) => m.prompt && actions.again(m, { seed: m.settings.seed })),
  },
];

/** The collections to add the ids to, then a new one. */
export function useCollectionItems(ids: () => number[], kind: () => Kind) {
  const addTo = useAddToCollection(),
    removeFrom = useRemoveFromCollection(),
    collections = useCollections();
  const view = () => choices(kind()).view;
  return (): MenuItem[] => [
    ...[...(collections.isSuccess ? (collections.data ?? []) : [])]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((c) => ({
        label: c.name,
        hint: String(c.count),
        onSelect: () => void addTo.mutate({ collection: c.id, ids: ids() }).catch(noop),
      })),
    {
      divider: true,
      label: "New Collection…",
      onSelect: () =>
        askText({
          title: "New Collection",
          label: "Name",
          action: "Create",
          run: (name) => void addTo.mutate({ name, ids: ids() }).catch(noop),
        }),
    },
    ...(view().startsWith("collection:")
      ? [
          {
            divider: true,
            label: "Remove from Collection",
            onSelect: () =>
              void removeFrom
                .mutate({ collection: view().slice(11), ids: ids() })
                .then(() => setSelection(kind(), []))
                .catch(noop),
          },
        ]
      : []),
  ];
}

export function AnimateMenu(props: Applied) {
  return (
    <Menu
      label="Animate"
      placement="top-start"
      items={animateItems(props)}
      trigger={trigger("Animate")}
    />
  );
}

export function UpscaleMenu(props: { each: Each; actions: Actions }) {
  return (
    <Menu
      label="Upscale"
      placement="top-start"
      items={upscaleItems(props.each, props.actions)}
      trigger={trigger("Upscale")}
    />
  );
}

export function RecreateMenu(props: { each: Each; actions: Actions }) {
  return (
    <Menu
      label="Recreate"
      placement="top-start"
      items={recreateItems(props.each, props.actions)}
      trigger={trigger("Recreate")}
    />
  );
}

export function CollectionMenu(props: { ids: number[]; kind: Kind }) {
  const items = useCollectionItems(
    () => props.ids,
    () => props.kind,
  );
  return (
    <Menu
      label="Add to Collection"
      placement="top-end"
      items={items()}
      trigger={trigger("Add to Collection")}
    />
  );
}

export function EditMenu(props: Applied) {
  return (
    <Menu label="Edit" placement="top-start" items={editItems(props)} trigger={trigger("Edit")} />
  );
}
