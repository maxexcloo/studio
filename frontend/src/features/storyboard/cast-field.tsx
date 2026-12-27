import { Show } from "solid-js";

import { useCharacters } from "../../queries/characters";
import { ready } from "../../queries/client";
import { Labelled } from "../../ui/group";
import { familyGroups, ManyPicker } from "../../ui/many-picker";
import { PickerChip } from "../../ui/picker-chip";
import { noPictures } from "../composer/character-prompt";

/** Which saved characters a storyboard or a shot shows; nothing while none are saved. */
export function CastField(props: { value: number[]; onChange: (ids: number[]) => void }) {
  const characters = useCharacters();
  const all = () => ready(characters) ?? [];
  // A character deleted since is left out, and goes with the next save.
  const chosen = () => all().filter((c) => props.value.includes(c.id));
  return (
    <Show when={all().length}>
      <Labelled label="Characters">
        <div class="flex">
          <PickerChip
            label="Characters"
            select
            tall
            text={
              chosen()
                .map((c) => c.name)
                .join(", ") || "None"
            }
          >
            {() => (
              <ManyPicker
                label="Search Characters"
                groups={(q) =>
                  familyGroups(
                    all().map((c) => ({ id: String(c.id), name: c.name, family: "" })),
                    q,
                  )
                }
                id={(c) => c.id}
                value={chosen().map((c) => String(c.id))}
                onChange={(ids) => props.onChange(ids.map(Number))}
                empty="No Matches"
              >
                {(c) => <span class="block truncate">{c().name}</span>}
              </ManyPicker>
            )}
          </PickerChip>
        </div>
        <Show when={noPictures(chosen())}>
          {(note) => <p class="text-xs text-muted">{note()}</p>}
        </Show>
      </Labelled>
    </Show>
  );
}
