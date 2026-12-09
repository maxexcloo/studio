import { Ban, Plus, X } from "lucide";
import { createSignal, For, Show, untrack } from "solid-js";
import type { TasteRef, TasteSide } from "studio-web/types";

import { useLibraryItems } from "../../queries/library";
import { useModels } from "../../queries/models";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { TextArea } from "../../ui/text-field";
import { Group } from "../settings/form";
import { KIND, refName, SHAPE_REFS } from "./names";

/** One side's free text, saved as you type, and the models, LoRAs and shapes added to it. A tapped Dislike is marked Never. */
export function Side(props: {
  title: string;
  side: TasteSide;
  placeholder: string;
  onSave: (side: TasteSide) => void;
}) {
  const models = useModels();
  const loras = useLibraryItems(() => "loras");
  // The profile seeds the text; typing stays local so a save landing mid-word can't rewind it.
  const [text, setText] = createSignal(untrack(() => props.side.text));
  let timer = 0;
  const type = (v: string) => {
    setText(v);
    clearTimeout(timer);
    timer = window.setTimeout(() => props.onSave({ ...props.side, text: v }), 500);
  };
  const refs = () => props.side.refs ?? [];
  const save = (next: TasteRef[]) => props.onSave({ ...props.side, text: text(), refs: next });
  const add = (ref: TasteRef) =>
    refs().some((r) => r.kind === ref.kind && r.id === ref.id) || save([...refs(), ref]);
  return (
    <Group title={props.title}>
      <div class="space-y-3 py-3">
        <TextArea
          label={props.title}
          value={text()}
          onChange={type}
          placeholder={props.placeholder}
          rows={2}
          class="text-base md:text-sm"
        />
        <div class="flex flex-wrap items-center gap-2">
          <For each={refs()}>
            {(r) => {
              const name = () => refName(r.kind, r.id, models.data);
              return (
                <span class="chip chip--md chip--default gap-1">
                  <Show when={r.never}>
                    <Icon of={Ban} class="size-3.5 text-danger" />
                  </Show>
                  <button
                    class="flex min-h-6 items-center gap-1"
                    disabled={props.title !== "Dislikes"}
                    title={r.never ? "Never: Studio avoids it entirely" : "Tap to mark Never"}
                    aria-pressed={r.never ? "true" : "false"}
                    onClick={() =>
                      save(refs().map((x) => (x === r ? { ...x, never: !x.never } : x)))
                    }
                  >
                    <span class="text-muted">{KIND[r.kind]}</span>
                    {name()}
                  </button>
                  <button
                    class="-mr-1 grid size-6 place-items-center rounded-full hover:bg-default"
                    aria-label={`Remove ${name()}`}
                    onClick={() => save(refs().filter((x) => x !== r))}
                  >
                    <Icon of={X} class="size-3" />
                  </button>
                </span>
              );
            }}
          </For>
          <Menu
            label={`Add to ${props.title}`}
            placement="bottom-start"
            trigger={(p) => (
              <Button {...p} size="sm" variant="ghost">
                <Icon of={Plus} class="size-4" />
                Add
              </Button>
            )}
            items={[
              {
                label: "Model",
                items: (models.data ?? []).map((m) => ({
                  label: refName("models", m.id, models.data),
                  onSelect: () => add({ kind: "models", id: m.id }),
                })),
              },
              {
                label: "LoRA",
                items: (loras.data ?? []).map((l) => ({
                  label: l.name,
                  onSelect: () => add({ kind: "loras", id: l.id }),
                })),
              },
              {
                label: "Shape",
                items: SHAPE_REFS.map((s) => ({
                  label: refName("shapes", s.ratio),
                  onSelect: () => add({ kind: "shapes", id: s.ratio }),
                })),
              },
            ]}
          />
        </div>
      </div>
    </Group>
  );
}
