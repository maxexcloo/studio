import { FileCog } from "lucide";

import type { StoreMedia } from "../../../api/types.gen";
import type { Menu, useItemChoices } from "../../../app/items/item-choices";
import type { MediaModel } from "../../../queries/models/models";
import { Icon } from "../../../ui/marks/icon";
import type { MenuItem } from "../../../ui/menus/menu";
import { type Batch, byHeading, choice } from "../../../ui/menus/menu-items";

/**
 * The shared Model submenu row for Animate, Edit and Recreate: ticks the class or model the items
 * run on, offers `Use Default` while a model is remembered for the session, and says when an item
 * falls back to its default because the remembered model cannot take it.
 */
export function modelMenu(
  choices: ReturnType<typeof useItemChoices>,
  menu: Menu,
  m: StoreMedia,
  models: MediaModel[],
  classes: MediaModel[] = [],
): MenuItem[] {
  const picked = choices.pickedModel(menu);
  if (models.length <= 1 && !picked) return [];
  const options = [
    ...classes.map((x) => ({ label: x.name, value: x.id })),
    ...byHeading(models, (x) => ({ label: x.name, value: x.id })),
  ];
  const build = (items: StoreMedia[]): MenuItem => {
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
