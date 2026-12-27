import { ChevronDown, Expand, Shrink } from "lucide";
import { Show } from "solid-js";

import { SHORTCUTS } from "../../lib/shortcut-keys";
import { withKeys } from "../../lib/shortcuts";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { MEDIA_CONTROL } from "../../ui/video-controls";
import { revealed } from "./clip";

/** The media's bottom left corner, the same on every kind: above its bottom edge, clear of the home indicator in Full Screen. */
const corner = (alone: boolean) =>
  alone
    ? "absolute bottom-7 left-3 z-(--layer-raised) mb-(--safe-bottom)"
    : "absolute bottom-7 left-3 z-(--layer-raised)";

/** A comparison's sides: what it asks, the setting they vary, each side by its value, and the one shown. */
export type Sides = {
  question?: string;
  axis: string;
  all: { label: string; detail?: string; judged: boolean }[];
  shown: number;
  pick: (side: number) => void;
};

/**
 * A card's corners, shown with the media's other controls: at the bottom left what is showing, when
 * there is a choice (a comparison's side, or Current and Original), and at the top right Full Screen,
 * which opens and leaves Full Screen.
 */
export function Corners(props: {
  sides?: Sides;
  original?: { on: boolean; toggle: () => void };
  video?: boolean;
  alone: boolean;
  controls: boolean;
  toggleAlone: () => void;
}) {
  return (
    <>
      <Show when={props.sides}>
        {(s) => (
          <Menu
            label={`${s().axis} Sides`}
            placement="top-start"
            wide
            items={s().all.map((side, i) => ({
              label: side.label,
              description: side.detail,
              section: i === 0 ? (s().question ?? s().axis) : undefined,
              checked: i === s().shown,
              disabled: side.judged,
              hint: side.judged ? "Judged" : undefined,
              onSelect: () => s().pick(i),
            }))}
            trigger={(p) => (
              <button
                {...p}
                type="button"
                data-no-swipe
                class={[
                  MEDIA_CONTROL,
                  corner(props.alone),
                  revealed(props.controls),
                  // Clips reserve room for video controls at the bottom right; images use the card's width.
                  props.video ? "max-w-[calc(100%-14.5rem)]" : "max-w-[calc(100%-1.5rem)]",
                  "gap-1.5 px-4 text-sm",
                ]}
              >
                <span class="shrink-0 text-xs whitespace-nowrap opacity-70">{s().axis}</span>
                <span class="min-w-0 truncate">{s().all[s().shown]?.label}</span>
                <span class="shrink-0 text-xs whitespace-nowrap opacity-70 tabular-nums">
                  {s().shown + 1} of {s().all.length}
                </span>
                <Icon of={ChevronDown} class="size-4 shrink-0 opacity-70" />
              </button>
            )}
          />
        )}
      </Show>
      <Show when={!props.sides && props.original}>
        {(o) => (
          <button
            type="button"
            data-no-swipe
            aria-pressed={o().on ? "true" : "false"}
            onClick={() => o().toggle()}
            class={[MEDIA_CONTROL, corner(props.alone), revealed(props.controls), "px-4 text-sm"]}
          >
            {o().on ? "Original" : "Current"}
          </button>
        )}
      </Show>
      <button
        type="button"
        data-no-swipe
        aria-label={props.alone ? "Leave Full Screen" : "Full Screen"}
        title={withKeys(
          props.alone ? "Leave Full Screen" : "Full Screen",
          SHORTCUTS.Deck.alone.keys,
        )}
        onClick={() => props.toggleAlone()}
        class={[
          MEDIA_CONTROL,
          "absolute top-3 right-3 z-(--layer-raised)",
          revealed(props.controls),
        ]}
      >
        <Icon of={props.alone ? Shrink : Expand} class="size-5" />
      </button>
    </>
  );
}
