import { Match, onCleanup, Show, Switch } from "solid-js";

import { fileUrl } from "../../api/media";
import { ready } from "../../queries/client";
import { useDelete, useItem } from "../../queries/media";
import { Button } from "../../ui/button";
import { DialogFooter, Modal } from "../../ui/modal";
import { playWhileSeen } from "../../ui/video-controls";
import { confirmDelete } from "../gallery/dialogs";

/** A reference shown at full size: a picture, a clip or a song. An upload can be deleted from here. */
export function ReferencePreview(props: {
  id: number | null;
  kind: "image" | "video" | "audio";
  onClose: () => void;
  onDeleted: (id: number) => void;
}) {
  const item = useItem(
    () => props.id ?? 0,
    () => props.id !== null,
  );
  // A song may be a video, so the item says what it is once it is read.
  const kind = () => ready(item)?.kind ?? props.kind;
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
    <Modal
      open={props.id !== null}
      onOpenChange={(o) => !o && props.onClose()}
      title="Preview"
      size="xl"
      footer={
        ready(item)?.origin === "upload" && (
          <DialogFooter
            leading={
              <Button variant="secondary" onClick={() => remove(props.id!)}>
                Delete
              </Button>
            }
          >
            <Button onClick={() => props.onClose()}>Close</Button>
          </DialogFooter>
        )
      }
    >
      <div>
        <Show when={props.id}>
          {(id) => (
            <Switch>
              <Match when={kind() === "image"}>
                <img
                  src={fileUrl({ id: id() })}
                  alt="Reference Preview"
                  class="max-h-160 w-full rounded-md object-contain"
                />
              </Match>
              <Match when={kind() === "video"}>
                <video
                  ref={(v) => onCleanup(playWhileSeen(v))}
                  src={fileUrl({ id: id() })}
                  controls
                  aria-label="Reference Preview"
                  class="max-h-160 w-full rounded-md object-contain"
                />
              </Match>
              <Match when={kind() === "audio"}>
                <audio
                  src={fileUrl({ id: id() })}
                  controls
                  aria-label="Reference Preview"
                  class="w-full"
                />
              </Match>
            </Switch>
          )}
        </Show>
      </div>
    </Modal>
  );
}
