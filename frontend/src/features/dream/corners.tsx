import { ChevronDown, Expand, Shrink } from "lucide";
import { Show } from "solid-js";

import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { MEDIA_CONTROL } from "../../ui/video-controls";
import { revealed } from "./clip";

/** The media's bottom corners, the same on every kind: above its bottom edge, clear of the home indicator in Full Screen. */
const corner = (alone: boolean) =>
  alone
    ? "absolute bottom-6 z-(--layer-raised) mb-(--safe-bottom)"
    : "absolute bottom-6 z-(--layer-raised)";

/** A comparison's sides: what it asks, the setting they vary, each side by its value, and the one shown. */
export type Sides = {
  question?: string;
  axis: string;
  all: { label: string; judged: boolean }[];
  shown: number;
  pick: (side: number) => void;
};

/**
 * A card's bottom corners, shown with the media's other controls: at the left what is showing, when
 * there is a choice (a comparison's side, or Current and Original), and at the right Full Screen,
 * which opens and leaves Media Alone.
 */
export function Corners(props: {
  sides?: Sides;
  original?: { on: boolean; toggle: () => void };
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
            items={s().all.map((side, i) => ({
              label: side.label,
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
                  "left-3 max-w-3/4 gap-1.5 px-4 text-sm",
                ]}
              >
                <span class="text-xs opacity-70">{s().axis}</span>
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
            class={[
              MEDIA_CONTROL,
              corner(props.alone),
              revealed(props.controls),
              "left-3 px-4 text-sm",
            ]}
          >
            {o().on ? "Original" : "Current"}
          </button>
        )}
      </Show>
      <button
        type="button"
        data-no-swipe
        aria-label={props.alone ? "Leave Full Screen" : "Full Screen"}
        onClick={() => props.toggleAlone()}
        class={[MEDIA_CONTROL, corner(props.alone), "right-3", revealed(props.controls)]}
      >
        <Icon of={props.alone ? Shrink : Expand} class="size-5" />
      </button>
    </>
  );
}
