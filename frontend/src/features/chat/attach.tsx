import { Paperclip, Upload } from "lucide";
import { createSignal, Loading, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { StoreMedia } from "../../api/types.gen";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Chip } from "../composer/chip";
import { referenceOf } from "../composer/draft";
import { fresh, PickerBar, type PickerFilter, type PickerTab } from "../composer/reference-filters";
import { Grid } from "../composer/reference-grid";
import { type Attachment, textTypes } from "./attachments";

/**
 * Attach Files: the composer's reference picker over the gallery and uploads, where a tap attaches
 * an image (a video's last frame) or takes it off again, with Uploads taking images, PDFs and
 * text files. A model gets only the kinds it reads; every model takes text files.
 */
export function AttachChip(props: {
  items: Attachment[];
  onAdd: (a: Omit<Attachment, "key">) => void;
  onRemove: (id: number) => void;
  onFiles: (files: FileList) => void;
  images: boolean;
  documents: boolean;
}) {
  const [tab, setTab] = createSignal<PickerTab>("gallery");
  const [q, setQ] = createSignal("");
  const [filters, setFilters] = createSignal<PickerFilter>(fresh);
  const ids = () => props.items.flatMap((a) => (a.id ? [a.id] : []));
  const pick = async (m: StoreMedia) => {
    if (ids().includes(m.id)) return props.onRemove(m.id);
    const id = await referenceOf(m);
    props.onAdd({ id, name: m.title || "Image", url: thumbUrl({ id }) });
  };
  const upload = () => (
    <label class="grid aspect-square cursor-pointer place-items-center rounded-md border border-dashed border-border text-center text-xs text-muted hover:bg-default">
      <span class="flex flex-col items-center gap-1 px-1">
        <Icon of={Upload} class="size-5" />
        Upload
      </span>
      <input
        type="file"
        multiple
        accept={[props.images && "image/*", props.documents && "application/pdf,.pdf", textTypes]
          .filter(Boolean)
          .join(",")}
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
    <Chip
      label="Attach Files"
      icon={<Icon of={Paperclip} />}
      active={!!props.items.length}
      size="md"
      wide
    >
      {() => (
        <Show
          when={props.images}
          fallback={
            <div class="space-y-3">
              <p class="text-sm text-muted">
                This chat model can't read images, so only{" "}
                {props.documents ? "PDFs and text files" : "text files"} can be attached.
              </p>
              <div class="grid w-24">{upload()}</div>
            </div>
          }
        >
          <div class="space-y-3">
            <PickerBar
              tab={tab()}
              onTab={setTab}
              q={q()}
              onSearch={setQ}
              filters={filters()}
              onFilters={setFilters}
            />
            <div class="h-120">
              <Loading
                fallback={
                  <p class="flex h-full items-center justify-center gap-2 py-6 text-sm text-muted">
                    <Spinner />
                    Loading pictures…
                  </p>
                }
              >
                <Grid
                  label="Pictures"
                  filter={
                    tab() === "uploads"
                      ? { origin: "upload", q: q() || undefined }
                      : {
                          ...filters(),
                          verdict: filters().verdict || undefined,
                          q: q() || undefined,
                        }
                  }
                  picked={ids()}
                  onPick={(m) => void pick(m)}
                  onPreview={() => {}}
                  class="h-full grid-cols-4 md:grid-cols-6"
                  upload={tab() === "uploads" ? upload() : undefined}
                />
              </Loading>
            </div>
          </div>
        </Show>
      )}
    </Chip>
  );
}
