import { ThumbsUp } from "lucide";
import { For, Show } from "solid-js";

import { compact } from "../../lib/format";
import { useCivitaiComments } from "../../queries/civitai";
import { Button } from "../../ui/button";
import { DetailSection } from "../../ui/detail-section";
import { Icon } from "../../ui/icon";
import { Markdown } from "../../ui/markdown";
import { Posted } from "../browse/posted";

/**
 * A model's, image's or video's comments on Civitai, read-only, as Reddit's are shown: under their
 * heading at the end of Details, newest thread first, a reply set in under what it answers, and
 * Show More for the next page. There is no section where there are none.
 */
export function Comments(props: { kind: "model" | "media"; id: number }) {
  // oxlint-disable-next-line solid/reactivity
  const comments = useCivitaiComments(props.kind, () => props.id);
  const items = () => comments.data?.pages.flatMap((page) => page.items ?? []) ?? [];
  return (
    <Show when={items().length}>
      <DetailSection title="Comments">
        <ul class="-ml-3">
          <For each={items()} keyed={false}>
            {(c) => (
              <li
                class="border-l-2 py-2 pl-3 text-sm"
                style={{
                  "margin-left": `${Math.min(c().depth, 5) * 0.75}rem`,
                  "border-color": c().depth ? "var(--separator)" : "transparent",
                }}
              >
                <p class="flex items-center gap-1.5 pb-1 text-xs text-muted tabular-nums">
                  <span class="truncate font-medium">{c().author}</span>
                  <span class="shrink-0">
                    {" · "}
                    <Posted created={c().created} />
                  </span>
                  <Show when={c().likes}>
                    <span class="flex shrink-0 items-center gap-0.5" title="Likes">
                      <Icon of={ThumbsUp} class="size-3.5" />
                      {compact(c().likes!)}
                    </span>
                  </Show>
                </p>
                <Markdown text={c().body} />
              </li>
            )}
          </For>
        </ul>
        <Show when={comments.hasNextPage}>
          <Button
            variant="secondary"
            size="sm"
            class="mt-2"
            disabled={comments.isFetchingNextPage}
            onClick={() => void comments.fetchNextPage()}
          >
            Show More
          </Button>
        </Show>
      </DetailSection>
    </Show>
  );
}
