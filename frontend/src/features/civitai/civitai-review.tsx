import { createEffect, createMemo, createSignal } from "solid-js";

import type { CivitaiItem } from "../../api/types.gen";
import { ago, duration } from "../../lib/format";
import { useCivitaiMetadata, useCivitaiPost } from "../../queries/civitai";
import { ready } from "../../queries/client";
import { Empty, LoadingState } from "../../ui/empty";
import { hideQuiet, unhide, type Hides } from "../browse/hides";
import { BrowseReview, type BrowseCard } from "../browse/review";
import type { Handoff } from "./civitai-actions";
import type { Saved } from "./civitai-lists";
import { civitaiPromptOf, mediaOffer } from "./civitai-menu";
import type { Mine } from "./civitai-mine";
import { shownUrl } from "./civitai-options";
import { Recipe, silent, withFile } from "./civitai-recipe";
import { mediaName } from "./civitai-tiles";

type CivitaiCard = BrowseCard & { item: CivitaiItem };

/** Swipe-deck Review for Civitai's Images and Videos listings, feeding likes and hides into Taste. */
export function CivitaiReview(props: {
  items: CivitaiItem[];
  scope: string;
  active: boolean;
  hasMore: boolean;
  mine: Mine;
  handoff: Handoff;
  saved: Saved;
  hides: Hides;
  onLow: () => void;
  onUndoReady: (run?: () => void) => void;
  onZoom: (item: CivitaiItem) => void;
  onModel: (id: number, version: number, name: string) => void;
  onLeave: () => void;
}) {
  const [top, setTop] = createSignal<CivitaiItem | undefined>(undefined, { ownedWrite: true });
  const quiet = () => (top() && silent(top()!) ? top() : undefined);
  const file = useCivitaiMetadata(
    () => quiet()?.id ?? 0,
    () => !!quiet(),
  );
  const post = useCivitaiPost(() => top()?.postId);
  const enrich = (item: CivitaiItem) =>
    item.id === top()?.id && quiet() ? withFile(item, ready(file)?.metadata) : item;
  createEffect(
    () => top() && enrich(top()!),
    (item) => props.handoff.readAhead(item),
  );

  const cards = createMemo((): CivitaiCard[] =>
    props.items.map((item) => ({
      id: String(item.id),
      kind: item.kind === "video" ? "video" : "image",
      title: mediaName(item),
      subtitle: [
        item.baseModel,
        item.duration ? duration(item.duration) : "",
        item.createdAt && ago(Date.parse(item.createdAt)),
      ]
        .filter(Boolean)
        .join(" · "),
      url: shownUrl(item, item.kind === "video"),
      thumbnail: item.thumbnail,
      width: item.width,
      height: item.height,
      liked: !!props.saved.of({ kind: "media", id: item.id }),
      hidden: props.hides.hides(
        { kind: "media", key: String(item.id) },
        { kind: "creator", key: item.username },
      ),
      item,
    })),
  );

  return (
    <BrowseReview
      items={cards()}
      scope={props.scope}
      active={props.active}
      empty={props.hasMore ? <LoadingState label="Loading Review" /> : <Empty>All Caught Up</Empty>}
      onLow={props.onLow}
      onTop={(c) => setTop(c?.item)}
      onUndoReady={props.onUndoReady}
      onZoom={(c) => props.onZoom(c.item)}
      onLike={(c) => {
        const item = enrich(c.item);
        void props.saved
          .change({ items: [{ kind: "media", id: item.id, prompt: civitaiPromptOf(item) }] })
          .catch(() => {});
      }}
      onUnlike={(c) => {
        void props.saved
          .change({ items: [{ kind: "media", id: c.item.id }], remove: true })
          .catch(() => {});
      }}
      onDislike={(c) => {
        const item = enrich(c.item);
        void hideQuiet("civitai", {
          kind: "media",
          key: String(item.id),
          name: mediaName(item),
          thumbnail: item.thumbnail,
          prompt: civitaiPromptOf(item),
        });
      }}
      onUndislike={(c) => unhide("civitai", { kind: "media", key: String(c.item.id) })}
      offer={(c) => {
        const item = enrich(c.item);
        return mediaOffer(
          item,
          {
            handoff: props.handoff,
            saved: props.saved,
            hides: props.hides,
            onLeave: props.onLeave,
          },
          item.id === top()?.id ? ready(post) : undefined,
        );
      }}
      details={(c, close) => (
        <Recipe
          item={c.item}
          mine={props.mine}
          handoff={props.handoff}
          onModel={(id, version, name) => {
            close();
            props.onModel(id, version, name);
          }}
          onLeave={() => {
            close();
            props.onLeave();
          }}
        />
      )}
    />
  );
}
