import { createEffect, createSignal, untrack } from "solid-js";

import type { CivitaiItem } from "../../api/types.gen";
import { ago } from "../../lib/format";
import { desktop } from "../../lib/viewport";
import { useCivitaiMetadata, useCivitaiPost } from "../../queries/civitai";
import { ready } from "../../queries/client";
import { ExternalViewer, type ExternalItem } from "../browse/external-viewer";
import { useHides } from "../browse/hides";
import type { Handoff } from "./civitai-actions";
import { useSaved } from "./civitai-lists";
import { mediaOffer } from "./civitai-menu";
import type { Mine } from "./civitai-mine";
import { Recipe, silent, withFile } from "./civitai-recipe";
import { mediaName } from "./civitai-tiles";

/**
 * The copy the viewer shows. Originals run to many megabytes: Civitai's own viewer shows a picture at
 * this size, and a video plays transcoded to the screen's. Import keeps the original.
 */
export const shownUrl = (m: { url: string; width: number }, video: boolean) =>
  video
    ? m.url.replace("/original=true/", `/transcode=true,width=${desktop() ? 1080 : 720}/`)
    : m.width > 1600
      ? m.url.replace("/original=true/", "/width=1600/")
      : m.url;

/** Civitai's images and videos in the viewer, stepping through the listing as it loads. */
export function CivitaiViewer(props: {
  items: CivitaiItem[];
  start: number;
  mine: Mine;
  handoff: Handoff;
  onMore?: () => void;
  /** Called with the place shown as the viewer steps to it. */
  onShow?: (index: number) => void;
  onModel: (id: number, version: number, name: string) => void;
  onClose: () => void;
}) {
  const saved = useSaved();
  // The listing loses what is hidden while it shows; the viewer only gains.
  const [list, setList] = createSignal(untrack(() => props.items));
  createEffect(
    () => props.items,
    (next) => {
      const have = new Set(untrack(list).map((m) => m.id));
      const more = next.filter((m) => !have.has(m.id));
      if (more.length) setList((l) => [...l, ...more]);
    },
  );
  const items = (): ExternalItem[] =>
    list().map((m) => ({
      key: String(m.id),
      kind: m.kind === "video" ? "video" : "image",
      url: shownUrl(m, m.kind === "video"),
      thumbnail: m.thumbnail,
      width: m.width,
      height: m.height,
      title: mediaName(m),
      subtitle: [m.baseModel, m.createdAt && ago(Date.parse(m.createdAt))]
        .filter(Boolean)
        .join(" · "),
    }));
  // The image shown gives Use Prompt what its file says where its post says nothing.
  const [at, setAt] = createSignal(untrack(() => props.start));
  const quiet = () => (list()[at()] && silent(list()[at()]!) ? list()[at()] : undefined);
  const file = useCivitaiMetadata(
    () => quiet()?.id ?? 0,
    () => !!quiet(),
  );
  const post = useCivitaiPost(() => list()[at()]?.postId);
  const hides = useHides("civitai");
  const offer = (i: number) => {
    const item = list()[i]!;
    const shown = i === at();
    const read = shown && quiet() ? withFile(item, ready(file)?.metadata) : item;
    return mediaOffer(
      read,
      { handoff: props.handoff, saved, hides, onLeave: props.onClose },
      shown ? ready(post) : undefined,
    );
  };
  return (
    <ExternalViewer
      items={items()}
      start={props.start}
      onClose={props.onClose}
      onChange={(i) => {
        setAt(i);
        props.onShow?.(i);
        if (i > list().length - 4) props.onMore?.();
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
