import { ImagePlus, Search, Upload } from "lucide";
import { createSignal, For, Loading, Show } from "solid-js";

import { fileUrl, thumbUrl } from "../../api/media";
import type { StoreMedia } from "../../api/types.gen";
import { useUpload } from "../../queries/composer";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Modal } from "../../ui/modal";
import { Segmented } from "../../ui/segmented";
import { TabList } from "../../ui/tabs";
import { TextField } from "../../ui/text-field";
import { Chip } from "./chip";
import { addItemReference, composer, draft, referenceOf, updateDraft } from "./draft";
import { slots, takesBoth, type VideoMode } from "./profile";
import { fresh, ReferenceFilters, type PickerFilter } from "./reference-filters";
import { Grid } from "./reference-grid";
import { Slots } from "./reference-slots";
import { useCurrent } from "./submit";

/** The References chip: numbered slots by role, unused references, and a picker of the gallery and uploads. */
export function ReferencesChip() {
  const { current } = useCurrent();
  const roles = () => slots(current()?.caps ?? { kind: composer.kind }, draft().videoMode);
  const refs = () => draft().references;
  return (
    <Chip
      label="References"
      active={!!refs().length}
      icon={
        <Show when={refs().length} fallback={<Icon of={ImagePlus} />}>
          <span class="flex -space-x-2">
            <For each={refs().slice(0, 3)}>
              {(id) => (
                <img
                  src={thumbUrl({ id })}
                  alt=""
                  class="size-5 rounded-xs object-cover ring-2 ring-default"
                />
              )}
            </For>
          </span>
        </Show>
      }
      text={refs().length ? `References · ${refs().length}` : "References"}
      class="w-112"
    >
      {(close) => <Picker roles={roles()} close={close} />}
    </Chip>
  );
}

function Picker(props: { roles: string[]; close: () => void }) {
  const { current } = useCurrent();
  const upload = useUpload();
  const [tab, setTab] = createSignal<"gallery" | "uploads">("gallery");
  const [q, setQ] = createSignal("");
  const [filters, setFilters] = createSignal<PickerFilter>(fresh);
  const [replacing, setReplacing] = createSignal<number | null>(null);
  const [preview, setPreview] = createSignal<number | null>(null);
  const refs = () => draft().references;
  const full = () => refs().length >= props.roles.length && replacing() === null;
  const pick = async (m: StoreMedia) => {
    const at = replacing();
    if (at !== null) {
      const id = await referenceOf(m);
      updateDraft({ references: refs().map((r, i) => (i === at ? id : r)) });
      setReplacing(null);
      return;
    }
    if (refs().includes(m.id)) return updateDraft({ references: refs().filter((r) => r !== m.id) });
    if (full()) return;
    await addItemReference(m);
    // Single-picture models are done after one pick.
    if (props.roles.length === 1) props.close();
  };
  const files = async (list: FileList | null) => {
    const images = [...(list ?? [])].filter((f) => f.type.startsWith("image/"));
    if (!images.length) return;
    const items = (await upload.mutate(images)) ?? [];
    updateDraft({
      references: [...refs(), ...items.map((m) => m.id)].slice(
        0,
        Math.max(props.roles.length, refs().length),
      ),
    });
  };

  return (
    <Show
      when={props.roles.length}
      fallback={
        <p class="text-sm text-muted">
          {current()?.name} doesn't take references. Pick an edit model to use them.
        </p>
      }
    >
      <div class="space-y-3">
        <Show when={takesBoth(current()?.caps ?? { kind: "video" })}>
          <Segmented<VideoMode>
            label="Video Inputs"
            value={draft().videoMode}
            onChange={(videoMode) => updateDraft({ videoMode })}
            options={[
              { value: "frames", label: "Frames" },
              { value: "references", label: "References" },
            ]}
          />
        </Show>
        <Slots
          roles={props.roles}
          replacing={replacing()}
          onReplace={setReplacing}
          onPreview={setPreview}
        />
        <Show when={refs().length > props.roles.length}>
          <div class="rounded-md bg-danger/10 p-3 text-xs">
            <p class="mb-2 text-danger">
              {current()?.name} uses {props.roles.length}. Remove the rest to generate.
            </p>
            <div class="flex flex-wrap gap-2">
              <For each={refs().slice(props.roles.length)}>
                {(id) => (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => updateDraft({ references: refs().filter((r) => r !== id) })}
                  >
                    <img src={thumbUrl({ id })} alt="" class="size-5 rounded-xs object-cover" />
                    Remove
                  </Button>
                )}
              </For>
            </div>
          </div>
        </Show>
        <Show when={full()}>
          <p class="text-xs text-muted">
            All slots are filled. Tap a picture to remove it, or use a slot's Replace.
          </p>
        </Show>
        <Show when={replacing() !== null}>
          <p class="text-xs text-muted">Pick the picture for slot {replacing()! + 1}.</p>
        </Show>
        <div class="flex items-center gap-2">
          <TabList
            label="Source"
            value={tab()}
            onChange={setTab}
            options={[
              { value: "gallery", label: "Gallery" },
              { value: "uploads", label: "Uploads" },
            ]}
          />
          <TextField
            label="Search"
            hideLabel
            value={q()}
            onChange={setQ}
            placeholder="Search"
            icon={<Icon of={Search} />}
            inputmode="search"
            class="text-sm pointer-coarse:text-base"
          />
        </div>
        <Show when={tab() === "gallery"}>
          <ReferenceFilters value={filters()} onChange={setFilters} />
        </Show>
        <Loading
          fallback={
            <p class="flex items-center gap-2 py-6 text-sm text-muted">
              <Spinner />
              Loading pictures…
            </p>
          }
        >
          <Grid
            filter={
              tab() === "uploads"
                ? { origin: "upload", q: q() || undefined }
                : {
                    ...filters(),
                    verdict: filters().verdict || undefined,
                    q: q() || undefined,
                  }
            }
            picked={refs()}
            onPick={pick}
            onPreview={setPreview}
            upload={
              <label class="grid aspect-square cursor-pointer place-items-center rounded-md border border-dashed border-border text-center text-xs text-muted hover:bg-default">
                <span class="flex flex-col items-center gap-1 px-1">
                  <Show when={upload.isPending} fallback={<Icon of={Upload} class="size-5" />}>
                    <Spinner />
                  </Show>
                  Upload
                </span>
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  class="sr-only"
                  onChange={(e) => files(e.currentTarget.files)}
                />
              </label>
            }
          />
        </Loading>
        <p class="text-xs text-muted">Upload, paste or drop images on the composer.</p>
      </div>
      <Modal
        open={preview() !== null}
        onOpenChange={(o) => !o && setPreview(null)}
        title="Preview"
        class="w-[min(40rem,calc(100vw-2rem))]"
      >
        <div class="px-6 pb-6">
          <Show when={preview()}>
            {(id) => (
              <img
                src={fileUrl({ id: id() })}
                alt="Reference preview"
                class="max-h-[70vh] w-full rounded-md object-contain"
              />
            )}
          </Show>
        </div>
      </Modal>
    </Show>
  );
}
