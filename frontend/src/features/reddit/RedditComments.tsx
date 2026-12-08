import { Alert } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { redditQueries } from "studio-web/reddit";

import { BrowserDocument, BrowserFrame } from "../../ui/BrowserFrame";
import { LoadFailed } from "../../ui/LoadFailed";
import { LoadingState } from "../../ui/LoadingState";
import { useRemembered } from "../auth/useRemembered";
import { useRedditPostBar } from "./RedditPostActions";
import { redlibDefaultViews, redlibViewed } from "./redlib";
import { type RedlibPost, useRedlibFrame } from "./useRedlibFrame";

/**
 * A post's page with its comments, and any other page Studio doesn't list natively, in the
 * owner's Redlib. A post shown keeps its action bar, read through the bridge. Back leaves through
 * the frame's own pages to the listing it came from.
 */
export function RedditComments({
  path,
  onBack,
  onClose,
}: {
  path: string;
  onBack: () => void;
  onClose: (depth: number) => void;
}) {
  const redlib = useQuery(redditQueries.redlib());
  if (redlib.data)
    return (
      <Comments path={path} origin={redlib.data.redlibEmbedUrl} onBack={onBack} onClose={onClose} />
    );
  return (
    <BrowserFrame title="Comments" onClose={() => onClose(0)}>
      {redlib.error ? (
        <LoadFailed error={redlib.error}>The comments couldn't be opened.</LoadFailed>
      ) : (
        <LoadingState fill label="Loading Comments" />
      )}
    </BrowserFrame>
  );
}

const noPost: RedlibPost = { id: "", title: "", author: "", subreddit: "", media: [] };

function Comments({
  path,
  origin,
  onBack,
  onClose,
}: {
  path: string;
  origin: string;
  onBack: () => void;
  onClose: (depth: number) => void;
}) {
  const [views] = useRemembered("redlibViews", redlibDefaultViews);
  // The frame's first page; later pages are its own navigations.
  const [src] = useState(() => new URL(redlibViewed(path, views), origin).href);
  const frame = useRedlibFrame(origin, views);
  const post = frame.page?.post;
  const bar = useRedditPostBar(post ?? noPost, 0);
  return (
    <BrowserFrame
      title="Comments"
      history
      onBack={frame.back ?? onBack}
      onForward={frame.forward}
      onClearanceChange={frame.setRoom}
      onRefresh={frame.refresh}
      refreshing={frame.loading}
      onClose={() => onClose(frame.depth)}
      actions={post?.media.length ? bar.actions : undefined}
      busy={bar.busy}
    >
      {bar.errors}
      {frame.silent && (
        <Alert color="red">
          Redlib didn't answer, so Studio can't import from this page. Refresh to try again.
        </Alert>
      )}
      <BrowserDocument
        ref={frame.frame}
        title="Redlib"
        label="Comments"
        pending={!frame.ready}
        src={src}
        sandbox="allow-forms allow-same-origin allow-scripts allow-popups allow-popups-to-escape-sandbox"
        referrerPolicy="no-referrer"
        onLoad={frame.onLoad}
      />
      {bar.dialogs}
    </BrowserFrame>
  );
}
