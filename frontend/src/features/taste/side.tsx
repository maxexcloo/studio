import { Ban } from "lucide";
import { createSignal, For, Show, untrack } from "solid-js";

import type { TasteRef, TasteSide } from "../../api/types.gen";
import { Chip } from "../../ui/chips";
import { Group } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { TextArea } from "../../ui/text-field";
import { AddRefs } from "./add-refs";
import { KIND, sameRef, TRAITS, useRefName } from "./names";

/** One side's free text, saved as you type, and the LoRAs, models, shapes, resolutions and traits added to it. A tapped Dislike is marked Never. */
export function Side(props: {
  title: string;
  side: TasteSide;
  placeholder: string;
  onSave: (side: TasteSide) => void;
}) {
  const refName = useRefName();
  // The profile seeds the text; typing stays local so a save landing mid-word can't rewind it.
  const [text, setText] = createSignal(untrack(() => props.side.text));
  let timer = 0;
  const type = (v: string) => {
    setText(v);
    clearTimeout(timer);
    timer = window.setTimeout(
      () => props.onSave({ ...props.side, text: v }),
      500,
    );
  };
  const refs = () => props.side.refs ?? [];
  const save = (next: TasteRef[]) =>
    props.onSave({ ...props.side, text: text(), refs: next });
  return (
    <Group title={props.title}>
      <div class="space-y-3 py-3">
        <TextArea
          label={props.title}
          value={text()}
          onChange={type}
          placeholder={props.placeholder}
          rows={2}
        />
        <Show when={refs().length}>
          <div class="flex flex-wrap items-center gap-2">
            <For each={refs()}>
              {(r) => {
                const name = () => refName(r.kind, r.id);
                return (
                  <Chip
                    disabled={props.title !== "Dislikes"}
                    title={
                      props.title === "Dislikes"
                        ? r.never
                          ? "Never: Studio avoids it entirely"
                          : "Tap to mark Never"
                        : undefined
                    }
                    pressed={!!r.never}
                    onClick={() =>
                      save(
                        refs().map((x) =>
                          x === r ? { ...x, never: !x.never } : x,
                        ),
                      )
                    }
                    removeLabel={`Remove ${name()}`}
                    onRemove={() => save(refs().filter((x) => x !== r))}
                  >
                    <Show when={r.never}>
                      <Icon of={Ban} class="size-3.5 text-danger" />
                    </Show>
                    <span class="text-muted">{KIND[r.kind]}</span>
                    {name()}
                  </Chip>
                );
              }}
            </For>
          </div>
        </Show>
        <AddRefs
          title={props.title}
          refs={refs()}
          onToggle={(ref) => {
            // A trait takes the place of its opposite.
            const opposite =
              ref.kind === "traits"
                ? TRAITS.find((t) => t.id === ref.id)?.opposite
                : undefined;
            save(
              refs().some((r) => sameRef(r, ref))
                ? refs().filter((r) => !sameRef(r, ref))
                : [
                    ...refs().filter(
                      (r) =>
                        !sameRef(r, { kind: "traits", id: opposite ?? "" }),
                    ),
                    ref,
                  ],
            );
          }}
        />
      </div>
    </Group>
  );
}
