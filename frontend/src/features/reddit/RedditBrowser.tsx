import { ActionIcon, Button, Stack, Tooltip } from "@mantine/core";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { type RedditPost, redditQueries } from "studio-web/reddit";

import { iconSizes } from "../../theme";
import { BrowserFrame } from "../../ui/BrowserFrame";
import { BrowserViewMenu } from "../../ui/BrowserViewMenu";
import { EmptyState } from "../../ui/EmptyState";
import { icons } from "../../ui/icons";
import { useRemembered } from "../auth/useRemembered";
import { BrowserSelection, useBrowserSelection } from "../gallery/BrowserSelection";
import { useGalleryColumns } from "../gallery/useGalleryLayout";
import { ZoomSlider } from "../gallery/ZoomSlider";
import { RedditLinks } from "./RedditLinks";
import { useRedditLists } from "./RedditLists";
import { importPost } from "./RedditPostActions";
import { RedditPosts } from "./RedditPosts";
import { RedditThread } from "./RedditThread";
import {
  type RedlibPlace,
  feedPath,
  redlibDefaultViews,
  redlibPeriods,
  redlibPlace,
  redlibPost,
  redlibSorts,
  redlibTimed,
  redlibUser,
  redlibViewPath,
  redlibViewed,
} from "./redlib";
import { useRedditLink } from "./useRedditLink";

import classes from "../gallery/Browser.module.css";

const sortLabel = (sort: string) => sort[0]!.toUpperCase() + sort.slice(1);

/** What the page shown is, for the header. */
function placeName(place: RedlibPlace) {
  if (place.kind === "front") return "Front Page";
  if (place.kind === "search") return "Search";
  if (place.kind === "user") return `u/${redlibUser(place.base)}`;
  return place.base.slice(1);
}

/**
 * Browse Reddit natively from Studio's Redlib, over the page its `?reddit=` link names: a listing,
 * or one post with its comments.
 */
export function RedditBrowser() {
  const link = useRedditLink();
  const [views, setViews] = useRemembered("redlibViews", redlibDefaultViews);
  const [trail, setTrail] = useState<string[]>([]);
  const [ahead, setAhead] = useState<string[]>([]);
  // Each listing's scroll position, kept while a post's comments show.
  const positions = useRef(new Map<string, number>());
  if (!link.start) return null;
  const path = link.start;
  const open = (next: string) => {
    const viewed = redlibViewed(next, views);
    if (viewed === path) return;
    setTrail((pages) => [...pages, path]);
    setAhead([]);
    link.show(viewed);
  };
  const back = trail.length
    ? () => {
        link.show(trail.at(-1)!);
        setTrail((pages) => pages.slice(0, -1));
        setAhead((pages) => [path, ...pages]);
      }
    : undefined;
  const forward = ahead.length
    ? () => {
        link.show(ahead[0]!);
        setTrail((pages) => [...pages, path]);
        setAhead((pages) => pages.slice(1));
      }
    : undefined;
  const place = redlibPlace(path);
  if (!place) {
    const post = redlibPost(path);
    const leave = back ?? (() => link.close(0));
    return post ? (
      <RedditThread id={post.id} subreddit={post.subreddit} onOpen={open} onClose={leave} />
    ) : (
      <BrowserFrame title="Reddit" onClose={() => link.close(0)}>
        <EmptyState
          action={
            <Stack align="center" gap="xs">
              <Button onClick={() => open("/")}>Front Page</Button>
              <RedditLinks path={path} />
            </Stack>
          }
        >
          Studio can't show this Reddit page.
        </EmptyState>
      </BrowserFrame>
    );
  }
  return (
    <Listing
      path={path}
      place={place}
      views={views}
      onView={(view) => {
        setViews({ ...views, [place.kind]: view });
        open(redlibViewPath(place, view));
      }}
      onOpen={open}
      onBack={back}
      onForward={forward}
      onClose={() => link.close(0)}
      positions={positions.current}
    />
  );
}

function Listing({
  path,
  place,
  views,
  onView,
  onOpen,
  onBack,
  onForward,
  onClose,
  positions,
}: {
  path: string;
  place: RedlibPlace;
  views: typeof redlibDefaultViews;
  onView: (view: { sort: string; period: string }) => void;
  onOpen: (path: string) => void;
  onBack?: () => void;
  onForward?: () => void;
  onClose: () => void;
  positions: Map<string, number>;
}) {
  const listing = useInfiniteQuery(redditQueries.listing(path));
  const posts: RedditPost[] = listing.data?.pages.flatMap((page) => page.items ?? []) ?? [];
  const feeds = useQuery(redditQueries.feeds()).data?.items ?? [];
  const feed = feeds.find((each) => feedPath(each).toLowerCase() === place.base.toLowerCase());
  const [query, setQuery] = useState("");
  const zoom = useGalleryColumns("reddit");
  const selection = useBrowserSelection(path, posts, importPost);
  const lists = useRedditLists({ path, name: feed?.name ?? placeName(place), onOpen });
  return (
    <BrowserFrame
      title="Reddit"
      history
      onBack={onBack}
      onForward={onForward}
      onHome={place.kind === "front" ? undefined : () => onOpen("/")}
      where={lists.where}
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
            onOpen(redlibViewPath(search, views.search));
            setQuery("");
          },
        },
      }}
      headerActions={
        <>
          {lists.add}
          <BrowserViewMenu
            label="View"
            sorts={redlibSorts[place.kind].map((sort) => ({ value: sort, label: sortLabel(sort) }))}
            periods={redlibPeriods}
            timed={(sort) => redlibTimed(place.kind, sort)}
            value={
              redlibTimed(place.kind, place.view.sort)
                ? place.view
                : { ...place.view, period: views[place.kind].period }
            }
            onChange={onView}
          />
        </>
      }
      actions={
        selection.selected ? (
          <BrowserSelection label="Reddit Selection" selection={selection} items={posts} />
        ) : (
          <>
            <ZoomSlider {...zoom} className={classes.tileZoom} />
            <Tooltip label="Select Items">
              <ActionIcon
                aria-label="Select Items"
                variant="subtle"
                color="gray"
                onClick={selection.start}
              >
                <icons.select size={iconSizes.lg} />
              </ActionIcon>
            </Tooltip>
          </>
        )
      }
      busy={selection.importing}
      onRefresh={() => void listing.refetch()}
      refreshing={listing.isRefetching}
      onClose={onClose}
    >
      <RedditPosts
        listing={listing}
        posts={posts}
        results={path}
        columns={zoom.columns}
        positions={positions}
        selected={selection.selected}
        importing={selection.importing}
        onToggle={selection.toggle}
        onOpen={onOpen}
      />
      {lists.dialogs}
    </BrowserFrame>
  );
}
