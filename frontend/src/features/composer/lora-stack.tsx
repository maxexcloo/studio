import { Ellipsis, ExternalLink, GripVertical, X } from "lucide";
import { createSignal, For, Show } from "solid-js";

import type { Lora as LibraryLora } from "../../queries/library";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { Slider } from "../../ui/slider";
import { SwitchRow } from "../../ui/switch";
import { draft, updateDraft, type Lora } from "./draft";

export const MAX = 8;

/** The chosen LoRAs: enable, strength, trigger words, source and drag order. */
export function LoraStack(props: { all: LibraryLora[]; usable: (name: string) => boolean }) {
  const stack = () => draft().loras;
  const set = (name: string, patch: Partial<Lora>) =>
    updateDraft({ loras: stack().map((l) => (l.name === name ? { ...l, ...patch } : l)) });
  const enabled = () => stack().filter((l) => l.enabled).length;
  const info = (name: string) => props.all.find((l) => l.name === name);
  const [dragging, setDragging] = createSignal(-1);
  const shift = (from: number, to: number) => {
    const next = [...stack()];
    next.splice(to, 0, ...next.splice(from, 1));
    updateDraft({ loras: next });
  };
  const move = (to: number) => {
    const from = dragging();
    if (from < 0 || from === to) return;
    shift(from, to);
    setDragging(to);
  };

  return (
    <Show when={stack().length}>
      <ul class="space-y-2">
        <For each={stack()} keyed={(l) => l.name}>
          {(l, i) => (
            <li
              draggable={dragging() === i() ? "true" : "false"}
              onDragOver={(e) => (e.preventDefault(), move(i()))}
              onDragEnd={() => setDragging(-1)}
              class="rounded-md bg-default/60 px-3 pb-2"
            >
              <div class="flex items-center gap-1">
                <span
                  aria-hidden="true"
                  onPointerDown={() => setDragging(i())}
                  onPointerUp={() => setDragging(-1)}
                  class="-ml-2 grid size-6 shrink-0 cursor-grab place-items-center text-muted"
                >
                  <Icon of={GripVertical} class="size-4" />
                </span>
                <div class="min-w-0 flex-1">
                  <SwitchRow
                    label={l().name}
                    hint={props.usable(l().name) ? undefined : "Not for this model"}
                    checked={l().enabled}
                    disabled={!l().enabled && enabled() >= MAX}
                    onChange={(v) => set(l().name, { enabled: v })}
                  />
                </div>
                <Show when={info(l().name)?.source}>
                  {(href) => (
                    <Button
                      as="a"
                      href={href()}
                      target="_blank"
                      rel="noreferrer"
                      size="sm"
                      variant="ghost"
                      label={`View Source for ${l().name}`}
                    >
                      <Icon of={ExternalLink} />
                    </Button>
                  )}
                </Show>
                <Menu
                  label={`${l().name} Order`}
                  placement="bottom-end"
                  trigger={(p) => (
                    <Button {...p} size="sm" variant="ghost" label={`${l().name} Order`}>
                      <Icon of={Ellipsis} />
                    </Button>
                  )}
                  items={[
                    {
                      label: "Move Earlier",
                      disabled: i() === 0,
                      onSelect: () => shift(i(), i() - 1),
                    },
                    {
                      label: "Move Later",
                      disabled: i() >= stack().length - 1,
                      onSelect: () => shift(i(), i() + 1),
                    },
                  ]}
                />
                <Button
                  size="sm"
                  variant="ghost"
                  label={`Remove ${l().name}`}
                  onClick={() => updateDraft({ loras: stack().filter((s) => s.name !== l().name) })}
                >
                  <Icon of={X} />
                </Button>
              </div>
              <Slider
                label="Strength"
                value={l().strength}
                onChange={(strength) => set(l().name, { strength })}
                min={-1}
                max={2}
                step={0.05}
                format={(v) =>
                  `${v.toFixed(2)}${v === info(l().name)?.strength ? " · Default" : ""}`
                }
              />
              <Show when={l().strength > 1.5 || l().strength < 0}>
                <p class="text-xs text-warning">Strengths outside 0–1.5 often break the picture.</p>
              </Show>
              <Show when={info(l().name)?.triggers.length}>
                <div class="flex flex-wrap gap-1.5 pt-1">
                  <For each={info(l().name)!.triggers}>
                    {(t) => {
                      const picked = () => !!l().triggers?.includes(t);
                      return (
                        <button
                          type="button"
                          aria-pressed={picked() ? "true" : "false"}
                          title="Added to the prompt when you generate"
                          onClick={() =>
                            set(l().name, {
                              triggers: picked()
                                ? l().triggers!.filter((x) => x !== t)
                                : [...(l().triggers ?? []), t],
                            })
                          }
                          class="rounded-md border border-border px-2.5 py-1 text-xs text-muted aria-pressed:border-foreground aria-pressed:text-foreground"
                        >
                          {t}
                        </button>
                      );
                    }}
                  </For>
                </div>
              </Show>
            </li>
          )}
        </For>
      </ul>
      <Show when={enabled() >= MAX}>
        <p class="text-xs text-muted">At most {MAX} LoRAs can be on at once.</p>
      </Show>
    </Show>
  );
}
