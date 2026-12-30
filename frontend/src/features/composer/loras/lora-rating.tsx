import { Show } from "solid-js";

import { hasPlugin, useMe } from "../../../queries/account/settings";
import { useLoraRatings, useRateLora } from "../../../queries/plugins/taste";
import { Button } from "../../../ui/buttons/button";
import { DISLIKE, LIKE, Icon } from "../../../ui/marks/icon";
import type { MenuItem } from "../../../ui/menus/menu";

/** Like or dislike a LoRA in Taste, as buttons; tapping the same one again clears it. Hidden while Taste is off. */
export function LoraRating(props: { name: string }) {
  const items = useLoraRatingItems();
  const pick = (i: number) => items(props.name)[i]!;
  return (
    <Show when={items(props.name).length}>
      <div class="flex shrink-0">
        <Button
          variant="ghost"
          label="Like"
          aria-pressed={String(pick(0).checked)}
          data-mark
          onClick={pick(0).onSelect}
        >
          <Show when={pick(0).checked} fallback={<Icon of={LIKE} />}>
            <Icon of={LIKE} class="pop fill-star text-star" />
          </Show>
        </Button>
        <Button
          variant="ghost"
          label="Dislike"
          aria-pressed={String(pick(1).checked)}
          data-mark
          onClick={pick(1).onSelect}
        >
          <Show when={pick(1).checked} fallback={<Icon of={DISLIKE} />}>
            <Icon of={DISLIKE} class="pop fill-danger text-danger" />
          </Show>
        </Button>
      </div>
    </Show>
  );
}

/** Like and Dislike, a LoRA's rating in Taste, as its row menu's checked options; picking the checked one clears it. None while Taste is off. */
export function useLoraRatingItems() {
  const me = useMe();
  const ratings = useLoraRatings();
  const rate = useRateLora();
  return (name: string): MenuItem[] => {
    const r = ratings.data?.get(name) ?? null;
    const item = (label: string, v: "star" | "hide") => ({
      label,
      checked: r === v,
      onSelect: () => rate(name, r === v ? null : v),
    });
    return hasPlugin(me, "taste") ? [item("Like", "star"), item("Dislike", "hide")] : [];
  };
}
