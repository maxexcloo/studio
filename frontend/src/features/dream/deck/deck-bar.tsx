import { Clapperboard, Flag, Maximize2, Pencil, RefreshCw } from "lucide";
import { createEffect, For, Show } from "solid-js";

import { NamedAction } from "../../../ui/bars/action-bar";
import { DeckActions } from "../../../ui/deck/deck-actions";
import { Icon } from "../../../ui/marks/icon";
import { Menu } from "../../../ui/menus/menu";
import { PREPARE_AFTER } from "../../items/menus/action-menus";
import type { DeckMenus } from "./menus";
import { type Reason, REASONS } from "./verdict";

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
 * Dream's and gallery Review's bar (`ui/deck/deck-actions.tsx`): the create menus named on desktop and
 * quiet icons on phones, as in the viewer, then the verdicts. Holding or right-clicking Dislike
 * offers Dream's reasons. Each create trigger carries `data-menu`, so keys can find it.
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
    <DeckActions
      wide={!!props.menus}
      disabled={props.disabled}
      acceptDisabled={props.acceptDisabled}
      liked={props.liked}
      disliked={props.disliked}
      canUndo={props.canUndo}
      onUndo={props.onUndo}
      like={props.like}
      dislike={() => props.dislike()}
      accept={props.accept}
      review={props.review}
      dislikeItems={() => [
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
      tools={
        <Show when={props.menus}>
          {(m) => (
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
          )}
        </Show>
      }
    />
  );
}
