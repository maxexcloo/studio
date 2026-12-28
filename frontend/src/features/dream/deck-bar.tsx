import { Check, Clapperboard, Flag, Maximize2, Pencil, RefreshCw, Undo2 } from "lucide";
import { createEffect, For, Show } from "solid-js";

import { SHORTCUTS } from "../../lib/shortcut-keys";
import { ActionBar, ActionButton, BarDivider, NamedAction } from "../../ui/action-bar";
import { ContextMenu } from "../../ui/context-menu";
import type { Fling } from "../../ui/deck-release";
import { DISLIKE, LIKE, Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { PREPARE_AFTER } from "../gallery/action-menus";
import type { DeckMenus } from "./menus";
import { REASONS, type Reason } from "./verdict";

const NAMED = [
  ["Animate", "animate", Clapperboard],
  ["Edit", "edit", Pencil],
  ["Recreate", "recreate", RefreshCw],
  ["Upscale", "upscale", Maximize2],
] as const;
/** The menus that hold suggestions, and what each asks for. */
const MODES = {
  animate: "motion",
  edit: "edit",
  recreate: "recreate",
  upscale: undefined,
} as const;

/**
 * A verdict's light, which a drag toward it shows on its button: in it, under the icon. Only its opacity changes, so lighting it repaints nothing.
 */
const Light = (props: { to: Fling; class: string }) => (
  <span
    data-fling={props.to}
    aria-hidden="true"
    class={[
      "pointer-events-none absolute rounded-(--field-radius) opacity-0 will-change-transform transition-opacity duration-(--duration-fast)",
      props.class,
    ]}
  />
);

/**
 * A deck's bar, one row at every width: the create menus named on desktop and quiet icons on
 * phones, as in the viewer, then past a separator Undo and the verdicts as unfilled ActionButtons
 * matching the viewer bar: Undo, Like (green once marked), Dislike and Accept or Review's Skip.
 * Undo also stays in the top toolbar so it remains reachable once the last card leaves. Holding or
 * right-clicking Dislike offers Dream's reasons. Each create trigger carries `data-menu`, so keys
 * can find it.
 */
export function DeckBar(props: {
  disabled: boolean;
  acceptDisabled?: boolean;
  liked: boolean;
  disliked?: boolean;
  canUndo?: boolean;
  onUndo?: () => void;
  dislike: (reason?: Reason) => void;
  like: () => void;
  accept: () => void;
  report: () => void;
  /** Gallery Review: Skip in place of Accept, and no reasons. */
  review?: boolean;
  /** Viewing the card's original: Like and Dislike toggle its own rating, and Dream reasons stay hidden. */
  original?: boolean;
  /** Whether the deck is currently visible; hidden decks do not speculatively prepare suggestions. */
  active?: boolean;
  mediaId?: number;
  menus?: DeckMenus;
}) {
  // The menus' suggestions are asked for once a result has shown for a moment.
  createEffect(
    () => (props.active !== false ? props.mediaId : undefined),
    (id) => {
      if (id === undefined) return;
      const t = setTimeout(() => props.menus?.prepare(), PREPARE_AFTER);
      return () => clearTimeout(t);
    },
  );
  return (
    // Phones spread one row across the width; the tools narrow first, the circles keep 44 px. With no
    // result to make from, the bar is only as wide as the verdicts.
    <div
      class={[
        "max-md:[&>*]:flex-nowrap max-md:[&>*>div]:flex max-md:[&>*>div]:min-w-0",
        { "max-md:w-full max-md:[&>*]:w-full": !!props.menus },
      ]}
    >
      <ActionBar page dock>
        <div class="flex min-w-0 items-center text-muted max-md:flex-1 max-md:justify-between max-md:[&_button]:size-auto! max-md:[&_button]:min-h-11 max-md:[&_button]:min-w-0! max-md:[&_button]:flex-1 max-md:[&>*]:flex max-md:[&>*]:flex-1">
          <Show when={props.menus}>
            {(m) => (
              <>
                <For each={NAMED}>
                  {([named, key, icon]) => {
                    // Animate continues a clip, so a clip's is Extend.
                    const label = () => (key === "animate" && m().video ? "Extend" : named);
                    // A menu's suggestions are asked for as it is about to open.
                    const want = () => {
                      const mode = MODES[key];
                      if (mode) m().want(mode);
                    };
                    return (
                      <Show when={m()[key]}>
                        {(items) => (
                          <span class="flex" onPointerOver={want} onFocusIn={want} onClick={want}>
                            <Menu
                              label={label()}
                              placement="top-start"
                              items={items()}
                              trigger={(p) => (
                                <NamedAction
                                  {...p}
                                  data-menu={key}
                                  label={label()}
                                  icon={<Icon of={icon} />}
                                  menu
                                />
                              )}
                            />
                          </span>
                        )}
                      </Show>
                    );
                  }}
                </For>
              </>
            )}
          </Show>
        </div>
        <Show when={props.menus}>
          <BarDivider />
        </Show>
        <div class={["flex shrink-0 items-center gap-0.5", { "ml-2 max-md:ml-1": !props.menus }]}>
          <Show when={props.onUndo}>
            <ActionButton
              label="Undo"
              keys={SHORTCUTS.Deck.undo.keys}
              disabled={!props.canUndo}
              onClick={() => props.onUndo?.()}
            >
              <Icon of={Undo2} />
            </ActionButton>
          </Show>
          <ActionButton
            label="Like"
            keys={SHORTCUTS.Deck.like.keys}
            disabled={props.disabled}
            on={props.liked}
            mark
            class="relative"
            onClick={props.like}
          >
            <Light to="down" class="inset-0 bg-star/25" />
            <Icon of={LIKE} class={["relative", { "pop fill-star text-star": props.liked }]} />
          </ActionButton>
          <ContextMenu
            items={() => [
              ...(props.review || props.original
                ? []
                : (Object.keys(REASONS) as Reason[]).map((r) => ({
                    label: REASONS[r],
                    onSelect: () => props.dislike(r),
                  }))),
              {
                label: "Report…",
                icon: <Icon of={Flag} />,
                divider: !props.review && !props.original,
                onSelect: props.report,
              },
            ]}
          >
            <ActionButton
              label="Dislike"
              keys={SHORTCUTS.Deck.dislike.keys}
              disabled={props.disabled}
              on={props.disliked}
              mark
              class="relative"
              onClick={() => props.dislike()}
            >
              <Light to="left" class="inset-0 bg-danger/25" />
              <Icon
                of={DISLIKE}
                class={["relative", { "pop fill-danger text-danger": props.disliked }]}
              />
            </ActionButton>
          </ContextMenu>
          <ActionButton
            label={props.review ? "Skip" : "Accept"}
            keys={props.review ? SHORTCUTS.Deck.skip.keys : SHORTCUTS.Deck.accept.keys}
            disabled={props.disabled || !!props.acceptDisabled}
            class="relative"
            onClick={props.accept}
          >
            <Light to="right" class="inset-0 bg-warning/25" />
            <Icon of={Check} class="relative" />
          </ActionButton>
        </div>
      </ActionBar>
    </div>
  );
}
