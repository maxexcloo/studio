import { Trash2 } from "lucide";
import { Show } from "solid-js";

import { fileUrl, thumbUrl } from "../../api/media";
import { ready } from "../../queries/client";
import { cachedMedia, useDelete, useItem } from "../../queries/media";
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
  const item = useItem(
    () => props.id ?? 0,
    () => props.id !== null,
  );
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
  const kind = () => (ready(item)?.id === props.id ? ready(item)!.kind : props.kind);
  const ids = () => props.ids ?? [props.id!];
  // The one opened is read as it loads; the cache holds the others paged to.
  const media = (n: number) => (ready(item)?.id === n ? ready(item) : cachedMedia(n));
  return (
    <>
      <Show when={kind() !== "audio" && props.id} keyed>
        {(id) => (
          <ExternalViewer
            layer="var(--layer-submenu)"
            items={ids().map((n) => ({
              key: String(n),
              kind: (media(n)?.kind ?? kind()) as "image" | "video",
              url: fileUrl({ id: n }),
              thumbnail: thumbUrl({ id: n }),
              title: media(n)?.title || "Reference",
            }))}
            start={Math.max(0, ids().indexOf(id))}
            actions={(i) =>
              media(ids()[i]!)?.origin === "upload"
                ? [{ label: "Delete", icon: <Icon of={Trash2} />, run: () => remove(ids()[i]!) }]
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
