import { Ellipsis, Eye, RefreshCw, Trash2, Volume2, VolumeX, X } from "lucide";
import { For, Show } from "solid-js";

import { thumbUrl } from "../../../api/media";
import { reorder } from "../../../lib/gestures/reorder";
import { fetchItem } from "../../../queries/media/media";
import { Icon } from "../../../ui/marks/icon";
import { SQUARE } from "../../../ui/media/tile-corners";
import { Menu } from "../../../ui/menus/menu";
import {
  composer,
  type Draft,
  draft,
  droppedId,
  droppedReference,
  referenceFailed,
  REFERENCE_FIELDS,
  saidBy,
  updateDraft,
  type ReferenceField,
} from "../draft/draft";

/**
 * Moves a slot's item, into an empty slot too: a gap before it holds 0, as an End Frame with no
 * Start Frame does, and trailing gaps go.
 */
export const move = (list: number[], from: number, to: number) => {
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

/** Takes a deleted upload out of every slot it filled, each kind's slots named by `rolesOf`. */
export const forgetReference = (id: number, rolesOf: (f: ReferenceField) => string[]) => {
  for (const f of REFERENCE_FIELDS) {
    let list = draft()[f];
    while (list.includes(id)) list = withoutAt(list, rolesOf(f), list.indexOf(id));
    if (list !== draft()[f]) updateDraft({ [f]: list });
  }
};

/**
 * The list with `ref` in slot `at`: in place of what fills it, as the End Frame with the slots
 * before it left empty, else in the next free slot.
 */
export const placed = (list: number[], roles: string[], at: number, ref: number) =>
  at < list.length
    ? list.map((r, k) => (k === at ? ref : r))
    : roles[at] === "End Frame"
      ? move([...list, ref], list.length, at)
      : [...list, ref];

/** A dropped item as a clip or sound, only a video, as a song, audio or a video for its sound, or as a voice, only audio. */
const droppedMedia = async (id: number, kinds: string[]) => {
  const m = await fetchItem(id);
  return kinds.includes(m.kind) ? m : undefined;
};
const DROPS: Partial<Record<ReferenceField, string[]>> = {
  song: ["audio", "video"],
  voices: ["audio"],
};

/** The model's numbered slots by role, each with its picture's or video's actions. */
export function Slots(props: {
  field: ReferenceField;
  roles: string[];
  replacing: number | null;
  /** Makes slot `at` the one the next pick or upload fills. */
  onReplace: (at: number) => void;
  onPreview: (id: number) => void;
  /** Uploads files dropped on slot `at` into it. */
  onFiles: (files: File[], at: number) => void;
}) {
  const refs = () => draft()[props.field];
  const set = (list: number[]) => updateDraft({ [props.field]: list });
  // An item moves into an empty slot only when that slot is the End Frame.
  const shift = (from: number, to: number) => {
    if (to < (props.roles[to] === "End Frame" ? props.roles.length : refs().length))
      set(move(refs(), from, to));
  };
  const replacing = () => props.replacing;
  const remove = (i: number) => set(withoutAt(refs(), props.roles, i));
  const muted = (id: number) => draft().muted.includes(id);
  const mute = (id: number) =>
    updateDraft({
      muted: muted(id) ? draft().muted.filter((m) => m !== id) : [...draft().muted, id],
    });
  return (
    <ol data-reorder class="grid grid-cols-4 gap-2 max-[359px]:grid-cols-3 md:grid-cols-3">
      <For each={props.roles}>
        {(role, i) => (
          <li
            data-order={i()}
            class="min-w-0 text-center"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              const dropped = [...e.dataTransfer!.files];
              const id = droppedId(e.dataTransfer!);
              if (!id && !dropped.length) return;
              e.preventDefault();
              e.stopPropagation();
              if (dropped.length) return props.onFiles(dropped, i());
              const { kind } = composer,
                { field, roles } = props,
                at = i();
              const drop = (ref: number, said?: Partial<Draft>) =>
                updateDraft(
                  { [field]: placed(composer[kind][field], roles, at, ref), ...said },
                  kind,
                );
              void (
                field === "references" || field === "pictures"
                  ? droppedReference(id).then((ref) => ref && drop(ref))
                  : droppedMedia(id, DROPS[field] ?? ["video"]).then(
                      (m) =>
                        m &&
                        drop(m.id, field === "voices" ? { transcripts: saidBy([m]) } : undefined),
                    )
              ).catch(referenceFailed);
            }}
          >
            <Show
              when={refs()[i()]}
              fallback={
                <button
                  type="button"
                  aria-label={`Add ${role}`}
                  // An empty slot fills in order, but for the End Frame, which stands alone.
                  onClick={() =>
                    props.onReplace(role === "End Frame" ? i() : Math.min(i(), refs().length))
                  }
                  class={[
                    "grid aspect-square w-full cursor-pointer place-items-center rounded-md border border-dashed border-border text-xs text-muted tabular-nums",
                    { "ring-2 ring-accent": replacing() === i() },
                  ]}
                >
                  {i() + 1}
                </button>
              }
            >
              {(id) => (
                <div
                  class={[
                    "relative aspect-square overflow-hidden rounded-md",
                    { "ring-2 ring-accent": replacing() === i() },
                  ]}
                >
                  <button
                    type="button"
                    aria-label={`Preview ${role}`}
                    onClick={() => props.onPreview(id())}
                    ref={(el) => reorder(el, { at: i, move: shift, hold: true })}
                    class="size-full cursor-grab select-none no-callout"
                  >
                    <img
                      src={thumbUrl({ id: id() })}
                      alt={role}
                      draggable="false"
                      class="size-full object-cover"
                    />
                  </button>
                  <span
                    class={`${SQUARE} absolute top-1 left-1 text-xs leading-4 font-medium tabular-nums`}
                  >
                    {i() + 1}
                  </span>
                  {/* A phone's slot has room for one control at touch size, whose menu also removes. */}
                  <button
                    type="button"
                    aria-label={`Remove ${role}`}
                    title={`Remove ${role}`}
                    onClick={() => remove(i())}
                    class={`${SQUARE} absolute top-1 right-1 pointer-coarse:hidden`}
                  >
                    <Icon of={X} />
                  </button>
                  {/* On touch it only marks a muted clip; the menu mutes. */}
                  <Show when={props.field === "clips"}>
                    <button
                      type="button"
                      aria-label={`${muted(id()) ? "Unmute" : "Mute"} ${role}`}
                      title={`${muted(id()) ? "Unmute" : "Mute"} ${role}`}
                      onClick={() => mute(id())}
                      class={[
                        SQUARE,
                        "absolute bottom-1 left-1 pointer-coarse:pointer-events-none",
                        { "pointer-coarse:hidden": !muted(id()) },
                      ]}
                    >
                      <Icon of={muted(id()) ? VolumeX : Volume2} />
                    </button>
                  </Show>
                  <Menu
                    label={`${role} Actions`}
                    placement="bottom-start"
                    trigger={(p) => (
                      <button
                        {...p}
                        type="button"
                        aria-label={`More for ${role}`}
                        title={`More for ${role}`}
                        class="absolute right-0 bottom-0 grid place-items-end p-1 pointer-coarse:size-11"
                      >
                        <span class={SQUARE}>
                          <Icon of={Ellipsis} />
                        </span>
                      </button>
                    )}
                    items={[
                      ...(props.field === "clips"
                        ? [
                            {
                              label: muted(id()) ? "Unmute" : "Mute",
                              icon: <Icon of={muted(id()) ? Volume2 : VolumeX} />,
                              onSelect: () => mute(id()),
                            },
                          ]
                        : []),
                      {
                        label: "Preview",
                        icon: <Icon of={Eye} />,
                        onSelect: () => props.onPreview(id()),
                      },
                      {
                        label: "Replace",
                        icon: <Icon of={RefreshCw} />,
                        onSelect: () => props.onReplace(i()),
                      },
                      {
                        label: "Remove",
                        icon: <Icon of={Trash2} />,
                        danger: true,
                        divider: true,
                        onSelect: () => remove(i()),
                      },
                    ]}
                  />
                </div>
              )}
            </Show>
            <p class="mt-1 line-clamp-2 text-xs text-muted">{role}</p>
          </li>
        )}
      </For>
    </ol>
  );
}
