import { createSignal, For, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import { useLoraTitle } from "../../queries/library";
import { Chip } from "../../ui/chips";
import { ShowMore } from "../../ui/group";
import type { CallInputs } from "./call";

const prompt = (p: string) => <p class="line-clamp-3 text-sm break-words text-muted">{p}</p>;

/** What a call makes with: its prompts (three, then Show More), LoRAs and the items it starts from. */
export function Inputs(props: { inputs: CallInputs }) {
  const [all, setAll] = createSignal(false);
  const titleOf = useLoraTitle();
  const more = () => props.inputs.prompts.length - 3;
  return (
    <div class="space-y-1.5">
      <For each={props.inputs.prompts.slice(0, 3)}>{prompt}</For>
      <Show when={all()}>
        <div class="expand space-y-1.5">
          <For each={props.inputs.prompts.slice(3)}>{prompt}</For>
        </div>
      </Show>
      <Show when={more() > 0}>
        <ShowMore expanded={all()} onToggle={() => setAll(!all())} count={more()} />
      </Show>
      <Show when={props.inputs.recipe || props.inputs.loras.length || props.inputs.items.length}>
        <div class="flex flex-wrap items-center gap-1.5">
          <For each={props.inputs.items}>
            {(id) => (
              <img
                src={thumbUrl({ id })}
                alt=""
                loading="lazy"
                decoding="async"
                draggable="false"
                class="size-8 rounded-tile object-cover"
              />
            )}
          </For>
          <Show when={props.inputs.recipe}>{(recipe) => <Chip size="sm">{recipe()}</Chip>}</Show>
          <For each={props.inputs.loras}>
            {(l) => (
              <Chip size="sm">
                {l.strength === undefined ? titleOf(l.name) : `${titleOf(l.name)} ${l.strength}`}
              </Chip>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}
