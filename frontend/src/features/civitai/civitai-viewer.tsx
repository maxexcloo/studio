import { MessageSquare, ThumbsUp } from "lucide";
import { createEffect, createMemo, createSignal, Show, untrack } from "solid-js";

import type { CivitaiItem } from "../../api/types.gen";
import { ago, compact } from "../../lib/format";
import { useCivitaiMetadata, useCivitaiPost } from "../../queries/civitai";
import { ready } from "../../queries/client";
import { Icon } from "../../ui/icon";
import { ExternalViewer, type ExternalItem } from "../browse/external-viewer";
import { useGrowingList } from "../browse/growing-list";
import { useHides } from "../browse/hides";
import type { Handoff } from "./civitai-actions";
import { useSaved } from "./civitai-lists";
import { mediaOffer } from "./civitai-menu";
import type { Mine } from "./civitai-mine";
import { shownUrl } from "./civitai-options";
import { Recipe, silent, withFile } from "./civitai-recipe";
import { mediaName } from "./civitai-tiles";

export { shownUrl };

/** Civitai's images and videos in the viewer, opening multi-item posts as a set with a strip. */
export function CivitaiViewer(props: {
  items: CivitaiItem[];
  start: number;
  /** True when the listing itself is already a single post's set. */
  isPost?: boolean;
  mine: Mine;
  handoff: Handoff;
  onMore?: () => void;
  /** Called with the item shown as the viewer steps to it. */
  onShow?: (item: CivitaiItem) => void;
  onModel: (id: number, version: number, name: string) => void;
  onClose: () => void;
}) {
  const saved = useSaved();
  const listing = useGrowingList(() => props.items);
  const opened = untrack(() => props.items[props.start]);
  const [steppedAway, setSteppedAway] = createSignal(false);
  const openedPost = useCivitaiPost(() => (!props.isPost ? opened?.postId : undefined));
  // When the opened item belongs to a multi-item post and the user hasn't swiped to another listing item,
  // present that post as a set with a thumbnail strip (like model previews and Reddit multi-item posts).
  const postSet = createMemo(() => {
    if (props.isPost || steppedAway() || !opened) return undefined;
    const p = ready(openedPost);
    return p && p.length > 1 && p.some((m) => m.id === opened.id) ? p : undefined;
  });
  const list = createMemo(() => postSet() ?? listing());
  const inSet = () => !!props.isPost || !!postSet();
  const initialStart = untrack(() => {
    const set = postSet();
    return set && opened
      ? Math.max(
          0,
          set.findIndex((m) => m.id === opened.id),
        )
      : props.start;
  });
  const items = createMemo((): ExternalItem[] => {
    const shown = list();
    const asSet = inSet() && shown.length > 1;
    return shown.map((m, i) => {
      const reactions =
        (m.stats?.likeCount ?? 0) +
        (m.stats?.heartCount ?? 0) +
        (m.stats?.laughCount ?? 0) +
        (m.stats?.cryCount ?? 0);
      const comments = m.stats?.commentCount ?? 0;
      return {
        key: String(m.id),
        kind: m.kind === "video" ? "video" : "image",
        url: shownUrl(m, m.kind === "video"),
        thumbnail: m.thumbnail,
        width: m.width,
        height: m.height,
        title: mediaName(m),
        subtitle: () => (
          <>
            <Show when={m.baseModel}>
              <span class="min-w-0 truncate">{m.baseModel}</span>
            </Show>
            <Show when={reactions > 0}>
              <span class="inline-flex shrink-0 items-center gap-0.5" title="Likes">
                <Icon of={ThumbsUp} class="size-3" />
                {compact(reactions)}
              </span>
            </Show>
            <Show when={comments > 0}>
              <span class="inline-flex shrink-0 items-center gap-0.5" title="Comments">
                <Icon of={MessageSquare} class="size-3" />
                {compact(comments)}
              </span>
            </Show>
            <Show when={m.createdAt}>
              <span class="shrink-0">{ago(Date.parse(m.createdAt!))}</span>
            </Show>
            <Show when={asSet}>
              <span class="shrink-0">
                {i + 1} / {shown.length}
              </span>
            </Show>
          </>
        ),
      };
    });
  });
  // The image shown gives Use Prompt what its file says where its post says nothing.
  const [at, setAt] = createSignal(initialStart);
  const current = () => list()[at()];
  const quiet = () => (current() && silent(current()!) ? current() : undefined);
  const file = useCivitaiMetadata(
    () => quiet()?.id ?? 0,
    () => !!quiet(),
  );
  const post = useCivitaiPost(() => current()?.postId);
  const read = (i: number) =>
    i === at() && quiet() ? withFile(list()[i]!, ready(file)?.metadata) : list()[i];
  createEffect(
    () => read(at()),
    (item) => props.handoff.readAhead(item),
  );
  const hides = useHides("civitai");
  const offer = (i: number) => {
    const item = read(i);
    // The post's set can be shorter than the listing the viewer's index still points into.
    if (!item) return undefined;
    return mediaOffer(
      item,
      { handoff: props.handoff, saved, hides, onLeave: props.onClose },
      inSet() ? list() : i === at() ? ready(post) : undefined,
    );
  };
  return (
    <ExternalViewer
      items={items()}
      start={initialStart}
      strip={inSet()}
      onClose={props.onClose}
      onChange={(i) => {
        const shown = list()[i];
        setAt(i);
        if (!inSet() && opened && shown && shown.id !== opened.id) setSteppedAway(true);
        if (shown) props.onShow?.(shown);
        if (!inSet() && i > list().length - 4) props.onMore?.();
      }}
      offer={offer}
      details={(i) =>
        list()[i] && (
          <Recipe
            item={list()[i]!}
            mine={props.mine}
            handoff={props.handoff}
            onModel={props.onModel}
            onLeave={props.onClose}
          />
        )
      }
    />
  );
}
