import { Trash2 } from "lucide";
import { createMemo, Show } from "solid-js";

import { displayUrl, fileUrl, shown, thumbUrl } from "../../api/media";
import { ready } from "../../queries/client";
import { cachedMedia, useDelete, useItems } from "../../queries/media";
import { Icon } from "../../ui/icon";
import { Modal } from "../../ui/modal";
import { ExternalViewer } from "../browse/external-viewer";
import { confirmDelete } from "../gallery/dialogs";

/**
 * A reference shown at full size in the viewer cut down to its picture or clip: zoom, the clip's
 * controls and Close, over whatever it opened from, swiping through `ids` when given. An upload
 * can be deleted from here. A song plays in a dialog.
 */
export function ReferencePreview(props: {
  id: number | null;
  /** The references to page through, which include `id`. */
  ids?: number[];
  kind: "image" | "video" | "audio";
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
  // A song may be a video, so the item says what it is once it is read.
  const kind = () => items().find((m) => m.id === props.id)?.kind ?? props.kind;
  return (
    <>
      <Show when={kind() !== "audio" && props.id} keyed>
        {(id) => (
          <ExternalViewer
            layer="var(--layer-submenu)"
            items={items().map((m) => ({
              key: String(m.id),
              kind: m.kind as "image" | "video",
              url: displayUrl(shown(m)),
              original: fileUrl(shown(m)),
              thumbnail: thumbUrl(m),
              width: shown(m).width,
              height: shown(m).height,
              title: m.title || "Reference",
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
                      icon: <Icon of={Trash2} />,
                      run: () => remove(items()[i]!.id),
                    },
                  ]
                : []
            }
            onClose={() => props.onClose()}
          />
        )}
      </Show>
      <Modal
        open={props.id !== null && kind() === "audio"}
        onOpenChange={(o) => !o && props.onClose()}
        title="Preview"
      >
        <Show when={props.id}>
          {(id) => (
            <audio
              src={fileUrl({ id: id() })}
              controls
              aria-label="Reference Preview"
              class="w-full"
            />
          )}
        </Show>
      </Modal>
    </>
  );
}
