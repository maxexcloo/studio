import { ExternalLink, GripVertical, X } from "lucide";
import { For, Show, untrack } from "solid-js";

import { reorder } from "../../lib/drag";
import { undoable } from "../../lib/undo";
import type { Lora as LibraryLora } from "../../queries/library";
import { Button } from "../../ui/button";
import { Empty } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Slider } from "../../ui/slider";
import { Switch } from "../../ui/switch";
import { draft, updateDraft, type Lora } from "./draft";
import { ChosenHeading, SCROLLS } from "./picker";

export const MAX = 8;

/** The chosen LoRAs: enable, strength, trigger words, source and order, dragged by the grip. */
export function LoraStack(props: {
  all: LibraryLora[];
  usable: (name: string) => boolean;
  titleOf: (name: string) => string;
  warning?: string;
}) {
  const stack = () => draft().loras;
  const enabled = () => stack().filter((l) => l.enabled).length;
  const shift = (from: number, to: number) => {
    if (to >= stack().length) return;
    const next = [...stack()];
    next.splice(to, 0, ...next.splice(from, 1));
    updateDraft({ loras: next });
  };
  return (
    <>
      <ChosenHeading
        title="Stack"
        count={enabled()}
        most={MAX}
        empty={!stack().length}
        onClear={() => {
          const loras = stack();
          updateDraft({ loras: [] });
          undoable("LoRAs cleared", () => updateDraft({ loras }));
        }}
      />
      <Show when={props.warning}>
        <p class="text-xs text-warning">{props.warning}</p>
      </Show>
      <Show when={enabled() >= MAX}>
        <p class="text-xs text-muted">At most {MAX} LoRAs can be on at once.</p>
      </Show>
      <Show when={stack().length} fallback={<Empty>Choose LoRAs to stack here.</Empty>}>
        <div class={SCROLLS}>
          <ul data-reorder aria-label="LoRA Stack" class="space-y-2">
            <For each={stack()} keyed={(l) => l.name}>
              {(l, i) => (
                <li data-order={i()} class="rounded-md bg-default/60 px-3 pb-3">
                  <Entry
                    lora={l()}
                    info={props.all.find((a) => a.name === l().name)}
                    title={props.titleOf(l().name)}
                    usable={props.usable(l().name)}
                    full={enabled() >= MAX}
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
  usable: boolean;
  /** As many are on as a run takes, so this one can't be turned on. */
  full: boolean;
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
        <p title={props.title} class="min-w-0 flex-1 truncate text-sm font-medium">
          {props.title}
        </p>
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
        <Show when={!props.usable}>
          <p class="text-xs text-warning">Not for this model.</p>
        </Show>
        <Slider
          label="Strength"
          value={props.lora.strength}
          onChange={(strength) => set({ strength })}
          min={Math.min(range()?.[0] ?? -1, was)}
          max={Math.max(range()?.[1] ?? 2, was)}
          step={0.05}
          format={(v) => `${v.toFixed(2)}${v === props.info?.strength ? " · Default" : ""}`}
        />
        <Show when={!range() && (props.lora.strength > 1.5 || props.lora.strength < 0)}>
          <p class="text-xs text-warning">Strengths outside 0–1.5 often break the picture.</p>
        </Show>
        <Show when={props.info?.triggers.length}>
          <div role="group" aria-label="Trigger Words" class="flex flex-wrap gap-1.5">
            <For each={props.info!.triggers}>
              {(t) => {
                const picked = () => !!props.lora.triggers?.includes(t);
                return (
                  <button
                    type="button"
                    aria-pressed={picked() ? "true" : "false"}
                    title="Added to the prompt when you generate"
                    onClick={() =>
                      set({
                        triggers: picked()
                          ? props.lora.triggers!.filter((x) => x !== t)
                          : [...(props.lora.triggers ?? []), t],
                      })
                    }
                    class="max-w-full truncate rounded-md border border-border px-2 py-0.5 text-xs text-muted aria-pressed:border-transparent aria-pressed:bg-(--selected) aria-pressed:text-foreground pointer-coarse:min-h-11 pointer-coarse:px-3"
                  >
                    {t}
                  </button>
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
