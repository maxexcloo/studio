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
import { Chip, Choice } from "./chip";
import {
  addItemReference,
  composer,
  draft,
  referenceOf,
  updateDraft,
  type ReferenceField,
} from "./draft";
import { chooseModel } from "./model-chip";
import { abilities, clipSlots, slots, takesBoth, type VideoMode } from "./profile";
import { fresh, ReferenceFilters, type PickerFilter } from "./reference-filters";
import { Grid } from "./reference-grid";
import { Slots } from "./reference-slots";
import { useCurrent } from "./submit";

type Media = { clips: string[]; sounds: string[] };

/** The References chip: numbered slots by role, unused references, and a picker of the gallery and uploads. */
export function ReferencesChip() {
  const { current } = useCurrent();
  const caps = () => current()?.caps ?? { kind: composer.kind };
  const roles = () => slots(caps(), draft().videoMode);
  const refs = () => [...draft().references, ...draft().clips, ...draft().sounds];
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
      {(close) => (
        <Picker roles={roles()} media={clipSlots(caps(), draft().videoMode)} close={close} />
      )}
    </Chip>
  );
}

/** The models that take references, to switch to in one tap from one that doesn't. */
function Takers(props: { close: () => void }) {
  const { current, list } = useCurrent();
  const takers = () => list().filter((p) => slots(p.caps).length);
  return (
    <div class="space-y-1">
      <p class="px-3 pb-1 text-sm text-muted">
        {current()?.name} doesn't take references.
        {takers().length ? " Switch to a model that does:" : " No other model here does."}
      </p>
      <For each={takers()}>
        {(p) => (
          <Choice onClick={() => (chooseModel(p), props.close())}>
            <span class="block truncate">{p.name}</span>
            <Show when={abilities(p)}>
              <span class="block truncate text-xs text-muted">{abilities(p)}</span>
            </Show>
          </Choice>
        )}
      </For>
    </div>
  );
}

function Picker(props: { roles: string[]; media: Media; close: () => void }) {
  const { current } = useCurrent();
  const upload = useUpload();
  const [tab, setTab] = createSignal<"gallery" | "uploads">("gallery");
  const [q, setQ] = createSignal("");
  const [filters, setFilters] = createSignal<PickerFilter>(fresh);
  const [replacing, setReplacing] = createSignal<number | null>(null);
  const [preview, setPreview] = createSignal<number | null>(null);
  const [target, setTarget] = createSignal<ReferenceField>("references");
  // Pictures, or the clips or sounds the model takes, which are gallery videos as they are.
  const field = () => {
    const t = target();
    return t !== "references" && props.media[t].length ? t : "references";
  };
  const clip = () => field() !== "references";
  const roles = () => (clip() ? props.media[field() as keyof Media] : props.roles);
  const refs = () => draft()[field()];
  const set = (list: number[]) => updateDraft({ [field()]: list });
  const full = () => refs().length >= roles().length && replacing() === null;
  const pick = async (m: StoreMedia) => {
    if (clip() && m.kind !== "video") return;
    const at = replacing();
    if (at !== null) {
      const id = clip() ? m.id : await referenceOf(m);
      set(refs().map((r, i) => (i === at ? id : r)));
      setReplacing(null);
      return;
    }
    if (refs().includes(m.id)) return set(refs().filter((r) => r !== m.id));
    if (full()) return;
    if (clip()) set([...refs(), m.id]);
    else await addItemReference(m);
    // Single-slot models are done after one pick.
    if (roles().length === 1 && !props.media.clips.length && !props.media.sounds.length)
      props.close();
  };
  const files = async (list: FileList | null) => {
    const wanted = [...(list ?? [])].filter((f) => f.type.startsWith(clip() ? "video/" : "image/"));
    if (!wanted.length) return;
    const items = (await upload.mutate(wanted)) ?? [];
    set([...refs(), ...items.map((m) => m.id)].slice(0, Math.max(roles().length, refs().length)));
  };
  const kinds = () => [
    { value: "references" as const, label: "Pictures" },
    ...(props.media.clips.length ? [{ value: "clips" as const, label: "Clips" }] : []),
    ...(props.media.sounds.length ? [{ value: "sounds" as const, label: "Sounds" }] : []),
  ];

  return (
    <Show when={props.roles.length || kinds().length > 1} fallback={<Takers close={props.close} />}>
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
        <Show when={kinds().length > 1}>
          <Segmented<ReferenceField>
            label="Reference Type"
            value={field()}
            onChange={(t) => (setTarget(t), setReplacing(null))}
            options={kinds()}
          />
        </Show>
        <Slots
          field={field()}
          roles={roles()}
          replacing={replacing()}
          onReplace={setReplacing}
          onPreview={setPreview}
        />
        <Show when={refs().length > roles().length}>
          <div class="rounded-md bg-danger/10 p-3 text-xs">
            <p class="mb-2 text-danger">
              {current()?.name} uses {roles().length}. Remove the rest to generate.
            </p>
            <div class="flex flex-wrap gap-2">
              <For each={refs().slice(roles().length)}>
                {(id) => (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => set(refs().filter((r) => r !== id))}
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
            All slots are filled. Tap an item to remove it, or use a slot's Replace.
          </p>
        </Show>
        <Show when={replacing() !== null}>
          <p class="text-xs text-muted">
            Pick the {clip() ? "video" : "picture"} for slot {replacing()! + 1}.
          </p>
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
        <Show when={tab() === "gallery" && !clip()}>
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
                ? { origin: "upload", kind: clip() ? "video" : undefined, q: q() || undefined }
                : {
                    ...filters(),
                    kind: clip() ? "video" : filters().kind,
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
                  accept={clip() ? "video/*" : "image/*"}
                  multiple
                  class="sr-only"
                  onChange={(e) => files(e.currentTarget.files)}
                />
              </label>
            }
          />
        </Loading>
        <p class="text-xs text-muted">
          {field() === "clips"
            ? "A clip sends its sound too, when it has any."
            : field() === "sounds"
              ? "A sound is a video's soundtrack."
              : "Upload, paste or drop images on the composer."}
        </p>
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
              <Show
                when={clip()}
                fallback={
                  <img
                    src={fileUrl({ id: id() })}
                    alt="Reference preview"
                    class="max-h-[70vh] w-full rounded-md object-contain"
                  />
                }
              >
                <video
                  src={fileUrl({ id: id() })}
                  controls
                  aria-label="Reference preview"
                  class="max-h-[70vh] w-full rounded-md object-contain"
                />
              </Show>
            )}
          </Show>
        </div>
      </Modal>
    </Show>
  );
}
