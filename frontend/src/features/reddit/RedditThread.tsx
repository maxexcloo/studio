import { useQuery } from "@tanstack/react-query";
import { redditQueries } from "studio-web/reddit";

import { BrowserFrame } from "../../ui/BrowserFrame";
import { EmptyState } from "../../ui/EmptyState";
import { LoadFailed } from "../../ui/LoadFailed";
import { LoadingState } from "../../ui/LoadingState";
import { RedditLinks } from "./RedditLinks";
import { PostViewer } from "./RedditPosts";

/** One post a link names, in the viewer on its own; Close leaves it. */
export function RedditThread({
  id,
  subreddit,
  onOpen,
  onClose,
}: {
  id: string;
  subreddit?: string;
  onOpen: (path: string) => void;
  onClose: () => void;
}) {
  const thread = useQuery(redditQueries.post(id, subreddit));
  const post = thread.data?.post;
  if (post?.media?.length) return <PostViewer post={post} onOpen={onOpen} onClose={onClose} />;
  return (
    <BrowserFrame title="Reddit" onClose={onClose}>
      {thread.error ? (
        <LoadFailed error={thread.error}>The post couldn't be loaded.</LoadFailed>
      ) : !thread.data ? (
        <LoadingState fill label="Loading Post" />
      ) : (
        <EmptyState
          action={<RedditLinks path={`/${subreddit ? `r/${subreddit}/` : ""}comments/${id}/`} />}
        >
          This post has no images or videos.
        </EmptyState>
      )}
    </BrowserFrame>
  );
}
