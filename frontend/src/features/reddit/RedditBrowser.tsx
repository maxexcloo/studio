import { Text } from "@mantine/core";
import { useIsFetching, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { redditKeys, redditQueries, redditTimed } from "studio-web/reddit";

import { BrowserFrame } from "../../ui/BrowserFrame";
import { BrowserViewMenu } from "../../ui/BrowserViewMenu";
import { useGalleryColumns } from "../gallery/useGalleryLayout";
import { ZoomSlider } from "../gallery/ZoomSlider";
import {
  type RedditPage,
  placeName,
  redditListing,
  redditPath,
  redditPeriods,
  redditSorts,
  viewKind,
} from "./pages";
import { RedditBookmarkToggle, RedditLists } from "./RedditLists";
import { RedditPost, useRedditPostActions } from "./RedditPost";
import { RedditPosts } from "./RedditPosts";
import { useRedditLink, useRedditViews } from "./useRedditLink";

import classes from "../gallery/Browser.module.css";

const sortLabel = (sort: string) => sort[0]!.toUpperCase() + sort.slice(1);

/** Browse Reddit, over the page its `?reddit=` link opened it on. */
export function RedditBrowser() {
  const { page, show, close } = useRedditLink();
  if (!page) return null;
  return <Browser page={page} onPage={show} onClose={close} />;
}

function Browser({
  page,
  onPage,
  onClose,
}: {
  page: RedditPage;
  onPage: (page: RedditPage) => void;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const [views, setViews] = useRedditViews();
  const { place } = page;
  const kind = viewKind(place);
  const view = kind && { ...views[kind], ...page };
  const listing = view && redditListing(place, view);
  const feeds = useQuery(redditQueries.feeds()).data?.items ?? [];
  const feed = place.kind === "feed" ? feeds.find(({ id }) => id === place.id) : undefined;
  const [trail, setTrail] = useState<RedditPage[]>([]);
  const [ahead, setAhead] = useState<RedditPage[]>([]);
  const positions = useRef(new Map<string, number>());
  const zoom = useGalleryColumns("reddit");
  const follow = (next: RedditPage) => {
    if (redditPath(next) === redditPath(page)) return;
    setTrail((pages) => [...pages, page]);
    setAhead([]);
    onPage(next);
  };
  const back = () => {
    onPage(trail.at(-1)!);
    setTrail((pages) => pages.slice(0, -1));
    setAhead((pages) => [page, ...pages]);
  };
  const forward = () => {
    onPage(ahead[0]!);
    setTrail((pages) => [...pages, page]);
    setAhead((pages) => pages.slice(1));
  };
  const [query, setQuery] = useState("");
  const search = () => {
    const q = query.trim();
    if (!q) return;
    follow({
      place: { kind: "search", q, ...(place.kind === "subreddit" && { subreddit: place.name }) },
    });
    setQuery("");
  };
  const post = useQuery({
    ...redditQueries.post(place.kind === "post" ? place.id : ""),
    enabled: place.kind === "post",
  });
  const postActions = useRedditPostActions(post.data);
  const shown = listing
    ? redditKeys.posts(listing)
    : redditKeys.post(place.kind === "post" ? place.id : "");
  const refreshing = useIsFetching({ queryKey: shown }) > 0;
  return (
    <BrowserFrame
      title="Reddit"
      history
      onBack={trail.length ? back : undefined}
      onForward={ahead.length ? forward : undefined}
      onHome={place.kind === "front" ? undefined : () => follow({ place: { kind: "front" } })}
      where={
        <Text fw={500} truncate>
          {placeName(place, feed?.name)}
        </Text>
      }
      search={{
        label: "Search Reddit",
        value: query,
        onChange: setQuery,
        provider: { label: "Search Reddit", onSearch: search, submitOnEnter: true },
      }}
      headerActions={
        <>
          <RedditBookmarkToggle place={place} />
          <RedditLists place={place} onPage={follow} />
          {kind && view && (
            <BrowserViewMenu
              label="View"
              sorts={redditSorts[kind].map((sort) => ({ value: sort, label: sortLabel(sort) }))}
              periods={redditPeriods}
              timed={(sort) => redditTimed(sort, kind === "search")}
              value={view}
              onChange={(chosen) => {
                setViews({ ...views, [kind]: chosen });
                onPage({ place });
              }}
            />
          )}
        </>
      }
      actions={
        listing ? <ZoomSlider {...zoom} className={classes.tileZoom} /> : postActions.actions
      }
      busy={postActions.busy}
      onRefresh={() => void client.refetchQueries({ queryKey: shown })}
      refreshing={refreshing}
      onClose={onClose}
    >
      {listing ? (
        <RedditPosts
          listing={listing}
          columns={zoom.columns}
          positions={positions.current}
          onPage={follow}
        />
      ) : (
        <RedditPost post={post} errors={postActions.errors} onPage={follow} />
      )}
      {postActions.confirm}
    </BrowserFrame>
  );
}
