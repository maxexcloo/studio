import { For } from "solid-js";

import { thumbUrl } from "../../api/media";
import { follow } from "../../lib/link";
import { useOpenViewer } from "./link";

/** A row of small image thumbnails, each opening the viewer over the page and paging through the rest. */
export function ThumbStrip(props: { ids: number[]; size?: "sm" }) {
  const openViewer = useOpenViewer();
  return (
    <div class="flex gap-1">
      <For each={props.ids}>
        {(id) => (
          <a
            href={openViewer.href({ id, kind: "image" }, props.ids)}
            onClick={(e) => follow(e, () => openViewer({ id, kind: "image" }, props.ids))}
            draggable="false"
            aria-label="Open Result"
            class={[
              "overflow-hidden rounded-sm bg-default focus-visible:status-focused",
              props.size === "sm" ? "size-10" : "size-14",
            ]}
          >
            <img src={thumbUrl({ id })} alt="" loading="lazy" class="size-full object-cover" />
          </a>
        )}
      </For>
    </div>
  );
}
