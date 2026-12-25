import { Ellipsis } from "lucide";
import { For, Show } from "solid-js";

import { ActionButton, BarDivider } from "../../ui/action-bar";
import { DISLIKE, Icon, LIKE } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { BarAction } from "./bar-action";
import { dislikeRows, likeRows, moreRows, type Offer } from "./offer";

/** What a browsed item's bar holds after its first part: the listings it opens, then Like, Dislike and ⋯. */
export function OfferBar(props: {
  offer: Offer;
  /** Actions come before it, which a divider parts from it. */
  led: boolean;
  compact: boolean;
}) {
  return (
    <>
      <Show when={props.led}>
        <BarDivider />
      </Show>
      <Show when={props.offer.more?.length}>
        <For each={props.offer.more} keyed={(a) => a.label}>
          {(a) => <BarAction action={a()} compact={props.compact} />}
        </For>
        <BarDivider />
      </Show>
      <Menu
        label="Like"
        placement="top-end"
        items={() => likeRows(props.offer)}
        trigger={(p) => (
          <ActionButton {...p} label="Like" on={props.offer.saved} mark>
            <Show when={props.offer.saved} fallback={<Icon of={LIKE} />}>
              <Icon of={LIKE} class="pop fill-star text-star" />
            </Show>
          </ActionButton>
        )}
      />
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
      <Menu
        label="More"
        placement="top-end"
        items={() => moreRows(props.offer)}
        trigger={(p) => (
          <ActionButton {...p} label="More">
            <Icon of={Ellipsis} />
          </ActionButton>
        )}
      />
    </>
  );
}
