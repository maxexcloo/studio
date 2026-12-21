import {
  Bookmark,
  Clapperboard,
  Download,
  ExternalLink,
  Image,
  Paperclip,
  RefreshCw,
  WandSparkles,
} from "lucide";

import type { CivitaiItem } from "../../api/types.gen";
import type { Handoff } from "./civitai-actions";
import { useSaved } from "./civitai-lists";
import type { Mine } from "./civitai-mine";
import { Recipe } from "./civitai-recipe";
import { mediaName } from "./civitai-tiles";
import { ExternalViewer, type ExternalItem } from "./external-viewer";

/** Civitai's images and videos in the viewer, stepping through the listing as it loads. */
export function CivitaiViewer(props: {
  items: CivitaiItem[];
  start: number;
  mine: Mine;
  handoff: Handoff;
  onMore?: () => void;
  onModel: (id: number, version: number, name: string) => void;
  onClose: () => void;
}) {
  const saved = useSaved();
  const items = (): ExternalItem[] =>
    props.items.map((m) => ({
      key: String(m.id),
      kind: m.kind === "video" ? "video" : "image",
      // Originals run to many megabytes; Civitai's own viewer shows this size.
      url:
        m.kind === "image" && m.width > 1600
          ? m.url.replace("/original=true/", "/width=1600/")
          : m.url,
      thumbnail: m.thumbnail,
      width: m.width,
      height: m.height,
      title: mediaName(m),
      subtitle: m.baseModel,
    }));
  const actions = (i: number) => {
    const item = props.items[i];
    if (!item) return [];
    const ref = { kind: "media" as const, id: item.id, name: mediaName(item) };
    const busy = props.handoff.busy();
    const use = (as: Parameters<Handoff["use"]>[1]) => () => props.handoff.use(item, as);
    return [
      item.mediaId
        ? { label: "View in Gallery", icon: Image, run: () => props.handoff.inGallery(item) }
        : { label: "Import", icon: Download, busy, run: use("import") },
      ...(item.generation?.prompt
        ? [{ label: "Use Prompt", icon: WandSparkles, run: () => props.handoff.usePrompt(item) }]
        : []),
      { label: "Animate", icon: Clapperboard, busy, creates: true, run: use("animate") },
      { label: "Recreate", icon: RefreshCw, busy, creates: true, run: use("recreate") },
      { label: "Reference", icon: Paperclip, busy, creates: true, run: use("reference") },
      {
        label: "Save",
        icon: Bookmark,
        on: !!saved.of(ref),
        run: () => saved.toggle(ref),
      },
      {
        label: "Open on Civitai",
        icon: ExternalLink,
        run: () => open(item.source, "_blank", "noreferrer"),
      },
    ];
  };
  return (
    <ExternalViewer
      items={items()}
      start={props.start}
      onClose={props.onClose}
      onChange={(i) => i > props.items.length - 4 && props.onMore?.()}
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
