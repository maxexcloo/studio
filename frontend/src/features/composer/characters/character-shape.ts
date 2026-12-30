import type { StoreCharacter } from "../../../api/types.gen";
import { byName } from "../../../lib/lists/sort";
import type { MenuItem } from "../../../ui/menus/menu";

/**
 * Character's row as the saved people stand: them A–Z then New Character…, or New Character… alone
 * while nobody is saved. Until they are read it is Character, greyed, so a menu opened early never
 * offers a row that turns into another as it is pressed.
 */
export const characterShape = (
  people: StoreCharacter[] | undefined,
  open: (character?: StoreCharacter) => void,
): MenuItem => {
  if (!people) return { label: "Character", disabled: true, items: [] };
  const create: MenuItem = { label: "New Character…", onSelect: () => open() };
  // It keeps Character's place in an A–Z list.
  if (!people.length) return { ...create, slot: "Character" };
  return {
    label: "Character",
    items: [
      ...people.toSorted(byName).map((c) => ({ label: c.name, onSelect: () => open(c) })),
      { ...create, divider: true },
    ],
  };
};
