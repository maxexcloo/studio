import { Trash2 } from "lucide";
import { createMemo, Show } from "solid-js";

import { displayUrl, fileUrl, shown, thumbUrl } from "../../api/media";
import { ready } from "../../queries/client/client";
import { cachedMedia, useDelete, useItems } from "../../queries/media/media";
import { useModels } from "../../queries/models/models";
import { confirmDelete } from "../items/dialogs/dialogs";
import { AudioPanel } from "../viewer/stage/audio";
import { ExternalViewer } from "./external-viewer";

/**
 * A reference shown at full size in the viewer cut down to its picture or clip: zoom, the clip's
 * controls and Close, over whatever it opened from, swiping through `ids` when given. A sound plays
 * from its waveform there. An upload can be deleted from here.
 */
export function ReferencePreview(props: {
  id: number | null;
  /** The references to page through, which include `id`. */
  ids?: number[];
  onClose: () => void;
  onDeleted: (id: number) => void;
}) {
  const ids = () => props.ids ?? (props.id === null ? [] : [props.id]);
  // Those no list has read yet, such as a draft's references after a reload.
  const unread = createMemo(() => ids().filter((n) => !cachedMedia(n)));
  const read = useItems(unread);
  // Each one's size is known before the viewer opens, so it fits and centres from the start.
  const items = createMemo(() => {
    const found = unread().length ? ready(read) : [];
    if (!found) return [];
    return ids().flatMap((n) => cachedMedia(n) ?? found.find((m) => m.id === n) ?? []);
  });
  const models = useModels();
  const del = useDelete();
  const remove = (id: number) =>
    // oxlint-disable-next-line solid/reactivity -- runs from the confirmation's button
    confirmDelete(1, () => {
      props.onClose();
      void del.mutate(id).then(
        () => props.onDeleted(id),
        () => {},
      );
    });
  return (
    <Show when={props.id} keyed>
      {(id) => (
        <ExternalViewer
          layer="var(--layer-submenu)"
          items={items().map((m) => ({
            key: String(m.id),
            kind: m.kind as "image" | "video" | "audio",
            url: m.kind === "audio" ? fileUrl(shown(m)) : displayUrl(shown(m)),
            original: fileUrl(shown(m)),
            thumbnail: thumbUrl(m),
            width: shown(m).width,
            height: shown(m).height,
            title: m.title || "Reference",
            stage:
              m.kind === "audio"
                ? (player) => <AudioPanel item={m} models={ready(models)} video={player} />
                : undefined,
          }))}
          start={Math.max(
            0,
            items().findIndex((m) => m.id === id),
          )}
          actions={(i) =>
            items()[i]?.origin === "upload"
              ? [
                  {
                    label: "Delete",
                    icon: Trash2,
                    run: () => remove(items()[i]!.id),
                  },
                ]
              : []
          }
          onClose={() => props.onClose()}
        />
      )}
    </Show>
  );
}
