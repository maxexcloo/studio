import { createEffect, createMemo, createSignal } from "solid-js";

import type { CivitaiItem } from "../../api/types.gen";
import { ago, duration } from "../../lib/values/format";
import { ready } from "../../queries/client/client";
import { hideQuiet, unhide, type Hides } from "../browse/hides";
import { BrowseReview, type BrowseCard } from "../browse/review";
import type { ReviewPages } from "../browse/review-pages";
import { withMade, type Handoff } from "./civitai-actions";
import type { Saved } from "./civitai-lists";
import { civitaiPromptOf, hideOf, mediaEntry, mediaOffer, savedMediaOf } from "./civitai-menu";
import type { Mine } from "./civitai-mine";
import { shownUrl } from "./civitai-options";
import { Recipe } from "./civitai-recipe";
import { mediaName } from "./civitai-tiles";
import { useCivitaiMetadata, useCivitaiPost } from "./queries";

type CivitaiCard = BrowseCard & { item: CivitaiItem };

/** Swipe-deck Review for Civitai's Images and Videos listings, feeding likes and hides into Taste. */
export function CivitaiReview(props: {
  items: CivitaiItem[];
  scope: string;
  active: boolean;
  pages: ReviewPages;
  mine: Mine;
  handoff: Handoff;
  saved: Saved;
  hides: Hides;
  onUndoReady: (run?: () => void) => void;
  onZoom: (item: CivitaiItem) => void;
  onModel: (id: number, version: number, name: string) => void;
  onLeave: () => void;
}) {
  const [top, setTop] = createSignal<CivitaiItem | undefined>(undefined, { ownedWrite: true });
  const made = useCivitaiMetadata(
    () => top()?.id ?? 0,
    () => !!top(),
  );
  const post = useCivitaiPost(() => top()?.postId);
  const enrich = (item: CivitaiItem) =>
    item.id === top()?.id ? withMade(item, ready(made)?.metadata) : item;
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
      pages={props.pages}
      onTop={(c) => setTop(c?.item)}
      onUndoReady={props.onUndoReady}
      onZoom={(c) => props.onZoom(c.item)}
      onLike={(c) => {
        const item = enrich(c.item);
        void props.saved
          .change({
            items: [
              {
                kind: "media",
                id: item.id,
                prompt: civitaiPromptOf(item),
                media: savedMediaOf(item),
              },
            ],
          })
          .catch(() => {});
      }}
      onUnlike={(c) => {
        void props.saved
          .change({ items: [{ kind: "media", id: c.item.id }], remove: true })
          .catch(() => {});
      }}
      onDislike={(c) => void hideQuiet("civitai", hideOf(props.hides, mediaEntry(enrich(c.item))))}
      onUndislike={(c) => unhide("civitai", hideOf(props.hides, mediaEntry(c.item)))}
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
