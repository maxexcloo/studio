import { Show } from "solid-js";

import type { DreamCast } from "../../api/types.gen";
import { useCharacters } from "../../queries/characters";
import { ready } from "../../queries/client";
import { hasPlugin, useMe } from "../../queries/settings";
import { Group } from "../../ui/group";
import { SwitchRow } from "../../ui/switch";
import { PeoplePicker } from "../characters/people-picker";
import { noPictures } from "../composer/character-prompt";

/** The people a project keeps: saved characters, and those chosen in Taste; none chosen allows anyone. */
export function ProjectCast(props: { value: DreamCast; onChange: (cast: DreamCast) => void }) {
  const me = useMe();
  const characters = useCharacters();
  const chosen = () =>
    (ready(characters) ?? []).filter((c) => props.value.characters?.includes(c.id));
  return (
    <Group title="Cast">
      <div class="space-y-2 py-3">
        <PeoplePicker
          value={props.value.characters ?? []}
          onChange={(characters) => props.onChange({ ...props.value, characters })}
        />
        <Show when={noPictures(chosen())}>
          {(note) => <p class="text-xs text-muted">{note()}</p>}
        </Show>
      </div>
      <Show when={hasPlugin(me, "taste")}>
        <SwitchRow
          label="Dream Characters"
          hint="Also draws people from those chosen in Taste."
          checked={!!props.value.taste}
          onChange={(taste) => props.onChange({ ...props.value, taste })}
        />
      </Show>
    </Group>
  );
}
