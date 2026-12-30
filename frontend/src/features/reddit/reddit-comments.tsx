import { ArrowBigUp } from "lucide";
import { createSignal, For, Show } from "solid-js";

import { compact } from "../../lib/values/format";
import { Button } from "../../ui/buttons/button";
import { TextLink } from "../../ui/buttons/text-link";
import { Sheet } from "../../ui/layers/sheet";
import { Empty, LoadingState } from "../../ui/marks/empty";
import { Icon } from "../../ui/marks/icon";
import { More } from "../../ui/pages/load-more";
import { Posted } from "../browse/feed-actions";
import { useRedditUserComments } from "./queries";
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
      <Show
        when={!comments.isPending}
        fallback={<LoadingState compact class="flex-1" label="Loading Comments" />}
      >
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
                  <TextLink
                    class="block w-full font-medium wrap-break-word"
                    onClick={() => {
                      close();
                      props.onOpen({ id: c.post!.id, subreddit: c.post!.subreddit });
                    }}
                  >
                    {c.post?.title}
                  </TextLink>
                  <p class="flex items-center gap-1.5 pt-0.5 pb-1 text-xs text-muted tabular-nums">
                    <span class="truncate">r/{c.post?.subreddit}</span>
                    <span>·</span>
                    <Posted created={c.created} />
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
