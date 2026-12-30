import { Show } from "solid-js";

import type { DreamCast } from "../../../api/types.gen";
import { openCharacter } from "../../../app/openers/characters";
import { useCharacters } from "../../../queries/media/characters";
import { Button } from "../../../ui/buttons/button";
import { familyGroups } from "../../../ui/pickers/many-picker";
import { Group } from "../../../ui/rows/group";
import { NamePicker } from "./project-limits";

/** The people a project keeps: saved characters, or anyone while none is chosen. */
export function ProjectCast(props: { value: DreamCast; onChange: (cast: DreamCast) => void }) {
  const characters = useCharacters();
  const all = () => characters.data ?? [];
  // A character deleted since is left out, and goes with the next choice.
  const chosen = () => all().filter((c) => props.value.characters?.includes(c.id));
  const choose = (ids: number[]) => props.onChange({ characters: ids });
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
    </Group>
  );
}
