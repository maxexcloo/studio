import { Ellipsis } from "lucide";
import { createMemo, For, Show } from "solid-js";

import { desktop } from "../../lib/screen/viewport";
import { ActionButton, BarDivider } from "../../ui/bars/action-bar";
import { DISLIKE, Icon, LIKE } from "../../ui/marks/icon";
import { ContextMenu } from "../../ui/menus/context-menu";
import { Menu, type MenuItem } from "../../ui/menus/menu";
import { BarAction } from "./bar-action";
import { disliked, dislikeRows, firstPart, hideItem, moreRows, type Offer } from "./offer";

/** Like, filled once liked; another press takes it back. */
export const LikeButton = (props: { on: boolean; onClick: () => void }) => (
  <ActionButton
    label={props.on ? "Undo Like" : "Like"}
    on={props.on}
    mark
    onClick={() => props.onClick()}
  >
    <Icon of={LIKE} class={props.on ? "pop fill-star text-star" : undefined} />
  </ActionButton>
);

/** Dislike, filled once hidden; another press shows it again. */
export const DislikeButton = (props: { on: boolean; onClick: () => void }) => (
  <ActionButton
    label={props.on ? "Undo Dislike" : "Dislike"}
    on={props.on}
    mark
    onClick={() => props.onClick()}
  >
    <Icon of={DISLIKE} class={props.on ? "pop fill-danger text-danger" : undefined} />
  </ActionButton>
);

/** ⋯, holding what the bar has no button for. */
export const MoreMenu = (props: { items: () => MenuItem[] }) => (
  <Menu
    label="More"
    placement="top-end"
    items={() => props.items()}
    trigger={(p) => (
      <ActionButton {...p} label="More">
        <Icon of={Ellipsis} />
      </ActionButton>
    )}
  />
);

/** What a browsed item's bar holds: its first part by name, the listings it opens (in ⋯ on a phone, whose row has no room), then Like, Dislike and ⋯. */
export function OfferBar(props: { offer: Offer; compact: boolean }) {
  const first = () => firstPart(props.offer);
  return (
    <>
      <For each={first()} keyed={(a) => a.label}>
        {(a) => <BarAction action={a()} compact={props.compact} />}
      </For>
      <Show when={first().length}>
        <BarDivider />
      </Show>
      <Show when={desktop() && props.offer.more?.length}>
        <For each={props.offer.more} keyed={(a) => a.label}>
          {(a) => <BarAction action={a()} compact={props.compact} />}
        </For>
        <BarDivider />
      </Show>
      <LikeButton on={props.offer.liked} onClick={() => props.offer.like()} />
      <ContextMenu class="contents" items={() => dislikeRows(props.offer)}>
        <DislikeButton on={disliked(props.offer)} onClick={() => hideItem(props.offer)} />
      </ContextMenu>
      <MoreMenu items={() => moreRows(props.offer, !desktop())} />
    </>
  );
}

/** The bar at the foot of a sheet, for what has no picture and so no viewer; icons alone, as a sheet has no room for names. */
export function SheetBar(props: { offer: Offer }) {
  const offer = createMemo(() => props.offer);
  return (
    <div
      role="toolbar"
      aria-label="Actions"
      class="flex w-full items-center justify-center gap-0.5"
    >
      <OfferBar offer={offer()} compact />
    </div>
  );
}
