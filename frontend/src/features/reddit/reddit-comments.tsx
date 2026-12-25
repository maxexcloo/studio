import { ArrowBigUp } from "lucide";
import { createSignal, For, Show } from "solid-js";

import { compact } from "../../lib/format";
import { useRedditUserComments } from "../../queries/reddit";
import { Button } from "../../ui/button";
import { Empty, LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { More } from "../../ui/load-more";
import { Sheet } from "../../ui/sheet";
import { LinkIcon } from "../../ui/text-link";
import { Posted } from "../browse/posted";
import { follow, Rich } from "./reddit-post";

/** The user whose comments show in their sheet. */
const [commentsOf, setCommentsOf] = createSignal<string>();
export const showComments = (name: string) => setCommentsOf(name);

/**
 * A user's comments, newest first, in a sheet: each under the post it answers, which opens in
 * Browse as a pasted link to it would.
 */
export function UserComments(props: { onOpen: (post: { id: string; subreddit: string }) => void }) {
  // Kept while the sheet slides away.
  const [shown, setShown] = createSignal<string>();
  const comments = useRedditUserComments(() => commentsOf() ?? shown());
  const items = () => comments.data?.pages.flatMap((page) => page.items ?? []) ?? [];
  const close = () => {
    setShown(commentsOf());
    setCommentsOf(undefined);
  };
  return (
    <Sheet
      open={!!commentsOf()}
      tall
      placement="right"
      title={`u/${commentsOf() ?? shown() ?? ""} · Comments`}
      onOpenChange={(o) => !o && close()}
    >
      <Show when={!comments.isPending} fallback={<LoadingState compact label="Loading Comments" />}>
        <Show
          when={items().length}
          fallback={
            <Empty
              compact
              action={
                comments.isError && (
                  <Button variant="secondary" onClick={() => void comments.refetch()}>
                    Try Again
                  </Button>
                )
              }
            >
              {comments.isError ? "Couldn't load comments." : "No Comments"}
            </Empty>
          }
        >
          <ul class="flex flex-col divide-y divide-separator text-sm">
            <For each={items()}>
              {(c) => (
                <li class="py-3">
                  <button
                    type="button"
                    class="block w-full cursor-pointer text-left font-medium wrap-break-word hover:underline"
                    onClick={() => {
                      close();
                      props.onOpen({ id: c.post!.id, subreddit: c.post!.subreddit });
                    }}
                  >
                    {c.post?.title}
                    <LinkIcon />
                  </button>
                  <p class="flex items-center gap-1.5 pt-0.5 pb-1 text-xs text-muted tabular-nums">
                    <span class="truncate">r/{c.post?.subreddit}</span>
                    <span class="shrink-0">
                      {" · "}
                      <Posted created={c.created} />
                    </span>
                    <Show when={c.score !== undefined}>
                      <span class="flex shrink-0 items-center" title="Score">
                        <Icon of={ArrowBigUp} class="size-3.5" />
                        {compact(c.score!)}
                      </span>
                    </Show>
                  </p>
                  <Rich html={c.body} onOpen={follow(close)} />
                </li>
              )}
            </For>
          </ul>
          <More query={comments} root={() => null} />
        </Show>
      </Show>
    </Sheet>
  );
}
