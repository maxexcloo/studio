import { createSignal, For, Show } from "solid-js";

import type { StoreJob, StoreMedia } from "../../../api/types.gen";
import type { ToolInfo } from "../../../app/tools/words";
import { useMediaList } from "../../../queries/media/media";
import { Chip } from "../../../ui/buttons/chips";
import { ShowMore } from "../../../ui/rows/group";
import type { useItemActions } from "../../items/menus/actions";
import { Results } from "../results/results";
import { Lines } from "./links";
import { Unfolded } from "./unfolded";

type SharedActions = ReturnType<typeof useItemActions>;

const VISIBLE_ROWS = 8;

/** Structured details for a non-generation tool call: scannable rows and named lines with Copy. */
export function ToolDetails(props: { info: ToolInfo; onClose: () => void }) {
  const [all, setAll] = createSignal(false);
  const rows = () => props.info.rows ?? [];
  const shown = () => (all() ? rows() : rows().slice(0, VISIBLE_ROWS));
  const more = () => Math.max(0, rows().length - VISIBLE_ROWS);
  return (
    <Show when={rows().length || props.info.lines?.length}>
      <Unfolded text={props.info.copyText ?? ""} onClose={props.onClose}>
        <div class="space-y-2">
          <Show when={props.info.lines?.length}>
            <Lines lines={props.info.lines!} />
          </Show>
          <Show when={rows().length}>
            <ul class="divide-y divide-separator/60 text-xs">
              <For each={shown()} keyed={false}>
                {(row) => (
                  <li class="space-y-1 py-1.5 first:pt-0 last:pb-0">
                    <div class="flex flex-wrap items-center gap-1.5">
                      <span class="font-medium text-foreground">{row().title}</span>
                      <For each={row().badges ?? []} keyed={false}>
                        {(badge) => <Chip size="sm">{badge()}</Chip>}
                      </For>
                    </div>
                    <Show when={row().detail}>
                      {(detail) => <p class="line-clamp-2 text-muted">{detail()}</p>}
                    </Show>
                  </li>
                )}
              </For>
            </ul>
            <Show when={more() > 0}>
              <ShowMore expanded={all()} onToggle={() => setAll(!all())} count={more()} />
            </Show>
          </Show>
        </div>
      </Unfolded>
    </Show>
  );
}

/** What a chat made, oldest first, for a call whose own result an earlier Studio didn't keep. */
export function ChatMedia(props: {
  chat: string;
  itemActions?: SharedActions;
  followUps?: () => StoreJob[];
}) {
  const list = useMediaList(() => ({
    "origin-ref": props.chat,
    verdict: "any",
    review: "any",
    sort: "oldest",
  }));
  const media = () =>
    list.data?.pages.flatMap((p) => p.items).filter((m): m is StoreMedia => !!m) ?? [];
  return (
    <Show when={media().length}>
      <Results
        media={media()}
        jobs={[]}
        itemActions={props.itemActions}
        followUps={props.followUps}
      />
    </Show>
  );
}
