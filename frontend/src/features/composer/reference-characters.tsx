import { UserRound } from "lucide";
import { For, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { StoreCharacter } from "../../api/types.gen";
import { matches } from "../../lib/search";
import { Empty } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Ring, Tick } from "../../ui/selection-bar";
import { PILL } from "../../ui/tile-corners";
import { addReference, draft, switchKind, updateDraft } from "./draft";
import { SCROLLS } from "./picker";

/** A character's pictures in the order a model's slots take them, as Studio's `Character.Pictures` does. */
export const picturesOf = (c: StoreCharacter) =>
  [c.face, c.body, c.angle, c.scene, c.expressions].filter((id): id is number => !!id);

/** Whether the character's appearance is in the prompt as its own block. */
export function hasAppearance(c: StoreCharacter, prompt: string) {
  const appearance = c.appearance.trim();
  if (!appearance) return false;
  const escaped = appearance.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|\\n{2,})${escaped}(?:\\n{2,}|$)`).test(prompt.trim());
}

/** The prompt starting with the character's appearance, once, as Studio's `Character.Prompt` does. */
export function withCharacter(c: StoreCharacter, prompt: string) {
  const appearance = c.appearance.trim();
  return !appearance || hasAppearance(c, prompt) ? prompt : `${appearance}\n\n${prompt}`.trim();
}

/** The prompt without the character's appearance block, wherever it sits. */
export function withoutCharacter(c: StoreCharacter, prompt: string) {
  const appearance = c.appearance.trim();
  if (!appearance) return prompt;
  const escaped = appearance.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return prompt
    .trim()
    .replace(new RegExp(`(?:^|\\n{2,})${escaped}(?=\\n{2,}|$)`), "")
    .replace(/^\n+/, "");
}

/** Use in Composer: the image draft takes the character's pictures and starts with its appearance. */
export function composeWith(c: StoreCharacter) {
  switchKind("image");
  for (const id of picturesOf(c)) addReference(id);
  updateDraft({ prompt: withCharacter(c, draft().prompt) });
}

/** Adds a character's pictures and appearance to the draft as it stands, its pictures as `field`. */
export const addCharacter = (c: StoreCharacter, field: "references" | "pictures") =>
  updateDraft({
    [field]: [...new Set([...draft()[field], ...picturesOf(c)])],
    prompt: withCharacter(c, draft().prompt),
  });

/** The account's characters as tiles: a tap adds one, or takes it back once added. */
export function CharacterGrid(props: {
  characters: StoreCharacter[];
  q: string;
  picked: (c: StoreCharacter) => boolean;
  onPick: (c: StoreCharacter, add: boolean) => void;
}) {
  const shown = () => props.characters.filter((c) => matches(`${c.name} ${c.appearance}`, props.q));
  return (
    <div
      role="group"
      aria-label="Characters"
      class={[
        "grid auto-rows-max grid-cols-[repeat(auto-fill,minmax(6.5rem,1fr))] gap-1.5 select-none",
        SCROLLS,
      ]}
    >
      <For
        each={shown()}
        keyed={(c) => c.id}
        fallback={
          <Empty compact class="col-span-full py-8">
            {props.characters.length ? "No Matches" : "No Characters"}
          </Empty>
        }
      >
        {(c) => (
          <div class="group relative aspect-square overflow-hidden rounded-tile bg-media after:pointer-events-none after:absolute after:inset-0 after:rounded-tile after:ring-1 after:ring-on-media/10 after:ring-inset has-focus-visible:status-focused-field">
            <button
              type="button"
              aria-label={c().name}
              aria-pressed={props.picked(c()) ? "true" : "false"}
              onClick={() => props.onPick(c(), !props.picked(c()))}
              class="grid size-full cursor-pointer place-items-center text-muted no-callout outline-none"
            >
              <Show when={picturesOf(c())[0]} fallback={<Icon of={UserRound} class="size-6" />}>
                {(id) => (
                  <img
                    src={thumbUrl({ id: id() })}
                    alt=""
                    decoding="async"
                    draggable="false"
                    class="absolute inset-0 size-full object-cover"
                  />
                )}
              </Show>
              <Tick hover on={props.picked(c())} />
              <Show when={props.picked(c())}>
                <Ring />
              </Show>
            </button>
            <span
              class={`pointer-events-none absolute right-(--tile-inset) bottom-(--tile-inset) left-(--tile-inset) w-fit max-w-[calc(100%-2*var(--tile-inset))] ${PILL}`}
            >
              <span class="truncate">{c().name}</span>
            </span>
          </div>
        )}
      </For>
    </div>
  );
}
