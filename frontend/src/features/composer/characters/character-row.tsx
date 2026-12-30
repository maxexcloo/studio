// Character: a picture for a saved person, or to start a new one from, in every item's menu.
import { UserRound, UserRoundPlus } from "lucide";

import type { StoreCharacter } from "../../../api/types.gen";
import { openCharacter } from "../../../app/openers/characters";
import { useOpenComposer } from "../../../app/viewer/over";
import { awaiting, ready } from "../../../queries/client/client";
import { useCharacters } from "../../../queries/media/characters";
import { Icon } from "../../../ui/marks/icon";
import type { MenuItem } from "../../../ui/menus/menu";
import { toast } from "../../../ui/notices/toast";
import { characterShape } from "./character-shape";
import { composeWith } from "./reference-characters";

/** What the notice offers once a person is saved. */
type Offered = (c: StoreCharacter) => { label: string; onClick: () => void } | undefined;

/**
 * Character's row for a picture: the saved people, A–Z, then New Character…, which is the row itself
 * while nobody is saved, and greyed until they are read. `take` gives the picture's ID, importing it first where it must. A screen's
 * own `offered` stands in for the notice's Use in Composer.
 */
export function useCharacterRow(offered?: Offered) {
  const characters = useCharacters();
  const openComposer = useOpenComposer();
  // Nobody is taken to be saved while the people can't be read, so a picture can still start one.
  const people = () => (awaiting(characters) ? undefined : (ready(characters) ?? []));
  return (take: () => number | Promise<number | undefined>): MenuItem => {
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
    const row = characterShape(people(), (c) => void open(c));
    const icon = (of: typeof UserRound) => <Icon of={of} />;
    return {
      ...row,
      icon: icon(row.items ? UserRound : UserRoundPlus),
      items: row.items?.map((r) => (r.divider ? { ...r, icon: icon(UserRoundPlus) } : r)),
    };
  };
}
