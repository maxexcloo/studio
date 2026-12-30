import { Plus, UserRound } from "lucide";
import { type ComponentProps, createSignal, For, Show } from "solid-js";

import { thumbUrl } from "../../../api/media";
import type { StoreCharacter } from "../../../api/types.gen";
import { openCharacter } from "../../../app/openers/characters";
import { matches } from "../../../lib/lists/search";
import { desktop } from "../../../lib/screen/viewport";
import { ready } from "../../../queries/client/client";
import { useCharacters } from "../../../queries/media/characters";
import { Button } from "../../../ui/buttons/button";
import { SearchField } from "../../../ui/fields/text-field";
import { Empty } from "../../../ui/marks/empty";
import { Icon } from "../../../ui/marks/icon";
import { PickerChip } from "../../../ui/pickers/picker-chip";
import { picturesOf } from "../draft/character-prompt";
import { CharacterGrid } from "./reference-characters";

/** As many as a chat or a draft keeps, one for each reference an image model usually takes. */
export const MOST_CHARACTERS = 4;

/** The saved characters a chat keeps in everything it generates, or a draft holds, by face with their names, or their count on phones. */
export function CharactersChip(props: {
  characters: number[];
  /** The characters now kept, and the one just added or taken out. */
  onCharacters: (ids: number[], c: StoreCharacter, add: boolean) => void;
  /** Named and sized as the composer's other chips. */
  composer?: boolean;
  /** A form's field, which shows every name, and None. */
  field?: boolean;
  /** The most it takes, four unless given. */
  most?: number;
  /** One line on how they are used. */
  note?: string;
  pictures?: ComponentProps<typeof CharacterGrid>["pictures"];
}) {
  const saved = useCharacters();
  const listed = () => ready(saved) ?? [];
  const kept = () => props.characters.flatMap((id) => listed().find((c) => c.id === id) ?? []);
  const ids = () => kept().map((c) => c.id);
  const full = () => kept().length >= (props.most ?? MOST_CHARACTERS);
  const names = () =>
    kept()
      .map((c) => c.name)
      .join(", ");
  const [q, setQ] = createSignal("");
  const found = () => listed().some((c) => matches(`${c.name} ${c.appearance}`, q()));
  return (
    <PickerChip
      label="Characters"
      size={props.composer ? "sm" : "md"}
      tall
      panel={!props.field}
      shrink
      active={!props.field && !!kept().length}
      select={props.field}
      text={
        props.field ? (
          names() || "None"
        ) : props.composer ? (
          `Characters${kept().length ? ` · ${kept().length}` : ""}`
        ) : desktop() && kept().length ? (
          <span class="block max-w-28 truncate">{names()}</span>
        ) : kept().length > 1 ? (
          kept().length
        ) : undefined
      }
      icon={
        <Show when={kept().length} fallback={!props.field && <Icon of={UserRound} />}>
          <span class="flex shrink-0 -space-x-2">
            <For each={desktop() ? kept() : kept().slice(0, 1)} keyed={(c) => c.id}>
              {(c) => (
                <Show when={picturesOf(c())[0]} fallback={<Icon of={UserRound} />}>
                  {(id) => (
                    <img
                      src={thumbUrl({ id: id() })}
                      alt=""
                      class="size-5 rounded-xs object-cover ring-2 ring-default"
                    />
                  )}
                </Show>
              )}
            </For>
          </span>
        </Show>
      }
    >
      {(close) => (
        <div class="flex flex-1 flex-col gap-3">
          <div class="flex items-center gap-1">
            <SearchField
              class="min-w-0 flex-1"
              label="Search Characters"
              value={q()}
              onChange={setQ}
            />
            <Button
              variant="ghost"
              label="New Character"
              onClick={() => {
                close();
                // One made from here joins what it was made for, while there is room.
                openCharacter({
                  onSaved: (c) => !full() && props.onCharacters([...ids(), c.id], c, true),
                });
              }}
            >
              <Icon of={Plus} />
            </Button>
          </div>
          <Show when={props.note}>{(note) => <p class="text-xs text-muted">{note()}</p>}</Show>
          <Show
            when={found()}
            fallback={<Empty compact>{listed().length ? "No Matches" : "No Characters"}</Empty>}
          >
            <CharacterGrid
              characters={listed()}
              q={q()}
              picked={(c) => ids().includes(c.id)}
              most={full()}
              onPick={(c, add) =>
                props.onCharacters(
                  add ? [...ids(), c.id] : ids().filter((id) => id !== c.id),
                  c,
                  add,
                )
              }
              pictures={props.pictures}
            />
          </Show>
        </div>
      )}
    </PickerChip>
  );
}
