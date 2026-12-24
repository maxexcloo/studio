import { createSignal, untrack } from "solid-js";

import type { CivitaiItem } from "../../api/types.gen";
import { ago } from "../../lib/format";
import { desktop } from "../../lib/viewport";
import { useCivitaiMetadata } from "../../queries/civitai";
import { ready } from "../../queries/client";
import { ExternalViewer, type ExternalAction, type ExternalItem } from "../browse/external-viewer";
import type { Handoff } from "./civitai-actions";
import { useSaved } from "./civitai-lists";
import { mediaActs } from "./civitai-menu";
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
  const items = (): ExternalItem[] =>
    props.items.map((m) => ({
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
  const quiet = () =>
    props.items[at()] && silent(props.items[at()]!) ? props.items[at()] : undefined;
  const file = useCivitaiMetadata(
    () => quiet()?.id ?? 0,
    () => !!quiet(),
  );
  const actions = (i: number): ExternalAction[] => {
    const item = props.items[i];
    if (!item) return [];
    const read = i === at() && quiet() ? withFile(item, ready(file)?.metadata) : item;
    return mediaActs(read, { handoff: props.handoff, saved });
  };
  return (
    <ExternalViewer
      items={items()}
      start={props.start}
      onClose={props.onClose}
      onChange={(i) => {
        setAt(i);
        props.onShow?.(i);
        if (i > props.items.length - 4) props.onMore?.();
      }}
      actions={actions}
      details={(i) =>
        props.items[i] && (
          <Recipe
            item={props.items[i]!}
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
