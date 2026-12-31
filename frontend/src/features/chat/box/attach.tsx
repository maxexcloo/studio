import { Paperclip, Upload } from "lucide";
import { createSignal, Loading, Show } from "solid-js";

import { thumbUrl } from "../../../api/media";
import type { StoreMedia } from "../../../api/types.gen";
import { createSearch } from "../../../lib/lists/search";
import { LoadingState } from "../../../ui/marks/empty";
import { Icon } from "../../../ui/marks/icon";
import { PickerChip } from "../../../ui/pickers/picker-chip";
import { referenceFailed, referenceOf } from "../../composer/draft/draft";
import {
  fresh,
  listOf,
  type PickerFilter,
  PickerBar,
  PICTURE_TYPES,
} from "../../composer/references/reference-filters";
import { Grid } from "../../composer/references/reference-grid";
import { type Attachment, textTypes } from "../unsent/attachments";

/**
 * Attach Files: the composer's reference picker over the gallery and uploads, where a tap attaches
 * an image (a video's last frame) or takes it off again, with Uploads taking images, PDFs and
 * text files. A model gets only the kinds it reads; every model takes text files.
 */
export function AttachChip(props: {
  items: Attachment[];
  /** Asked for as a picture is picked, whose chat may not be the open one once its frame is made. */
  adder: () => (a: Omit<Attachment, "key">) => void;
  onRemove: (id: number) => void;
  onFiles: (files: FileList) => void;
  images: boolean;
  documents: boolean;
}) {
  const [typed, q, setQ] = createSearch();
  const [filters, setFilters] = createSignal<PickerFilter>(fresh);
  const ids = () => props.items.flatMap((a) => (a.id ? [a.id] : []));
  const pick = async (items: StoreMedia[], on: boolean) => {
    const picked = ids(),
      add = props.adder();
    for (const m of items) {
      if (!on) {
        if (picked.includes(m.id)) props.onRemove(m.id);
        continue;
      }
      if (picked.includes(m.id)) continue;
      const id = await referenceOf(m);
      add({ id, name: m.title || "Image", url: thumbUrl({ id }) });
    }
  };
  const accept = () =>
    [props.images && "image/*", props.documents && "application/pdf,.pdf", textTypes]
      .filter(Boolean)
      .join(",");
  const upload = () => (
    <label class="grid aspect-square cursor-pointer place-items-center rounded-md border border-dashed border-border text-center text-xs text-muted hover:bg-default">
      <span class="flex flex-col items-center gap-1 px-1">
        <Icon of={Upload} class="size-5" />
        Upload
      </span>
      <input
        type="file"
        multiple
        accept={accept()}
        aria-label="Upload Files"
        class="sr-only"
        onChange={(e) => {
          if (e.currentTarget.files) props.onFiles(e.currentTarget.files);
          e.currentTarget.value = "";
        }}
      />
    </label>
  );
  return (
    <PickerChip
      label="Attach Files"
      icon={<Icon of={Paperclip} />}
      active={!!props.items.length}
      size="md"
      wide={props.images}
    >
      {() => (
        <Show when={props.images} fallback={<div class="grid w-24">{upload()}</div>}>
          <div class="flex flex-col gap-3 md:min-h-0 md:flex-1">
            <PickerBar
              noun="Files"
              q={typed()}
              onSearch={setQ}
              filters={filters()}
              onFilters={setFilters}
              types={PICTURE_TYPES}
              accept={accept()}
              onFiles={props.onFiles}
            />
            <Loading fallback={<LoadingState label="Loading Pictures" />}>
              <Grid
                label="Pictures"
                filter={listOf(filters(), q())}
                picked={ids()}
                onPick={(items, add) => void pick(items, add).catch(referenceFailed)}
              />
            </Loading>
          </div>
        </Show>
      )}
    </PickerChip>
  );
}
