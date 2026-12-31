import { createSignal } from "solid-js";

import { closeThen } from "../../queries/client/client";
import { toast } from "../../ui/notices/toast";
import { importEach } from "../browse/bulk-import";
import { SelectingBar } from "../browse/frame";
import type { Hides } from "../browse/hides";
import { SelectedActions } from "../browse/selected-actions";
import { useAddToProject } from "../items/send/add-to-project";
import { mediaToAdd } from "./civitai-actions";
import type { Saved } from "./civitai-lists";
import { hideOf, refOf, type Entry } from "./civitai-menu";
import { importCivitaiMedia } from "./queries";

/** The selection bar: imports the images and videos chosen, and likes, collects or hides anything. */
export function SelectedBar(props: {
  entries: Entry[];
  /** How many there are to choose from. */
  total: number;
  saved: Saved;
  hides: Hides;
  onAll: () => void;
  onDone: () => void;
  /** An import of the entries `asked` has ended, but for those that `failed`. */
  onImported: (asked: string[], failed: string[]) => void;
}) {
  const [busy, setBusy] = createSignal(false);
  const media = () => props.entries.flatMap((e) => ("item" in e ? [e] : []));
  const toProject = useAddToProject();
  // Those already imported stay as they are, so nothing arrives twice.
  const fresh = () => media().filter((m) => !m.item.mediaId);
  const refs = () => props.entries.map(refOf);
  const run = async () => {
    const items = fresh(),
      asked = props.entries.map((e) => e.key);
    setBusy(true);
    const { failed } = await importEach(items, "item", ({ item }) => importCivitaiMedia(item.id));
    setBusy(false);
    props.onImported(
      asked,
      failed.map((m) => m.key),
    );
    if (failed.length) return;
    toast.success(
      `Imported ${items.length} to ${items.every((i) => i.item.kind === "video") ? "Videos" : items.some((i) => i.item.kind === "video") ? "Images & Videos" : "Images"}`,
    );
  };
  return (
    <SelectingBar
      count={props.entries.length}
      total={props.total}
      onAll={() => props.onAll()}
      onDone={props.onDone}
    >
      <SelectedActions
        source="civitai"
        onImport={fresh().length ? run : undefined}
        importing={busy()}
        liked={props.saved.liked(refs())}
        onLike={() => {
          const { onDone, saved } = props,
            chosen = refs();
          closeThen(onDone, () => saved.toggle(chosen));
        }}
        collections={() => props.saved.rows(refs())}
        hides={() => props.entries.map((e) => hideOf(props.hides, e))}
        project={media().length ? toProject(mediaToAdd(media().map((m) => m.item))) : []}
        onDone={props.onDone}
      />
    </SelectingBar>
  );
}
