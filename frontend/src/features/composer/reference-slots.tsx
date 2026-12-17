import { Ellipsis, X } from "lucide";
import { createSignal, For, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import { fetchItem } from "../../queries/media";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { draft, droppedId, droppedReference, updateDraft, type ReferenceField } from "./draft";

/**
 * Moves a slot's item, into an empty slot too: a gap before it holds 0, as an End Frame with no
 * Start Frame does, and trailing gaps go.
 */
const move = (list: number[], from: number, to: number) => {
  const next = [...list];
  while (next.length <= to) next.push(0);
  next.splice(to, 0, ...next.splice(from, 1));
  while (next.at(-1) === 0) next.pop();
  return next;
};

/** The list without slot `i`'s item; a Start Frame before an End Frame leaves its slot empty (0). */
export const withoutAt = (list: number[], roles: string[], i: number) =>
  roles[i] === "Start Frame" && i < list.length - 1
    ? list.map((r, k) => (k === i ? 0 : r))
    : list.filter((_, k) => k !== i).filter((r, k, all) => r || all.slice(k).some(Boolean));

/** A dropped item as a clip or sound, only a video, or as a song, only audio. */
const droppedMedia = async (id: number, kind: string) =>
  (await fetchItem(id)).kind === kind ? id : 0;

/** The model's numbered slots by role, each with its picture's or video's actions. */
export function Slots(props: {
  field: ReferenceField;
  roles: string[];
  replacing: number | null;
  onReplace: (at: number) => void;
  onPreview: (id: number) => void;
}) {
  const refs = () => draft()[props.field];
  const set = (list: number[]) => updateDraft({ [props.field]: list });
  const [dragging, setDragging] = createSignal(-1);
  const drop = (to: number) => {
    const from = dragging();
    if (
      from < 0 ||
      from === to ||
      to >= (props.roles[to] === "End Frame" ? props.roles.length : refs().length)
    )
      return;
    set(move(refs(), from, to));
    setDragging(to);
  };
  const replacing = () => props.replacing;
  const remove = (i: number) => set(withoutAt(refs(), props.roles, i));
  return (
    // Many slots scroll sideways rather than shrink.
    <ol class="flex gap-2 overflow-x-auto">
      <For each={props.roles}>
        {(role, i) => (
          <li
            class="w-26 shrink-0 text-center"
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
              void (
                props.field === "references"
                  ? droppedReference(id)
                  : droppedMedia(id, props.field === "song" ? "audio" : "video")
              ).then(
                (ref) =>
                  ref &&
                  set(
                    refs().includes(ref)
                      ? refs()
                      : i() < refs().length
                        ? refs().map((r, k) => (k === i() ? ref : r))
                        : props.roles[i()] === "End Frame"
                          ? move([...refs(), ref], refs().length, i())
                          : [...refs(), ref],
                  ),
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
                  <button
                    type="button"
                    aria-label={`Preview ${role}`}
                    onClick={() => props.onPreview(id())}
                    class="size-full"
                  >
                    <img src={thumbUrl({ id: id() })} alt={role} class="size-full object-cover" />
                  </button>
                  <span class="absolute top-1 left-1 grid size-5 place-items-center rounded-full bg-scrim text-xs text-on-media tabular-nums">
                    {i() + 1}
                  </span>
                  <button
                    type="button"
                    aria-label={`Remove ${role}`}
                    onClick={() => remove(i())}
                    class="absolute top-0.5 right-0.5 grid size-7 place-items-center rounded-full bg-scrim text-on-media"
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
                        class="absolute right-0.5 bottom-0.5 grid size-7 place-items-center rounded-full bg-scrim text-on-media"
                      >
                        <Icon of={Ellipsis} />
                      </button>
                    )}
                    items={[
                      {
                        label: "Move Earlier",
                        disabled: i() === 0,
                        onSelect: () => set(move(refs(), i(), i() - 1)),
                      },
                      {
                        label: "Move Later",
                        disabled:
                          i() >= (role === "Start Frame" ? props.roles.length : refs().length) - 1,
                        onSelect: () => set(move(refs(), i(), i() + 1)),
                      },
                      { label: "Preview", onSelect: () => props.onPreview(id()) },
                      { label: "Replace", onSelect: () => props.onReplace(i()) },
                      {
                        label: "Remove",
                        danger: true,
                        divider: true,
                        onSelect: () => remove(i()),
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
