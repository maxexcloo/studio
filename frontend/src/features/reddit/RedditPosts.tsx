import { useInfiniteQuery } from "@tanstack/react-query";
import {
  type RedditAsset,
  type RedditListing,
  type RedditPost,
  redditQueries,
} from "studio-web/reddit";

import { plural } from "../../../shared/plural";
import { type BrowserPicture, BrowserGrid } from "../gallery/BrowserGrid";
import type { RedditPage } from "./pages";

/** An asset as the browser grid shows it; a video's still is its post's first image, if any. */
export const assetPicture = (asset: RedditAsset, still?: RedditAsset): BrowserPicture => ({
  url: asset.url,
  thumbnailUrl: asset.kind === "video" ? (still?.url ?? "") : asset.url,
  type: asset.kind === "video" ? "video" : "image",
  width: asset.width ?? 0,
  height: asset.height ?? 0,
});

/** "3 Images · 1 Video", or what a post holds. */
export function mediaCount(post: RedditPost) {
  const media = post.media ?? [];
  const images = media.filter(({ kind }) => kind === "image").length;
  const videos = media.length - images;
  return [images && plural(images, "Image"), videos && plural(videos, "Video")]
    .filter(Boolean)
    .join(" · ");
}

/** A listing's posts with media, a tile each, loading more as its end nears. */
export function RedditPosts({
  listing,
  columns,
  positions,
  onPage,
}: {
  listing: RedditListing;
  columns: number;
  positions: Map<string, number>;
  onPage: (page: RedditPage) => void;
}) {
  const posts = useInfiniteQuery(redditQueries.posts(listing));
  const items = posts.data?.pages.flatMap((page) => page.items ?? []) ?? [];
  const results = JSON.stringify(listing);
  return (
    <BrowserGrid
      label="Posts"
      columns={columns}
      listing={posts}
      results={results}
      positions={positions}
      empty={listing.source.kind === "search" ? "No matching posts." : "No posts with media."}
      tiles={items.map((post) => {
        const media = post.media ?? [];
        const cover = media.find(({ kind }) => kind === "image") ?? media[0];
        return {
          key: post.id,
          label: post.title,
          picture:
            cover &&
            assetPicture(
              cover,
              media.find(({ kind }) => kind === "image"),
            ),
          title: post.title,
          detail: [`r/${post.subreddit}`, mediaCount(post)].join(" · "),
        };
      })}
      onOpen={(index) => onPage({ place: { kind: "post", id: items[index]!.id } })}
    />
  );
}
