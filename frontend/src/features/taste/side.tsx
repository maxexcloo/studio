import { Ban, Plus } from "lucide";
import { createSignal, For, Show, untrack } from "solid-js";

import type { TasteRef, TasteSide } from "../../api/types.gen";
import { useLibraryItems } from "../../queries/library";
import { useModels } from "../../queries/models";
import { Button } from "../../ui/button";
import { Chip } from "../../ui/chips";
import { Group } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { TextArea } from "../../ui/text-field";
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
        />
        <div class="flex flex-wrap items-center gap-2">
          <For each={refs()}>
            {(r) => {
              const name = () => refName(r.kind, r.id, models.data);
              return (
                <Chip
                  disabled={props.title !== "Dislikes"}
                  title={r.never ? "Never: Studio avoids it entirely" : "Tap to mark Never"}
                  pressed={!!r.never}
                  onClick={() => save(refs().map((x) => (x === r ? { ...x, never: !x.never } : x)))}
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
          <Menu
            label={`Add to ${props.title}`}
            placement="bottom-start"
            trigger={(p) => (
              <Button {...p} size="sm" variant="ghost">
                <Icon of={Plus} />
                Add
              </Button>
            )}
            items={[
              {
                label: "LoRA",
                disabled: !loras.data?.length,
                items: (loras.data ?? [])
                  .map((l) => ({
                    label: l.name,
                    onSelect: () => add({ kind: "loras", id: l.id }),
                  }))
                  .sort((a, b) => a.label.localeCompare(b.label)),
              },
              {
                label: "Model",
                disabled: !models.data?.length,
                items: (models.data ?? [])
                  .map((m) => ({
                    label: refName("models", m.id, models.data),
                    onSelect: () => add({ kind: "models", id: m.id }),
                  }))
                  .sort((a, b) => a.label.localeCompare(b.label)),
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
