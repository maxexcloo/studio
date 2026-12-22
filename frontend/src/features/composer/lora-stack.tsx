import { ExternalLink, GripVertical, X } from "lucide";
import { For, Show, untrack } from "solid-js";

import { reorder } from "../../lib/drag";
import { undoable } from "../../lib/undo";
import type { Lora as LibraryLora } from "../../queries/library";
import { Button } from "../../ui/button";
import { ToggleChip } from "../../ui/chips";
import { Empty } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Slider } from "../../ui/slider";
import { Switch } from "../../ui/switch";
import { draft, updateDraft, type Lora } from "./draft";
import { ChosenHeading, SCROLLS } from "./picker";

export const MAX = 8;

/**
 * The chosen LoRAs: enable, strength, trigger words, source and order, dragged by the grip. Ones the
 * model can't use stay in the draft, hidden and unsent, for a model that can.
 */
export function LoraStack(props: {
  all: LibraryLora[];
  usable: (name: string) => boolean;
  titleOf: (name: string) => string;
  warning?: string;
  /** The LoRA the next choice replaces, and arming or disarming that. */
  replace?: string;
  onReplace: (name: string) => void;
}) {
  const stack = () => draft().loras.filter((l) => props.usable(l.name));
  const enabled = () => stack().filter((l) => l.enabled).length;
  const shift = (from: number, to: number) => {
    if (to >= stack().length) return;
    const next = [...stack()];
    next.splice(to, 0, ...next.splice(from, 1));
    updateDraft({ loras: [...next, ...draft().loras.filter((l) => !props.usable(l.name))] });
  };
  return (
    <>
      <ChosenHeading
        title="Stack"
        count={enabled()}
        most={MAX}
        empty={!stack().length}
        onClear={() => {
          const loras = draft().loras;
          updateDraft({ loras: [] });
          undoable("LoRAs cleared", () => updateDraft({ loras }));
        }}
        action={
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              // All On turns on as many as a run takes, from the top.
              let on = enabled() ? MAX : 0;
              updateDraft({
                loras: draft().loras.map((l) =>
                  props.usable(l.name) ? { ...l, enabled: on++ < MAX } : l,
                ),
              });
            }}
          >
            {enabled() ? "All Off" : "All On"}
          </Button>
        }
      />
      <Show when={props.warning}>
        <p class="text-xs text-warning">{props.warning}</p>
      </Show>
      <Show when={enabled() >= MAX}>
        <p class="text-xs text-muted">At most {MAX} LoRAs can be on at once.</p>
      </Show>
      <Show when={stack().length} fallback={<Empty compact>Choose LoRAs to stack here.</Empty>}>
        <div class={SCROLLS}>
          <ul data-reorder aria-label="LoRA Stack" class="space-y-2">
            <For each={stack()} keyed={(l) => l.name}>
              {(l, i) => (
                <li
                  data-order={i()}
                  class={[
                    "rounded-md bg-default/60 px-3 pb-3",
                    { "ring-2 ring-foreground": props.replace === l().name },
                  ]}
                >
                  <Entry
                    lora={l()}
                    info={props.all.find((a) => a.name === l().name)}
                    title={props.titleOf(l().name)}
                    full={enabled() >= MAX}
                    replacing={props.replace === l().name}
                    onReplace={() => props.onReplace(l().name)}
                    grip={(el) => reorder(el, { at: i, move: shift })}
                  />
                </li>
              )}
            </For>
          </ul>
        </div>
      </Show>
    </>
  );
}

function Entry(props: {
  lora: Lora;
  info?: LibraryLora;
  title: string;
  /** As many are on as a run takes, so this one can't be turned on. */
  full: boolean;
  replacing: boolean;
  onReplace: () => void;
  grip: (el: HTMLElement) => void;
}) {
  const loras = () => draft().loras;
  const set = (patch: Partial<Lora>) =>
    updateDraft({
      loras: loras().map((l) => (l.name === props.lora.name ? { ...l, ...patch } : l)),
    });
  // The record's suggested strengths bound the slider, widened to one it already has, as a recreated item's may be.
  const was = untrack(() => props.lora.strength);
  const range = () => props.info?.range;
  // A slider offers only the word for the side its strength pulls to.
  const words = () => {
    const slider = props.info?.slider;
    if (!slider) return props.info?.triggers ?? [];
    return [props.lora.strength < 0 ? slider.negative : slider.positive].filter(Boolean);
  };
  const detail = () =>
    [
      range() && `Suggested ${range()![0]} to ${range()![1]}, default ${props.info!.strength}`,
      props.info?.description,
    ]
      .filter(Boolean)
      .join(" · ");
  return (
    <>
      <div class="flex items-center gap-1">
        <Button
          size="sm"
          variant="ghost"
          label={`Move ${props.title}`}
          ref={(el: HTMLElement) => props.grip(el)}
          class="-ml-2.5 cursor-grab touch-none text-muted"
        >
          <Icon of={GripVertical} />
        </Button>
        <Button
          size="sm"
          variant="ghost"
          aria-label={`Replace ${props.title}`}
          aria-pressed={props.replacing}
          title={`Replace ${props.title}`}
          onClick={() => props.onReplace()}
          class="min-w-0 flex-1 justify-start px-2"
        >
          <span class="truncate">{props.title}</span>
        </Button>
        <Show when={props.info?.source}>
          {(href) => (
            <Button
              as="a"
              href={href()}
              target="_blank"
              rel="noreferrer"
              size="sm"
              variant="ghost"
              label={`View Source for ${props.title}`}
              class="text-muted"
            >
              <Icon of={ExternalLink} />
            </Button>
          )}
        </Show>
        <Switch
          label={`Enable ${props.title}`}
          checked={props.lora.enabled}
          disabled={!props.lora.enabled && props.full}
          onChange={(enabled) => set({ enabled })}
        />
        <Button
          size="sm"
          variant="ghost"
          label={`Remove ${props.title}`}
          onClick={() => updateDraft({ loras: loras().filter((l) => l.name !== props.lora.name) })}
          class="-mr-2 text-muted"
        >
          <Icon of={X} />
        </Button>
      </div>
      <div class={["space-y-2", { "opacity-60": !props.lora.enabled }]}>
        <Slider
          label="Strength"
          value={props.lora.strength}
          onChange={(strength) => set({ strength })}
          min={Math.min(range()?.[0] ?? -1, was)}
          max={Math.max(range()?.[1] ?? 2, was)}
          step={0.05}
          typed={0.01}
          initial={props.info?.strength}
        />
        <Show
          when={
            !range() &&
            (props.lora.strength > 1.5 || (props.lora.strength < 0 && !props.info?.slider))
          }
        >
          <p class="text-xs text-warning">Strengths outside 0–1.5 often break the picture.</p>
        </Show>
        <Show when={words().length}>
          <div
            role="group"
            aria-label="Trigger Words"
            title="Added to the prompt when you generate"
            class="flex flex-wrap gap-1.5 pointer-coarse:gap-y-2"
          >
            <For each={words()}>
              {(t) => {
                // Unset, every word is added.
                const picked = () => props.lora.triggers?.includes(t) ?? true;
                return (
                  <ToggleChip
                    pressed={picked()}
                    onChange={(on) =>
                      set({
                        triggers: on
                          ? [...(props.lora.triggers ?? []), t]
                          : (props.lora.triggers ?? props.info!.triggers).filter((x) => x !== t),
                      })
                    }
                  >
                    {t}
                  </ToggleChip>
                );
              }}
            </For>
          </div>
        </Show>
        <Show when={detail()}>
          <p title={detail()} class="line-clamp-2 text-xs text-muted">
            {detail()}
          </p>
        </Show>
      </div>
    </>
  );
}
