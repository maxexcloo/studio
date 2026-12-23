import { Bookmark, Download, ExternalLink, Image, ImagePlus, WandSparkles } from "lucide";

import type { CivitaiItem } from "../../api/types.gen";
import { desktop } from "../../lib/viewport";
import { Icon } from "../../ui/icon";
import type { Handoff } from "./civitai-actions";
import { civitaiPage } from "./civitai-link";
import { useSaved } from "./civitai-lists";
import type { Mine } from "./civitai-mine";
import { mature } from "./civitai-options";
import { Recipe, RecipeActions } from "./civitai-recipe";
import { mediaName } from "./civitai-tiles";
import { ExternalViewer, type ExternalAction, type ExternalItem } from "./external-viewer";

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
      subtitle: m.baseModel,
    }));
  const actions = (i: number): ExternalAction[] => {
    const item = props.items[i];
    if (!item) return [];
    const ref = { kind: "media" as const, id: item.id, name: mediaName(item) };
    const on = !!saved.of(ref);
    return [
      item.mediaId
        ? {
            label: "Show in Gallery",
            icon: <Icon of={Image} />,
            run: () => props.handoff.inGallery(item),
          }
        : {
            label: "Import",
            icon: <Icon of={Download} />,
            busy: props.handoff.busy(),
            run: () => props.handoff.use(item, "import"),
          },
      ...(item.generation?.prompt
        ? [
            {
              label: "Use Prompt",
              icon: <Icon of={WandSparkles} />,
              run: () => props.handoff.usePrompt(item),
            },
          ]
        : []),
      {
        label: "Reference",
        icon: <Icon of={ImagePlus} />,
        busy: props.handoff.busy(),
        run: () => props.handoff.use(item, "reference"),
      },
      {
        label: on ? "Saved" : "Save",
        icon: <Icon of={Bookmark} class={{ "fill-current": on }} />,
        on,
        run: () => saved.toggle(ref),
      },
      {
        label: "Open on Civitai",
        icon: <Icon of={ExternalLink} />,
        run: () => open(civitaiPage(item.source, mature(item.nsfwLevel)), "_blank", "noreferrer"),
      },
    ];
  };
  return (
    <ExternalViewer
      items={items()}
      start={props.start}
      onClose={props.onClose}
      onChange={(i) => {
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
      detailActions={(i) =>
        props.items[i] && <RecipeActions item={props.items[i]!} handoff={props.handoff} />
      }
    />
  );
}
