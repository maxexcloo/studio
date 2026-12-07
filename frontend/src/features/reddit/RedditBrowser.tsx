import { Alert, Text } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { redditQueries } from "studio-web/reddit";

import { BrowserDocument, BrowserFrame } from "../../ui/BrowserFrame";
import { BrowserViewMenu } from "../../ui/BrowserViewMenu";
import { LoadFailed } from "../../ui/LoadFailed";
import { LoadingState } from "../../ui/LoadingState";
import { useRemembered } from "../auth/useRemembered";
import { RedditBookmarkToggle, RedditLists } from "./RedditLists";
import { useRedditPostActions } from "./RedditPostActions";
import {
  type RedlibPlace,
  feedPath,
  redlibDefaultViews,
  redlibPeriods,
  redlibPlace,
  redlibSorts,
  redlibTimed,
  redlibUser,
  redlibViewPath,
  redlibViewed,
} from "./redlib";
import { useRedditLink } from "./useRedditLink";
import { useRedlibFrame } from "./useRedlibFrame";

const sortLabel = (sort: string) => sort[0]!.toUpperCase() + sort.slice(1);

/** Browse Reddit through the owner's Redlib, over the page its `?reddit=` link opened it on. */
export function RedditBrowser() {
  const link = useRedditLink();
  const redlib = useQuery(redditQueries.redlib());
  if (!link.start) return null;
  if (redlib.data)
    return <Browser start={link.start} origin={redlib.data.redlibEmbedUrl} close={link.close} />;
  return (
    <BrowserFrame title="Reddit" onClose={() => link.close(0)}>
      {redlib.error ? (
        <LoadFailed error={redlib.error}>Reddit couldn't be opened.</LoadFailed>
      ) : (
        <LoadingState fill label="Loading Reddit" />
      )}
    </BrowserFrame>
  );
}

/** What the page shown is, for the header. */
function placeName(place: RedlibPlace | undefined, post: boolean) {
  if (post) return "Post";
  if (!place) return "Page";
  if (place.kind === "front") return "Front Page";
  if (place.kind === "search") return "Search";
  if (place.kind === "user") return `u/${redlibUser(place.base)}`;
  return place.base.slice(1);
}

function Browser({
  start,
  origin,
  close,
}: {
  start: string;
  origin: string;
  close: (depth: number) => void;
}) {
  const [views, setViews] = useRemembered("redlibViews", redlibDefaultViews);
  // The frame's first page; later pages are its own navigations.
  const [src] = useState(() => new URL(redlibViewed(start, views), origin).href);
  const frame = useRedlibFrame(origin, views);
  const [query, setQuery] = useState("");
  const path = frame.page?.path ?? "";
  const post = frame.page?.post;
  const place = post || !frame.page ? undefined : redlibPlace(path);
  const feeds = useQuery(redditQueries.feeds()).data?.items ?? [];
  const feed =
    place && feeds.find((each) => feedPath(each).toLowerCase() === place.base.toLowerCase());
  const postActions = useRedditPostActions(post);
  const open = (next: string) => frame.open(redlibViewed(next, views));
  return (
    <BrowserFrame
      title="Reddit"
      history
      onBack={frame.back}
      onForward={frame.forward}
      onHome={place?.kind === "front" ? undefined : () => open("/")}
      onClearanceChange={frame.setRoom}
      where={
        <Text fw={500} truncate>
          {feed?.name ?? placeName(place, Boolean(post))}
        </Text>
      }
      search={{
        label: "Search Reddit",
        value: query,
        onChange: setQuery,
        provider: {
          label: "Search Reddit",
          submitOnEnter: true,
          onSearch: () => {
            const search = {
              kind: "search",
              base: `/search?${new URLSearchParams({ q: query.trim() })}`,
            } as const;
            frame.open(redlibViewPath(search, views.search));
            setQuery("");
          },
        },
      }}
      headerActions={
        <>
          {frame.page && <RedditBookmarkToggle path={path} author={post?.author} />}
          <RedditLists path={path} onOpen={open} />
          {place && (
            <BrowserViewMenu
              label="View"
              sorts={redlibSorts[place.kind].map((sort) => ({
                value: sort,
                label: sortLabel(sort),
              }))}
              periods={redlibPeriods}
              timed={(sort) => redlibTimed(place.kind, sort)}
              value={
                redlibTimed(place.kind, place.view.sort)
                  ? place.view
                  : { ...place.view, period: views[place.kind].period }
              }
              onChange={(view) => {
                setViews({ ...views, [place.kind]: view });
                frame.open(redlibViewPath(place, view));
              }}
            />
          )}
        </>
      }
      actions={postActions.actions}
      busy={postActions.busy}
      onRefresh={frame.refresh}
      refreshing={frame.loading}
      onClose={() => close(frame.depth)}
    >
      {postActions.errors}
      {frame.silent && (
        <Alert color="red">
          Redlib didn't answer, so Studio can't import from this page. Refresh to try again.
        </Alert>
      )}
      <BrowserDocument
        ref={frame.frame}
        title="Redlib"
        label="Reddit"
        pending={!frame.ready}
        src={src}
        sandbox="allow-forms allow-same-origin allow-scripts allow-popups allow-popups-to-escape-sandbox"
        referrerPolicy="no-referrer"
        onLoad={frame.onLoad}
      />
    </BrowserFrame>
  );
}
