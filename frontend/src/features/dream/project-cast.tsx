import { Show } from "solid-js";

import type { DreamCast } from "../../api/types.gen";
import { useCharacters } from "../../queries/characters";
import { hasPlugin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Group } from "../../ui/group";
import { familyGroups } from "../../ui/many-picker";
import { SwitchRow } from "../../ui/switch";
import { openCharacter } from "../characters/open";
import { NamePicker } from "./project-limits";

/** The people a project keeps: saved characters and the account's Taste cast; none chosen allows anyone. */
export function ProjectCast(props: { value: DreamCast; onChange: (cast: DreamCast) => void }) {
  const me = useMe();
  const characters = useCharacters();
  const all = () => characters.data ?? [];
  // A character deleted since is left out, and goes with the next choice.
  const chosen = () => all().filter((c) => props.value.characters?.includes(c.id));
  const choose = (ids: number[]) => props.onChange({ ...props.value, characters: ids });
  return (
    <Group title="Cast">
      <div class="py-3">
        <Show
          when={all().length}
          fallback={
            <Button
              size="sm"
              variant="secondary"
              onClick={() => openCharacter({ onSaved: (c) => choose([c.id]) })}
            >
              New Character…
            </Button>
          }
        >
          <NamePicker
            label="Characters"
            value={chosen().map((c) => String(c.id))}
            name={(id) => all().find((c) => String(c.id) === id)?.name ?? ""}
            groups={(q) =>
              familyGroups(
                all().map((c) => ({ id: String(c.id), name: c.name, family: "" })),
                q,
              )
            }
            onChange={(ids) => choose(ids.map(Number))}
          />
        </Show>
      </div>
      <Show when={hasPlugin(me, "taste")}>
        <SwitchRow
          label="Taste Cast"
          hint="Draws people from the cast in Taste."
          checked={!!props.value.taste}
          onChange={(taste) => props.onChange({ ...props.value, taste })}
        />
      </Show>
    </Group>
  );
}
