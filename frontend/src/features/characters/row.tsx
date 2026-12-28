// Character: a picture for a saved person, or to start a new one from, in every item's menu.
import { UserRound, UserRoundPlus } from "lucide";

import type { StoreCharacter } from "../../api/types.gen";
import { byName } from "../../lib/sort";
import { useCharacters } from "../../queries/characters";
import { ready } from "../../queries/client";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { toast } from "../../ui/toast";
import { useOpenComposer } from "../composer/over";
import { composeWith } from "../composer/reference-characters";
import { openCharacter } from "./open";

/** What the notice offers once a person is saved. */
type Offered = (c: StoreCharacter) => { label: string; onClick: () => void } | undefined;

/**
 * Character's row for a picture: the saved people, A–Z, then New Character…, which is the row itself
 * while nobody is saved. `take` gives the picture's ID, importing it first where it must. A screen's
 * own `offered` stands in for the notice's Use in Composer.
 */
export function useCharacterRow(offered?: Offered) {
  const characters = useCharacters();
  const openComposer = useOpenComposer();
  return (take: () => number | Promise<number | undefined>): MenuItem => {
    const saved = (ready(characters) ?? []).toSorted(byName);
    const open = async (character?: StoreCharacter) => {
      const id = await take();
      if (!id) return;
      openCharacter({
        ...(character ? { character, picture: id } : { source: id }),
        onSaved: (c) =>
          void toast.success(character ? `Added to ${c.name}` : `Created ${c.name}`, {
            action: offered?.(c) ?? {
              label: "Use in Composer",
              onClick: () => {
                composeWith(c);
                openComposer();
              },
            },
          }),
      });
    };
    const create = { label: "New Character…", onSelect: () => void open() };
    const people = [
      ...saved.map((c) => ({ label: c.name, onSelect: () => void open(c) })),
      { ...create, icon: <Icon of={UserRoundPlus} />, divider: true },
    ];
    return {
      ...(saved.length ? { label: "Character", items: people } : create),
      icon: <Icon of={saved.length ? UserRound : UserRoundPlus} />,
    };
  };
}
