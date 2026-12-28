import { createSignal } from "solid-js";

import { importCivitaiMedia } from "../../queries/civitai";
import { toast } from "../../ui/toast";
import { useAddToProject } from "../browse/add-to-project";
import { importEach } from "../browse/bulk-import";
import { SelectingBar } from "../browse/frame";
import type { Hides } from "../browse/hides";
import { SelectedActions } from "../browse/selected-actions";
import { mediaToAdd } from "./civitai-actions";
import type { Saved } from "./civitai-lists";
import { hideOf, refOf, type Entry } from "./civitai-menu";

/** The selection bar: imports the images and videos chosen, and likes, collects or hides anything. */
export function SelectedBar(props: {
  entries: Entry[];
  /** How many there are to choose from. */
  total: number;
  saved: Saved;
  hides: Hides;
  onAll: () => void;
  onSelect: (keys: Set<string> | undefined) => void;
}) {
  const [busy, setBusy] = createSignal(false);
  const media = () => props.entries.flatMap((e) => ("item" in e ? [e] : []));
  const toProject = useAddToProject();
  // Those already imported stay as they are, so nothing arrives twice.
  const fresh = () => media().filter((m) => !m.item.mediaId);
  const refs = () => props.entries.map(refOf);
  const done = () => props.onSelect(undefined);
  const run = async () => {
    const items = fresh();
    setBusy(true);
    const { failed } = await importEach(items, "item", ({ item }) => importCivitaiMedia(item.id));
    setBusy(false);
    if (failed.length) return props.onSelect(new Set(failed.map((m) => m.key)));
    toast.success(
      `Imported ${items.length} to ${items.every((i) => i.item.kind === "video") ? "Videos" : items.some((i) => i.item.kind === "video") ? "Images & Videos" : "Images"}`,
    );
    done();
  };
  return (
    <SelectingBar
      count={props.entries.length}
      total={props.total}
      onAll={() => props.onAll()}
      onDone={done}
    >
      <SelectedActions
        source="civitai"
        onImport={fresh().length ? run : undefined}
        importing={busy()}
        liked={props.saved.liked(refs())}
        onLike={() => props.saved.toggle(refs())}
        collections={() => props.saved.rows(refs())}
        hides={() => props.entries.map((e) => hideOf(props.hides, e))}
        project={media().length ? toProject(mediaToAdd(media().map((m) => m.item))) : []}
        onDone={done}
      />
    </SelectingBar>
  );
}
