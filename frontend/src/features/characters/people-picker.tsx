import { Show } from "solid-js";

import { useCharacters } from "../../queries/characters";
import { ready } from "../../queries/client";
import { Button } from "../../ui/button";
import { familyGroups } from "../../ui/many-picker";
import { NamePicker } from "../../ui/name-picker";
import { openCharacter } from "./open";

/** Saved characters by name, for a setting that keeps some of them; without any it makes the first. */
export function PeoplePicker(props: { value: number[]; onChange: (ids: number[]) => void }) {
  const characters = useCharacters();
  const all = () => ready(characters) ?? [];
  // A character deleted since is left out, and goes with the next choice.
  const chosen = () => all().filter((c) => props.value.includes(c.id));
  return (
    <Show
      when={all().length}
      fallback={
        <Button
          size="sm"
          variant="secondary"
          onClick={() => openCharacter({ onSaved: (c) => props.onChange([c.id]) })}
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
        onChange={(ids) => props.onChange(ids.map(Number))}
      />
    </Show>
  );
}
