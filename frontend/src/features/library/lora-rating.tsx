import { Show } from "solid-js";

import { useLoraRatings, useRateLora } from "../../queries/library";
import { Button } from "../../ui/button";
import { DISLIKE, LIKE, Icon } from "../../ui/icon";

/** Like or dislike a LoRA; tapping the same one again clears it. */
export function LoraRating(props: { name: string }) {
  const ratings = useLoraRatings();
  const rate = useRateLora();
  const r = () => ratings.data?.get(props.name) ?? null;
  const set = (v: string) => rate.mutate({ name: props.name, rating: r() === v ? null : v });
  return (
    <div class="flex shrink-0">
      <Button
        variant="ghost"
        label="Like"
        aria-pressed={String(r() === "star")}
        onClick={() => set("star")}
      >
        <Show when={r() === "star"} fallback={<Icon of={LIKE} />}>
          <Icon of={LIKE} class="pop fill-star text-star" />
        </Show>
      </Button>
      <Button
        variant="ghost"
        label="Dislike"
        aria-pressed={String(r() === "hide")}
        onClick={() => set("hide")}
      >
        <Icon of={DISLIKE} class={r() === "hide" ? "text-foreground" : "text-muted"} />
      </Button>
    </div>
  );
}
