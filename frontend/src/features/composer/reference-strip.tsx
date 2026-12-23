import { Eye, Trash2, X } from "lucide";
import { createSignal, For, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import { reorder } from "../../lib/drag";
import { desktop } from "../../lib/viewport";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { composer, draft, updateDraft, type ReferenceField } from "./draft";
import { clipSlots, slots } from "./profile";
import { ReferencePreview } from "./reference-preview";
import { move, withoutAt } from "./reference-slots";
import { FIELDS } from "./references";
import { useCurrent } from "./submit";

const KIND = { image: "image", video: "video", audio: "audio" } as const;

/**
 * The draft's references the model takes, under the prompt, numbered within each kind; those past
 * its slots are flagged. A click previews one, paging through its kind, and its X removes
 * it; a tap offers View and Remove. Dragging one (held first, on a touch screen) reorders its kind.
 */
export function ReferenceStrip() {
  const { current } = useCurrent();
  const [preview, setPreview] = createSignal<{
    id: number;
    ids: number[];
    kind: "image" | "video" | "audio";
  }>();
  const caps = () => current()?.caps ?? { kind: composer.kind };
  const rolesOf = (f: ReferenceField) =>
    f === "references" ? slots(caps(), draft().videoMode) : clipSlots(caps(), draft().videoMode)[f];
  // Only the kinds the model takes; the rest stay in the draft, unused, for one that does.
  const groups = () =>
    (Object.keys(FIELDS) as ReferenceField[]).filter(
      (f) => rolesOf(f).length && draft()[f].some(Boolean),
    );
  // A deleted upload leaves every slot it filled.
  const forget = (id: number) => {
    for (const f of Object.keys(FIELDS) as ReferenceField[]) {
      let list = draft()[f];
      while (list.includes(id)) list = withoutAt(list, rolesOf(f), list.indexOf(id));
      if (list !== draft()[f]) updateDraft({ [f]: list });
    }
  };
  return (
    <Show when={groups().length}>
      <div
        role="group"
        aria-label="Chosen References"
        class="flex flex-wrap gap-x-4 gap-y-2 px-1 select-none"
      >
        <For each={groups()} keyed={(f) => f}>
          {(field) => {
            const refs = () => draft()[field()];
            const roles = () => rolesOf(field());
            const set = (list: number[]) => updateDraft({ [field()]: list });
            const entries = () => refs().flatMap((id, at) => (id ? [{ id, at }] : []));
            const kind = () => KIND[FIELDS[field()].want];
            const view = (id: number) =>
              setPreview({ id, ids: entries().map((e) => e.id), kind: kind() });
            const name = (at: number) =>
              `${roles()[at] ?? FIELDS[field()].label}${at < roles().length ? "" : " (Over the Limit)"}`;
            return (
              <ol data-reorder aria-label={FIELDS[field()].label} class="flex flex-wrap gap-1.5">
                <For each={entries()} keyed={(e) => e.id}>
                  {(e) => {
                    const over = () => e().at >= roles().length;
                    const remove = () => set(withoutAt(refs(), roles(), e().at));
                    const thumb = (p: object) => (
                      <button
                        {...p}
                        type="button"
                        aria-label={desktop() ? `View ${name(e().at)}` : `${name(e().at)} Actions`}
                        ref={(el) =>
                          reorder(el, {
                            at: () => e().at,
                            move: (from, to) => to < refs().length && set(move(refs(), from, to)),
                            hold: true,
                            follow: true,
                          })
                        }
                        onContextMenu={(ev) => !desktop() && ev.preventDefault()}
                        class={[
                          "relative block size-14 cursor-grab overflow-hidden rounded-tile bg-media no-callout outline-none after:pointer-events-none after:absolute after:inset-0 after:rounded-tile after:ring-inset focus-visible:ring-2 focus-visible:ring-focus",
                          over()
                            ? "after:ring-2 after:ring-danger"
                            : "after:ring-1 after:ring-on-media/10",
                        ]}
                      >
                        <img
                          src={thumbUrl({ id: e().id })}
                          alt=""
                          draggable="false"
                          class={["size-full object-cover", { "opacity-50": over() }]}
                        />
                        <span
                          class={[
                            "absolute bottom-1 left-1 grid size-5 place-items-center rounded-full text-xs tabular-nums",
                            over() ? "bg-danger text-danger-foreground" : "bg-scrim text-on-media",
                          ]}
                        >
                          {e().at + 1}
                        </span>
                      </button>
                    );
                    return (
                      <li
                        data-order={e().at}
                        class="group relative data-dragging:z-10 data-dragging:shadow-overlay"
                      >
                        <Show
                          when={desktop()}
                          fallback={
                            <Menu
                              label={name(e().at)}
                              placement="top-start"
                              trigger={thumb}
                              items={[
                                {
                                  label: "View",
                                  icon: <Icon of={Eye} />,
                                  onSelect: () => view(e().id),
                                },
                                {
                                  label: "Remove",
                                  icon: <Icon of={Trash2} />,
                                  danger: true,
                                  divider: true,
                                  onSelect: remove,
                                },
                              ]}
                            />
                          }
                        >
                          {thumb({ onClick: () => view(e().id) })}
                          <button
                            type="button"
                            aria-label={`Remove ${name(e().at)}`}
                            title={`Remove ${name(e().at)}`}
                            onClick={remove}
                            class="absolute top-0.5 right-0.5 grid size-6 place-items-center rounded-full bg-scrim text-on-media opacity-0 transition-opacity duration-(--duration-fast) group-focus-within:opacity-100 group-hover:opacity-100 focus-visible:opacity-100"
                          >
                            <Icon of={X} class="size-3.5" />
                          </button>
                        </Show>
                      </li>
                    );
                  }}
                </For>
              </ol>
            );
          }}
        </For>
      </div>
      <ReferencePreview
        id={preview()?.id ?? null}
        ids={preview()?.ids}
        kind={preview()?.kind ?? "image"}
        onClose={() => setPreview(undefined)}
        onDeleted={forget}
      />
    </Show>
  );
}
