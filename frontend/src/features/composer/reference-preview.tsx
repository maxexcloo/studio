import { Match, Show, Switch } from "solid-js";

import { fileUrl } from "../../api/media";
import { Modal } from "../../ui/modal";

/** A reference shown at full size: a picture, a clip or a song. */
export function ReferencePreview(props: {
  id: number | null;
  kind: "image" | "video" | "audio";
  onClose: () => void;
}) {
  return (
    <Modal
      open={props.id !== null}
      onOpenChange={(o) => !o && props.onClose()}
      title="Preview"
      size="xl"
    >
      <div>
        <Show when={props.id}>
          {(id) => (
            <Switch>
              <Match when={props.kind === "image"}>
                <img
                  src={fileUrl({ id: id() })}
                  alt="Reference Preview"
                  class="max-h-160 w-full rounded-md object-contain"
                />
              </Match>
              <Match when={props.kind === "video"}>
                <video
                  src={fileUrl({ id: id() })}
                  controls
                  aria-label="Reference Preview"
                  class="max-h-160 w-full rounded-md object-contain"
                />
              </Match>
              <Match when={props.kind === "audio"}>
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
