import { useNavigate } from "@solidjs/router";
import { ChevronDown } from "lucide";

import type { StoreMedia } from "../../api/types.gen";
import { useCompareMedia } from "../../queries/compare";
import { hasPlugin, useMe } from "../../queries/settings";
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
/** The most images one comparison holds, as the Compare plugin allows. */
const MAX_COMPARED = 26;

type Applied = { picked: StoreMedia[]; actions: Actions; keep: (ids: number[]) => void };

/** A ghost menu button with a chevron, as the selection bar's menus use. */
const trigger = (label: string) => (p: object) => (
  <Button {...p} variant="ghost" size="sm" class="shrink-0">
    {label}
    <Icon of={ChevronDown} />
  </Button>
);

/** The item's entry at a menu path, unless it or a parent is unavailable. */
const at = (items: MenuItem[] | undefined, path: string[]): MenuItem | undefined => {
  const [label, ...rest] = path;
  const i = items?.find((x) => x.label === label);
  return !i || i.disabled ? undefined : rest.length ? at(i.items, rest) : i;
};

/** The first item's choices, submenus included, each applied to every selected item. */
const applied = (
  sel: Applied,
  menu: (m: StoreMedia) => MenuItem[],
  keepAsIs: (i: MenuItem) => boolean,
) => {
  const apply = (i: MenuItem, path: string[]): MenuItem =>
    keepAsIs(i)
      ? i
      : i.items
        ? { ...i, disabled: false, items: i.items.map((x) => apply(x, [...path, x.label])) }
        : {
            ...i,
            onSelect: () => {
              sel.picked.forEach((m) => at(menu(m), path)?.onSelect?.());
              sel.keep([]);
            },
          };
  return menu(sel.picked[0]).map((i) => apply(i, [i.label]));
};

export const animateItems = (sel: Applied): MenuItem[] =>
  applied(
    sel,
    (m) => sel.actions.menus.animate(m, false),
    (i) =>
      i.checked !== undefined ||
      i.label.includes("Composer") ||
      /^(Custom|Review Prompt)/.test(i.label),
  ).filter((i) => !i.label.includes("Composer") && !/^(Custom|Review Prompt)/.test(i.label));

export const editItems = (sel: Applied, people: boolean): MenuItem[] => {
  const images = sel.picked.filter((m) => m.kind === "image").map((m) => m.id);
  return [
    ...applied(
      sel,
      (m) => sel.actions.menus.edit(m, false),
      (i) => i.checked !== undefined || !!i.section?.includes("Model"),
    ).filter(
      (i) =>
        !i.label.includes("Composer") &&
        i.label !== "Ask for a Change…" &&
        i.label !== "Save Person…",
    ),
    ...(people
      ? [
          {
            divider: true,
            label: "Save Person…",
            disabled: !images.length || images.length > 12,
            onSelect: () => openSavePerson(images),
          },
        ]
      : []),
  ];
};

export const upscaleItems = (each: Each, actions: Actions): MenuItem[] => [
  { label: "2×", onSelect: each((m) => actions.upscale(m, { scale: 2 })) },
  { label: "4×", onSelect: each((m) => actions.upscale(m, { scale: 4 })) },
];

export const recreateItems = (sel: Applied, each: Each, compare?: MenuItem): MenuItem[] => [
  ...applied(sel, sel.actions.menus.recreate, () => false).filter((i) => i.label === "Recreate On"),
  { label: "Run Again", onSelect: each((m) => m.prompt && sel.actions.again(m)) },
  {
    label: "Run Again, Same Seed",
    onSelect: each((m) => m.prompt && sel.actions.again(m, { seed: m.settings.seed })),
  },
  ...(compare ? [compare] : []),
];

/** Compare on 2 to 26 selected images, opening the comparison it makes. */
export function useCompareSelected() {
  const me = useMe(),
    compare = useCompareMedia(),
    navigate = useNavigate();
  return (sel: Applied): MenuItem | undefined =>
    hasPlugin(me, "compare") && sel.picked[0]?.kind === "image"
      ? {
          divider: true,
          label: "Compare",
          disabled: sel.picked.length < 2 || sel.picked.length > MAX_COMPARED,
          onSelect: () =>
            void compare.mutate(sel.picked.map((m) => m.id)).then(({ id }) => {
              sel.keep([]);
              navigate(`/compare/${id}`);
            }, noop),
        }
      : undefined;
}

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

export function RecreateMenu(props: Applied & { each: Each; compare?: MenuItem }) {
  return (
    <Menu
      label="Recreate"
      placement="top-start"
      items={recreateItems(props, props.each, props.compare)}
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
  const me = useMe();
  return (
    <Menu
      label="Edit"
      placement="top-start"
      items={editItems(props, hasPlugin(me, "people"))}
      trigger={trigger("Edit")}
    />
  );
}
