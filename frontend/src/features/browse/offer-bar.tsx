import { Ellipsis } from "lucide";
import { createMemo, For, Show } from "solid-js";

import { ActionButton, BarDivider } from "../../ui/action-bar";
import { DISLIKE, Icon, LIKE } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { BarAction } from "./bar-action";
import { dislikeRows, firstPart, likeRows, moreRows, type Offer } from "./offer";

/** Like, filled once liked, opening what it can keep something in. */
export const LikeMenu = (props: { liked: boolean; items: () => MenuItem[] }) => (
  <Menu
    label="Like"
    placement="top-end"
    items={() => props.items()}
    trigger={(p) => (
      <ActionButton {...p} label="Like" on={props.liked} mark>
        <Show when={props.liked} fallback={<Icon of={LIKE} />}>
          <Icon of={LIKE} class="pop fill-star text-star" />
        </Show>
      </ActionButton>
    )}
  />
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

/** What a browsed item's bar holds: its first part by name, the listings it opens, then Like, Dislike and ⋯. */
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
      <Show when={props.offer.more?.length}>
        <For each={props.offer.more} keyed={(a) => a.label}>
          {(a) => <BarAction action={a()} compact={props.compact} />}
        </For>
        <BarDivider />
      </Show>
      <LikeMenu liked={props.offer.liked} items={() => likeRows(props.offer)} />
      <Menu
        label="Dislike"
        placement="top-end"
        items={() => dislikeRows(props.offer)}
        trigger={(p) => (
          <ActionButton {...p} label="Dislike">
            <Icon of={DISLIKE} />
          </ActionButton>
        )}
      />
      <BarDivider />
      <MoreMenu items={() => moreRows(props.offer)} />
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
