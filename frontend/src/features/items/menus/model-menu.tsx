import { FileCog } from "lucide";

import type { StoreMedia } from "../../../api/types.gen";
import type { Menu, useItemChoices } from "../../../app/items/item-choices";
import type { MediaModel } from "../../../queries/models/models";
import { Icon } from "../../../ui/marks/icon";
import type { MenuItem } from "../../../ui/menus/menu";
import { type Batch, byHeading, choice } from "../../../ui/menus/menu-items";

/** Unique models across `items`, preserving first-seen order. */
export const unionModels = (
  items: StoreMedia[],
  of: (m: StoreMedia) => MediaModel[],
): MediaModel[] => {
  const seen = new Map<string, MediaModel>();
  for (const m of items)
    for (const model of of(m)) if (!seen.has(model.id)) seen.set(model.id, model);
  return [...seen.values()];
};

/**
 * The shared Model submenu row for Animate, Edit and Recreate: ticks the class or model the items
 * run on, offers `Use Default` while a model is remembered for the session, and says when an item
 * falls back to its default because the remembered model cannot take it.
 */
export function modelMenu(
  choices: ReturnType<typeof useItemChoices>,
  menu: Menu,
  m: StoreMedia,
  modelsFor: (items: StoreMedia[]) => MediaModel[],
  classesFor: (items: StoreMedia[], models: MediaModel[]) => MediaModel[] = () => [],
  group: StoreMedia[] = [m],
): MenuItem[] {
  const picked = choices.pickedModel(menu);
  if (modelsFor(group).length <= 1 && !picked) return [];
  const build = (items: StoreMedia[]): MenuItem => {
    const models = modelsFor(items);
    const classes = classesFor(items, models);
    const options = [
      ...classes.map((x) => ({ label: x.name, value: x.id })),
      ...byHeading(models, (x) => ({ label: x.name, value: x.id })),
    ];
    const row = choice(
      "Model",
      <Icon of={FileCog} />,
      options,
      choices.modelRow(items, menu, classes),
      (id) => id && choices.setModel(menu, id),
    );
    const fallen = items.some((x) => choices.fellBack(x, menu));
    const pickedName = choices.pickedModelName(menu);
    const rows = row.items ?? [];
    const reset: MenuItem[] = picked
      ? [
          {
            label: "Use Default",
            description: fallen && pickedName ? `${pickedName} can't take this.` : undefined,
            hint: choices.defaultModelLabel(items, menu, classes),
            keepOpen: true,
            onSelect: () => choices.clearModel(menu),
          },
        ]
      : [];
    const body =
      reset.length && rows[0] && !rows[0].section
        ? [{ ...rows[0], divider: true }, ...rows.slice(1)]
        : rows;
    return {
      ...row,
      description: fallen
        ? items.length > 1
          ? "Default used where needed."
          : "Using default for this item."
        : undefined,
      items: [...reset, ...body],
    };
  };
  return [{ ...build([m]), several: ({ items }: Batch) => build(items) }];
}
