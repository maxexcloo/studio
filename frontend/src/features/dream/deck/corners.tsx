import { ChevronDown } from "lucide";
import { Show } from "solid-js";

import { FullScreen } from "../../../ui/deck/deck-card";
import { revealed } from "../../../ui/deck/deck-clip";
import { Icon } from "../../../ui/marks/icon";
import { MEDIA_CONTROL } from "../../../ui/media/video-controls";
import { Menu } from "../../../ui/menus/menu";

/** The media's bottom left corner, the same on every kind: above its bottom edge, clear of the home indicator in Full Screen. */
const corner = (alone: boolean) =>
  alone
    ? "absolute bottom-7 left-3 z-(--layer-raised) mb-(--safe-bottom)"
    : "absolute bottom-7 left-3 z-(--layer-raised)";

/** A comparison's sides or a card's takes: what it asks, what they vary, each by its label, and the one shown. */
export type Sides = {
  question?: string;
  axis: string;
  all: { label: string; detail?: string; judged: boolean }[];
  shown: number;
  pick: (side: number) => void;
};

/**
 * A card's corners, shown with the media's other controls: at the bottom left what is showing, when
 * there is a choice (a comparison's side, one of several clips, or Current and Original), and at the top right Full Screen,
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
            items={[
              ...s().all.map((side, i) => ({
                label: side.label,
                description: side.detail,
                section: i === 0 ? (s().question ?? s().axis) : undefined,
                checked: i === s().shown && !props.original?.on,
                disabled: side.judged,
                hint: side.judged ? "Judged" : undefined,
                onSelect: () => {
                  if (props.original?.on) props.original.toggle();
                  s().pick(i);
                },
              })),
              // What several clips were made from is a choice beside them.
              ...(props.original
                ? [
                    {
                      label: "Original",
                      divider: true,
                      checked: props.original.on,
                      onSelect: () => {
                        if (!props.original?.on) props.original?.toggle();
                      },
                    },
                  ]
                : []),
            ]}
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
                <span class="min-w-0 truncate">
                  {props.original?.on ? "Original" : s().all[s().shown]?.label}
                </span>
                <Show when={!props.original?.on}>
                  <span class="shrink-0 text-xs whitespace-nowrap opacity-70 tabular-nums">
                    {s().shown + 1} of {s().all.length}
                  </span>
                </Show>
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
      <FullScreen alone={props.alone} controls={props.controls} onToggle={props.toggleAlone} />
    </>
  );
}
