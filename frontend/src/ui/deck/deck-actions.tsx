import type { JSX } from "@solidjs/web";
import { Check, RefreshCw, Undo2 } from "lucide";
import { Show } from "solid-js";

import { SHORTCUTS } from "../../lib/keys/shortcut-keys";
import { ActionBar, ActionButton, BarDivider } from "../bars/action-bar";
import { DISLIKE, Icon, LIKE } from "../marks/icon";
import { ContextMenu } from "../menus/context-menu";
import type { MenuItem } from "../menus/menu";
import { Light } from "./deck-stack";

/**
 * A deck's bar, one row at every width: what makes from the card, then past a separator Undo and the
 * verdicts as unfilled ActionButtons matching the viewer bar: Undo, Like (green once marked),
 * Dislike and Accept or Review's Skip, then ⋯ where the deck has one. Undo also stays in the top
 * toolbar so it remains reachable once the last card leaves.
 */
export function DeckActions(props: {
  /** There are `tools`, so the bar fills a phone's width and a separator follows them. */
  wide: boolean;
  tools: JSX.Element;
  disabled: boolean;
  acceptDisabled?: boolean;
  liked: boolean;
  disliked?: boolean;
  canUndo?: boolean;
  onUndo?: () => void;
  like: () => void;
  dislike: () => void;
  /** What holding or right-clicking Dislike offers. */
  dislikeItems?: () => MenuItem[];
  accept: () => void;
  /** Skip in place of Accept. */
  review?: boolean;
  /** A storyboard's stills: Approve in place of Accept, and Redo in place of Dislike. */
  approval?: boolean;
  more?: JSX.Element;
}) {
  const dislike = () => (
    <ActionButton
      label={props.approval ? "Redo" : "Dislike"}
      keys={SHORTCUTS.Deck.dislike.keys}
      disabled={props.disabled}
      on={props.approval ? undefined : props.disliked}
      mark={!props.approval}
      class="relative"
      onClick={() => props.dislike()}
    >
      <Light to="left" class="inset-0 bg-danger/25" />
      <Icon
        of={props.approval ? RefreshCw : DISLIKE}
        class={["relative", { "pop fill-danger text-danger": props.disliked }]}
      />
    </ActionButton>
  );
  return (
    // Phones spread one row across the width; the tools narrow first, the circles keep 44 px. With no
    // result to make from, the bar is only as wide as the verdicts.
    <div
      class={[
        "max-md:[&>*]:flex-nowrap max-md:[&>*>div]:flex max-md:[&>*>div]:min-w-0",
        { "max-md:w-full max-md:[&>*]:w-full": props.wide },
      ]}
    >
      <ActionBar page dock>
        <div class="flex min-w-0 items-center text-muted max-md:flex-1 max-md:justify-between max-md:[&_button]:size-auto! max-md:[&_button]:min-h-11 max-md:[&_button]:min-w-0! max-md:[&_button]:flex-1 max-md:[&>*]:flex max-md:[&>*]:flex-1">
          {props.tools}
        </div>
        <Show when={props.wide}>
          <BarDivider />
        </Show>
        <div class={["flex shrink-0 items-center gap-0.5", { "ml-2 max-md:ml-1": !props.wide }]}>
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
            onClick={() => props.like()}
          >
            <Light to="down" class="inset-0 bg-star/25" />
            <Icon of={LIKE} class={["relative", { "pop fill-star text-star": props.liked }]} />
          </ActionButton>
          <Show when={props.dislikeItems} fallback={dislike()}>
            {(items) => <ContextMenu items={() => items()()}>{dislike()}</ContextMenu>}
          </Show>
          <ActionButton
            label={props.review ? "Skip" : props.approval ? "Approve" : "Accept"}
            keys={props.review ? SHORTCUTS.Deck.skip.keys : SHORTCUTS.Deck.accept.keys}
            disabled={props.disabled || !!props.acceptDisabled}
            class="relative"
            onClick={() => props.accept()}
          >
            <Light to="right" class="inset-0 bg-warning/25" />
            <Icon of={Check} class="relative" />
          </ActionButton>
          {props.more}
        </div>
      </ActionBar>
    </div>
  );
}
