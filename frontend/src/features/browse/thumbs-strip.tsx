import { Play } from "lucide";
import { createEffect, For, Show } from "solid-js";

import { reducedMotion } from "../../theme/motion";
import { Icon } from "../../ui/icon";
import type { ExternalItem } from "./external-viewer";

/** The pictures that belong together, such as a model's previews, as the main viewer's strip shows them. */
export function ThumbsStrip(props: {
  items: ExternalItem[];
  at: number;
  onPick: (index: number) => void;
}) {
  let el!: HTMLDivElement;
  createEffect(
    () => props.at,
    (at) =>
      el.children[at]?.scrollIntoView({
        inline: "center",
        block: "nearest",
        behavior: reducedMotion.matches ? "instant" : "smooth",
      }),
  );
  return (
    <div
      ref={el}
      data-strip
      class="pointer-events-auto flex max-w-3xl gap-1 no-scrollbar overflow-x-auto overscroll-x-contain px-1 py-0.5"
    >
      <For each={props.items} keyed={(m) => m.key}>
        {(m, i) => (
          <button
            type="button"
            aria-label={`Preview ${i() + 1}`}
            aria-current={i() === props.at ? "true" : undefined}
            onClick={() => props.onPick(i())}
            class={[
              "relative h-13 shrink-0 overflow-hidden rounded-sm bg-default outline-none focus-visible:ring-2 focus-visible:ring-on-media",
              i() === props.at &&
                "after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:ring-2 after:ring-focus after:ring-inset",
            ]}
            style={{
              "aspect-ratio": `${Math.min(1.8, Math.max(0.55, m().width && m().height ? m().width! / m().height! : 1))}`,
            }}
          >
            <img
              src={m().thumbnail}
              alt=""
              loading="lazy"
              decoding="async"
              class={["size-full object-cover", { "opacity-60": i() !== props.at }]}
            />
            <Show when={m().kind === "video"}>
              <span class="absolute bottom-0.5 left-0.5 rounded-xl bg-scrim px-1.5 py-0.5 text-on-media">
                <Icon of={Play} class="size-3 fill-current" />
              </span>
            </Show>
          </button>
        )}
      </For>
    </div>
  );
}
