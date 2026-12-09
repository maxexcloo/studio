import { createEffect, createMemo, For } from "solid-js";

import { placeholder, thumbUrl, type Media } from "../../api/media";
import { persisted } from "../../lib/persisted";
import { useVersions } from "../../queries/media";
import { Segmented } from "../../ui/segmented";

type Source = "results" | "run" | "versions";
const [strip, saveStrip] = persisted("viewer-strip", { source: "results" as Source });

/**
 * The thumbnail strip centred on the current item, over the viewer's results, the item's run or
 * its versions (the choice is remembered). Thumbnails load lazily.
 */
export function Strip(props: { list: Media[]; item: Media; onPick: (m: Media) => void }) {
  let el!: HTMLDivElement;
  const versions = useVersions(() => props.item.id);
  const items = createMemo(() => {
    if (strip.source === "run")
      return props.item.setId
        ? props.list.filter((m) => m.setId === props.item.setId)
        : [props.item];
    if (strip.source === "versions")
      return versions.isSuccess ? (versions.data ?? [props.item]) : [props.item];
    return props.list;
  });
  createEffect(
    () => items().findIndex((m) => m.id === props.item.id),
    (i) => {
      (el.children[i] as HTMLElement | undefined)?.scrollIntoView({
        inline: "center",
        block: "nearest",
        behavior: "smooth",
      });
    },
  );
  return (
    <div class="pointer-events-auto flex w-full max-w-3xl flex-col items-center gap-2">
      <Segmented<Source>
        label="Strip"
        class="[&_.tabs__list]:bg-black/60 [&_.tabs__tab]:text-white"
        value={strip.source}
        onChange={(source) => saveStrip({ source })}
        options={[
          { value: "results", label: "Results" },
          { value: "run", label: "Run" },
          { value: "versions", label: "Versions" },
        ]}
      />
      <div
        ref={el}
        class="flex w-full gap-1 overflow-x-auto px-3 py-0.5 overscroll-x-contain [scrollbar-width:none]"
      >
        <For each={items()}>
          {(m) => (
            <button
              type="button"
              aria-label={m.title}
              aria-current={m.id === props.item.id ? "true" : undefined}
              onClick={() => props.onPick(m)}
              class={[
                "h-13 shrink-0 overflow-hidden rounded-sm bg-cover outline-none focus-visible:ring-2 focus-visible:ring-white",
                { "ring-2 ring-white": m.id === props.item.id },
              ]}
              style={{
                "aspect-ratio": `${Math.min(1.8, Math.max(0.55, m.width / m.height))}`,
                "background-image": `url(${placeholder(m)})`,
              }}
            >
              <img
                src={thumbUrl(m)}
                alt=""
                loading="lazy"
                decoding="async"
                class={["size-full object-cover", { "opacity-60": m.id !== props.item.id }]}
              />
            </button>
          )}
        </For>
      </div>
    </div>
  );
}
