import { Eye, Trash2, X } from "lucide";
import { createSignal, For, Show } from "solid-js";

import { thumbUrl } from "../../../api/media";
import { ReferencePreview } from "../../../app/pages/slots";
import { reorder } from "../../../lib/gestures/reorder";
import { touchOnly } from "../../../lib/screen/viewport";
import { Icon } from "../../../ui/marks/icon";
import { SQUARE } from "../../../ui/media/tile-corners";
import { Menu } from "../../../ui/menus/menu";
import { clipSlots, slots } from "../../models/profile";
import { useCurrent } from "../draft/current";
import { composer, draft, updateDraft, type ReferenceField } from "../draft/draft";
import { forgetReference, move, withoutAt } from "./reference-slots";
import { FIELDS } from "./references";

/**
 * The draft's references the model takes, under the prompt, numbered within each kind; those past
 * its slots are flagged, but for a character's, which wait unseen for a model that takes more. A click previews one, paging through its kind, and its X removes
 * it; a tap offers View and Remove. Dragging one (held first, on a touch screen) reorders its kind.
 */
export function ReferenceStrip() {
  const { current } = useCurrent();
  const [preview, setPreview] = createSignal<{
    id: number;
    ids: number[];
  }>();
  const caps = () => current()?.caps ?? { kind: composer.kind };
  const rolesOf = (f: ReferenceField) =>
    f === "references" ? slots(caps(), draft().videoMode) : clipSlots(caps(), draft().videoMode)[f];
  // Only the kinds the model takes; the rest stay in the draft, unused, for one that does.
  const groups = () =>
    (Object.keys(FIELDS) as ReferenceField[]).filter(
      (f) => rolesOf(f).length && draft()[f].some(Boolean),
    );
  const forget = (id: number) => forgetReference(id, rolesOf);
  return (
    <Show when={groups().length}>
      <div
        role="group"
        aria-label="Chosen References"
        class="flex animate-view-enter flex-wrap gap-x-4 gap-y-2 px-1 select-none"
      >
        <For each={groups()} keyed={(f) => f}>
          {(field) => {
            const refs = () => draft()[field()];
            const roles = () => rolesOf(field());
            const set = (list: number[]) => updateDraft({ [field()]: list });
            const waits = (id: number) => draft().characters.some((c) => c.pictures.includes(id));
            const entries = () =>
              refs().flatMap((id, at) =>
                id && (at < roles().length || !waits(id)) ? [{ id, at }] : [],
              );
            const view = (id: number) => setPreview({ id, ids: entries().map((e) => e.id) });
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
                        aria-label={
                          !touchOnly ? `Preview ${name(e().at)}` : `${name(e().at)} Actions`
                        }
                        ref={(el) =>
                          reorder(el, {
                            at: () => e().at,
                            move: (from, to) => to < refs().length && set(move(refs(), from, to)),
                            hold: true,
                            follow: true,
                          })
                        }
                        onContextMenu={(ev) => touchOnly && ev.preventDefault()}
                        class={[
                          "relative block size-14 cursor-grab overflow-hidden rounded-tile bg-media no-callout outline-none after:pointer-events-none after:absolute after:inset-0 after:rounded-tile after:ring-inset focus-visible:status-focused-field",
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
                            "absolute bottom-1 left-1 grid size-5 place-items-center rounded-sm text-xs tabular-nums",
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
                          when={!touchOnly}
                          fallback={
                            <Menu
                              label={name(e().at)}
                              placement="top-start"
                              trigger={thumb}
                              items={[
                                {
                                  label: "Preview",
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
                            class={`${SQUARE} absolute top-0.5 right-0.5 opacity-0 transition-opacity duration-(--duration-fast) group-focus-within:opacity-100 group-hover:opacity-100 focus-visible:opacity-100`}
                          >
                            <Icon of={X} />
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
        onClose={() => setPreview(undefined)}
        onDeleted={forget}
      />
    </Show>
  );
}
