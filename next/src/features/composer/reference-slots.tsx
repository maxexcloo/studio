import { Ellipsis, X } from "lucide";
import { createSignal, For, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { draft, droppedId, droppedReference, updateDraft } from "./draft";

const move = (list: number[], from: number, to: number) => {
  const next = [...list];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
};

/** The model's numbered slots by role, each with its picture's actions. */
export function Slots(props: {
  roles: string[];
  replacing: number | null;
  onReplace: (at: number) => void;
  onPreview: (id: number) => void;
}) {
  const refs = () => draft().references;
  const [dragging, setDragging] = createSignal(-1);
  const drop = (to: number) => {
    const from = dragging();
    if (from < 0 || from === to || to >= refs().length) return;
    updateDraft({ references: move(refs(), from, to) });
    setDragging(to);
  };
  const replacing = () => props.replacing;
  return (
    <ol class="flex flex-wrap gap-2">
      <For each={props.roles}>
        {(role, i) => (
          <li
            class="w-20 text-center"
            draggable={refs()[i()] !== undefined ? "true" : "false"}
            onDragStart={(e) => {
              e.stopPropagation();
              setDragging(i());
            }}
            onDragOver={(e) => (e.preventDefault(), drop(i()))}
            onDrop={(e) => {
              const id = droppedId(e.dataTransfer!);
              if (!id) return;
              e.preventDefault();
              e.stopPropagation();
              void droppedReference(id).then((ref) =>
                updateDraft({
                  references: refs().includes(ref)
                    ? refs()
                    : i() < refs().length
                      ? refs().map((r, k) => (k === i() ? ref : r))
                      : [...refs(), ref],
                }),
              );
            }}
            onDragEnd={() => setDragging(-1)}
          >
            <Show
              when={refs()[i()]}
              fallback={
                <div
                  class={[
                    "grid aspect-square place-items-center rounded-md border border-dashed border-border text-xs text-muted",
                    { "border-foreground text-foreground": replacing() === i() },
                  ]}
                >
                  {i() + 1}
                </div>
              }
            >
              {(id) => (
                <div
                  class={[
                    "relative aspect-square overflow-hidden rounded-md",
                    { "ring-2 ring-foreground": replacing() === i() },
                  ]}
                >
                  <img src={thumbUrl({ id: id() })} alt={role} class="size-full object-cover" />
                  <span class="absolute top-1 left-1 grid size-5 place-items-center rounded-full bg-black/70 text-xs text-white tabular-nums">
                    {i() + 1}
                  </span>
                  <button
                    type="button"
                    aria-label={`Remove ${role}`}
                    onClick={() => updateDraft({ references: refs().filter((_, k) => k !== i()) })}
                    class="absolute top-0.5 right-0.5 grid size-7 place-items-center rounded-full bg-black/60 text-white"
                  >
                    <Icon of={X} />
                  </button>
                  <Menu
                    label={`${role} Actions`}
                    placement="bottom-start"
                    trigger={(p) => (
                      <button
                        {...p}
                        type="button"
                        aria-label={`${role} Actions`}
                        class="absolute right-0.5 bottom-0.5 grid size-7 place-items-center rounded-full bg-black/60 text-white"
                      >
                        <Icon of={Ellipsis} />
                      </button>
                    )}
                    items={[
                      {
                        label: "Move Earlier",
                        disabled: i() === 0,
                        onSelect: () => updateDraft({ references: move(refs(), i(), i() - 1) }),
                      },
                      {
                        label: "Move Later",
                        disabled: i() >= refs().length - 1,
                        onSelect: () => updateDraft({ references: move(refs(), i(), i() + 1) }),
                      },
                      { label: "Preview", onSelect: () => props.onPreview(id()) },
                      { label: "Replace", onSelect: () => props.onReplace(i()) },
                      {
                        label: "Remove",
                        danger: true,
                        divider: true,
                        onSelect: () =>
                          updateDraft({ references: refs().filter((_, k) => k !== i()) }),
                      },
                    ]}
                  />
                </div>
              )}
            </Show>
            <p class="mt-1 truncate text-xs text-muted">{role}</p>
          </li>
        )}
      </For>
    </ol>
  );
}
