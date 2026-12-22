import { Bookmark, Download, ExternalLink, Image, WandSparkles } from "lucide";

import type { CivitaiItem } from "../../api/types.gen";
import { desktop } from "../../lib/viewport";
import { importCivitaiMedia } from "../../queries/browse";
import { Icon } from "../../ui/icon";
import { updateDraft } from "../composer/draft";
import type { Handoff } from "./civitai-actions";
import { civitaiPage } from "./civitai-link";
import { useSaved } from "./civitai-lists";
import type { Mine } from "./civitai-mine";
import { mature } from "./civitai-options";
import { Recipe } from "./civitai-recipe";
import { mediaName } from "./civitai-tiles";
import { ExternalViewer, type ExternalAction, type ExternalItem } from "./external-viewer";
import { useStudioActions } from "./studio-actions";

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
  const studio = useStudioActions();
  const items = (): ExternalItem[] =>
    props.items.map((m) => ({
      key: String(m.id),
      kind: m.kind === "video" ? "video" : "image",
      // Originals run to many megabytes: Civitai's own viewer shows a picture at this size, and a
      // video plays transcoded to the screen's. Import keeps the original.
      url:
        m.kind === "video"
          ? m.url.replace("/original=true/", `/transcode=true,width=${desktop() ? 1080 : 720}/`)
          : m.width > 1600
            ? m.url.replace("/original=true/", "/width=1600/")
            : m.url,
      thumbnail: m.thumbnail,
      width: m.width,
      height: m.height,
      title: mediaName(m),
      subtitle: m.baseModel,
    }));
  // Studio's create menus first, as in the gallery's viewer, then Civitai's own.
  const actions = (i: number): ExternalAction[] => {
    const item = props.items[i];
    if (!item) return [];
    const ref = { kind: "media" as const, id: item.id, name: mediaName(item) };
    const on = !!saved.of(ref);
    return [
      ...studio({
        key: String(item.id),
        kind: item.kind === "video" ? "video" : "image",
        prompt: item.generation?.prompt,
        imported: item.mediaId,
        take: () => importCivitaiMedia(item.id),
        // Recreating in the composer takes the LoRAs it used that are installed here too.
        after: (row) =>
          row === "Recreate in Composer"
            ? props.handoff.recipe(item).then((made) => () => updateDraft(made))
            : undefined,
      }),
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
        label: "Save",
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
