import { Ellipsis, UserRound } from "lucide";
import { flush, For, Show, snapshot } from "solid-js";

import { thumbUrl } from "../../../api/media";
import type { StoreCharacter } from "../../../api/types.gen";
import { ROLES } from "../../../app/openers/characters";
import { matches } from "../../../lib/lists/search";
import { Ring, Tick } from "../../../ui/bars/selection-bar";
import { Empty } from "../../../ui/marks/empty";
import { Icon } from "../../../ui/marks/icon";
import { PILL, SQUARE } from "../../../ui/media/tile-corners";
import { Menu } from "../../../ui/menus/menu";
import { byLabel } from "../../../ui/menus/menu-items";
import { SCROLLS } from "../../../ui/pickers/picker-columns";
import { joined, parted, picturesOf } from "../draft/character-prompt";
import { composer, draft, switchKind, updateDraft } from "../draft/draft";
import { stepped } from "../draft/prompt-steps";

/** The draft's list a character's pictures join: a video's reference pictures, never its frames. */
export const pictureField = () => (composer.kind === "video" ? "pictures" : "references");

/**
 * Puts a character in the draft or takes it out. Its pictures join even where the model takes none,
 * waiting unsent for one that does.
 */
export function pickCharacter(c: StoreCharacter, add: boolean) {
  const { prompt, characters } = draft(),
    field = pictureField();
  const next = (add ? joined : parted)({ prompt, characters, pictures: draft()[field] }, c);
  updateDraft({
    prompt: next.prompt,
    characters: next.characters,
    [field]: next.pictures,
    // Beside no prompt yet, the appearance is where what is typed starts.
    ...(add &&
      prompt.trim() &&
      next.prompt !== prompt && {
        history: stepped(
          snapshot(draft()),
          { step: "characters", detail: c.name },
          { prompt: next.prompt },
        ),
      }),
  });
}

/** Use in Composer: the character joins the image draft. */
export function composeWith(c: StoreCharacter) {
  switchKind("image");
  flush();
  pickCharacter(c, true);
}

/** The account's characters as tiles: a tap adds one, or takes it back once added. */
export function CharacterGrid(props: {
  characters: StoreCharacter[];
  q: string;
  picked: (c: StoreCharacter) => boolean;
  onPick: (c: StoreCharacter, add: boolean) => void;
  /** No more can be picked. */
  most?: boolean;
  /** Where each picture is chosen too: those in the slots, whether they take no more, and adding one or taking it back. */
  pictures?: { refs: number[]; full: boolean; onPick: (c: StoreCharacter, id: number) => void };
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
              disabled={props.most && !props.picked(c())}
              onClick={() => props.onPick(c(), !props.picked(c()))}
              class="grid size-full cursor-pointer place-items-center text-muted no-callout outline-none disabled:cursor-default disabled:opacity-40"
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
              <Tick hover square on={props.picked(c())} />
              <Show when={props.picked(c())}>
                <Ring />
              </Show>
            </button>
            <Show when={props.picked(c()) && props.pictures}>
              <Menu
                label={`${c().name} Pictures`}
                trigger={(t) => (
                  <button
                    {...t}
                    type="button"
                    aria-label={`More for ${c().name}`}
                    title={`More for ${c().name}`}
                    class="absolute top-0 right-0 z-1 grid cursor-pointer justify-items-end p-(--tile-inset) outline-none pointer-coarse:size-11 [&:focus-visible>span]:status-focused-field"
                  >
                    <span class={SQUARE}>
                      <Icon of={Ellipsis} />
                    </span>
                  </button>
                )}
                items={() =>
                  byLabel(
                    ROLES.flatMap(({ role, label }) => {
                      const id = c()[role];
                      if (!id) return [];
                      const checked = props.pictures!.refs.includes(id);
                      return {
                        label,
                        toggle: true,
                        checked,
                        disabled: props.pictures!.full && !checked,
                        onSelect: () => props.pictures!.onPick(c(), id),
                      };
                    }),
                  )
                }
              />
            </Show>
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
