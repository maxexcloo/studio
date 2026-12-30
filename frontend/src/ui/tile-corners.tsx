import type { JSX } from "@solidjs/web";
import { Ellipsis, type IconNode } from "lucide";
import { Show } from "solid-js";

import { Icon } from "./icon";
import { reveal, type Shown } from "./tile-view";

/**
 * A tile's corners, the same on every tile (DESIGN.md): badges top left and `⋯` top right, the
 * caption bottom left and its buttons bottom right, each on `--tile-inset`, every badge and button
 * one height, so the caption's last line and the buttons share a line.
 */

/** A badge over a tile's picture: a length, a time, a count. */
export const PILL =
  "flex h-6 items-center gap-1 rounded-full bg-scrim px-2 text-xs leading-4 font-medium whitespace-nowrap text-on-media tabular-nums [&_svg]:size-3.5 [&_svg]:shrink-0";
/** A badge of an icon alone, round. */
export const ICON_PILL = `${PILL} w-6 shrink-0 justify-center px-0`;

/** A round control over media, as a tile's buttons and a reference's Remove and More. */
export const ROUND =
  "grid size-6 shrink-0 place-items-center rounded-full bg-scrim text-on-media [&_svg]:size-3.5";
/** The same control with a square's corners, over a square picture. */
export const SQUARE =
  "grid size-6 shrink-0 place-items-center rounded-sm bg-scrim text-on-media [&_svg]:size-3.5";

/** A round button over a tile's picture; `on` colours a mark that is on (Like, a saved bookmark). */
export function TileButton(props: {
  label: string;
  icon: IconNode;
  on?: string;
  pressed?: boolean;
  /** Only a mark, which a tap passes through to the tile. */
  quiet?: boolean;
  onClick: (e: MouseEvent) => void;
}) {
  return (
    <button
      type="button"
      tabindex="-1"
      // A mark that is on takes its colour for a dark ground, as its scrim is in either scheme.
      data-theme={props.on ? "dark" : undefined}
      title={props.label}
      aria-label={props.label}
      aria-pressed={props.pressed === undefined ? undefined : props.pressed ? "true" : "false"}
      class={[
        ROUND,
        "cursor-pointer touch-target outline-none transition-colors duration-(--duration-fast) hover:bg-shade/75 focus-visible:status-focused-field",
        props.quiet ? "pointer-events-none" : "pointer-events-auto",
        props.on ? `${props.on} [&_svg]:fill-current` : "text-on-media",
      ]}
      onClick={(e) => {
        e.stopPropagation();
        props.onClick(e);
      }}
    >
      <Icon of={props.icon} />
    </button>
  );
}

/** `⋯`, which opens the tile's own context menu at the button. */
export const TileMore = () => (
  <TileButton
    label="More"
    icon={Ellipsis}
    onClick={(e) => {
      const button = e.currentTarget as HTMLElement;
      const r = button.getBoundingClientRect();
      button.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, clientX: r.left, clientY: r.bottom }),
      );
    }}
  />
);

/**
 * The top corners: badges from the left, cut short before `⋯` at the right, a badge that doesn't fit
 * wrapping out of sight whole. Badges go what it holds (a length, a count of pictures), when (a time,
 * an age), its figures, then marks (prompt, origin).
 */
export const TileHead = (props: {
  badges?: JSX.Element;
  shown: Shown;
  more?: JSX.Element;
  actions: Shown;
}) => (
  <div class="pointer-events-none absolute inset-x-(--tile-inset) top-(--tile-inset) flex items-start gap-1">
    <span
      class={[
        "flex h-6 min-w-0 flex-1 flex-wrap items-center gap-1 overflow-hidden",
        props.shown === "never" ? undefined : reveal(props.shown),
      ]}
    >
      <Show when={props.shown !== "never"}>{props.badges}</Show>
    </span>
    <Show when={props.more}>
      <span class={["ml-auto flex shrink-0 gap-1", reveal(props.actions)]}>{props.more}</span>
    </Show>
  </div>
);

/**
 * The bottom corners: the caption over the foot of the picture (its title, and a fainter line of
 * detail with a count or time at its end), a sound's Play before it, and the tile's buttons.
 */
export function TileFoot(props: {
  caption: Shown;
  title?: JSX.Element;
  /** What kind of thing it is, at the title's end. */
  side?: JSX.Element;
  detail?: JSX.Element;
  end?: JSX.Element;
  /** A sound's tile, without a picture: its caption reads on the tile's own fill. */
  plain?: boolean;
  /** Above the caption, whether or not that shows, such as a phone's badge. */
  lead?: JSX.Element;
  /** A button before the caption, centred on its lines, such as a sound's Play. */
  control?: JSX.Element;
  buttons?: JSX.Element;
}) {
  return (
    <div class="pointer-events-none absolute inset-x-0 bottom-0 flex items-end gap-2 p-(--tile-inset) pt-6 text-left text-xs leading-4">
      <span
        class={[
          "absolute inset-0 bg-linear-to-t to-transparent",
          props.plain ? "from-default via-default/90" : "from-shade/70",
          reveal(props.caption),
        ]}
      />
      <span class="relative flex min-w-0 flex-1 flex-col gap-1">
        {props.lead}
        {/* The caption's last line sits on the buttons' line, which a taller control never moves. */}
        <span class="flex min-w-0 items-center gap-2 pb-1 [&>button]:-my-1">
          {props.control}
          <span
            class={[
              "flex min-w-0 flex-1 flex-col",
              props.plain ? "text-foreground" : "text-on-media",
              reveal(props.caption),
            ]}
          >
            <Show when={props.title}>
              <CaptionLine class="font-medium" left={props.title} right={props.side} />
            </Show>
            <Show when={props.detail || props.end}>
              <CaptionLine
                class={props.plain ? "text-muted" : "opacity-80"}
                left={props.detail}
                right={props.end}
              />
            </Show>
          </span>
        </span>
      </span>
      <span class="relative ml-auto flex shrink-0 flex-col items-end gap-1">{props.buttons}</span>
    </div>
  );
}

/**
 * One line of a tile's caption in two parts: what it is at the left, and a time, length or count
 * at the right. Each cuts short on its own, the left one first, so the line never runs together.
 */
export const CaptionLine = (props: {
  left?: JSX.Element;
  right?: JSX.Element;
  class?: JSX.ClassValue;
}) => (
  <span class={["flex min-w-0 items-baseline gap-2", props.class]}>
    <span class="min-w-0 flex-1 truncate">{props.left}</span>
    <Show when={props.right}>
      <span class="flex max-w-3/5 shrink-0 items-center gap-2 truncate tabular-nums [&_svg]:size-3">
        {props.right}
      </span>
    </Show>
  </span>
);
