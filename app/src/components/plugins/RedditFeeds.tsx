// Library › Reddit Feeds: each feed opens its editor, and New Feed starts one.
import { router } from "expo-router";

import { useFeeds } from "@/data/reddit";
import { FormView } from "@/ui/Form";

const open = (id: string) =>
  router.push({ params: { id, kind: "feeds" }, pathname: "/reddit/[kind]/[id]" });

export default function RedditFeeds() {
  const feeds = useFeeds();
  return (
    <FormView
      sections={[
        {
          fields: feeds.items.map((feed) => ({
            detail: feed.user
              ? `u/${feed.user}`
              : feed.subreddits?.length === 1
                ? `r/${feed.subreddits[0]}`
                : `${feed.subreddits?.length ?? 0} Subreddits`,
            id: feed.id,
            kind: "link" as const,
            label: feed.name,
            onPress: () => open(feed.id),
          })),
          footer: feeds.isError
            ? "Feeds could not load."
            : feeds.isSuccess && feeds.items.length === 0
              ? "A feed combines subreddits into one listing, or follows one user."
              : undefined,
          id: "feeds",
        },
        {
          fields: [
            {
              action: { icon: "add", key: "new", onPress: () => open("new"), title: "New Feed" },
              id: "new",
              kind: "button",
            },
          ],
          id: "new",
        },
      ]}
    />
  );
}
