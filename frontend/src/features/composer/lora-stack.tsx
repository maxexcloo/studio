import { ExternalLink, GripVertical, X } from "lucide";
import { For, Show } from "solid-js";

import { reorder } from "../../lib/drag";
import type { Lora as LibraryLora } from "../../queries/library";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Slider } from "../../ui/slider";
import { SwitchRow } from "../../ui/switch";
import { draft, updateDraft, type Lora } from "./draft";

export const MAX = 8;

/** The chosen LoRAs: enable, strength, trigger words, source and order, dragged by the grip. */
export function LoraStack(props: {
  all: LibraryLora[];
  usable: (name: string) => boolean;
  titleOf: (name: string) => string;
}) {
  const stack = () => draft().loras;
  const set = (name: string, patch: Partial<Lora>) =>
    updateDraft({ loras: stack().map((l) => (l.name === name ? { ...l, ...patch } : l)) });
  const enabled = () => stack().filter((l) => l.enabled).length;
  const info = (name: string) => props.all.find((l) => l.name === name);
  const shift = (from: number, to: number) => {
    if (to >= stack().length) return;
    const next = [...stack()];
    next.splice(to, 0, ...next.splice(from, 1));
    updateDraft({ loras: next });
  };

  return (
    <Show when={stack().length}>
      <ul data-reorder class="space-y-2">
        <For each={stack()} keyed={(l) => l.name}>
          {(l, i) => (
            <li data-order={i()} class="rounded-md bg-default/60 px-3 pb-2">
              <div class="flex items-center gap-1">
                <Button
                  size="sm"
                  variant="ghost"
                  label={`Move ${props.titleOf(l().name)}`}
                  ref={(el: HTMLElement) => reorder(el, { at: i, move: shift })}
                  class="-ml-2 cursor-grab touch-none text-muted"
                >
                  <Icon of={GripVertical} />
                </Button>
                <div class="min-w-0 flex-1">
                  <SwitchRow
                    label={props.titleOf(l().name)}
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
                      label={`View Source for ${props.titleOf(l().name)}`}
                    >
                      <Icon of={ExternalLink} />
                    </Button>
                  )}
                </Show>
                <Button
                  size="sm"
                  variant="ghost"
                  label={`Remove ${props.titleOf(l().name)}`}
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
