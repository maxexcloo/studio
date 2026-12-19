import { ImagePlus, Search, Upload } from "lucide";
import { createMemo, createSignal, For, Loading, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { StoreMedia } from "../../api/types.gen";
import { useFirstFrame } from "../../lib/reveal";
import { undoable } from "../../lib/undo";
import { useUploadReferences } from "../../queries/composer";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Segmented } from "../../ui/segmented";
import { TabList } from "../../ui/tabs";
import { TextField } from "../../ui/text-field";
import { Chip } from "./chip";
import {
  addItemReference,
  composer,
  draft,
  referenceOf,
  updateDraft,
  type ReferenceField,
} from "./draft";
import { ModelTakers } from "./model-chip";
import { clipSlots, slots, takesBoth, type VideoMode } from "./profile";
import { fresh, ReferenceFilters, type PickerFilter } from "./reference-filters";
import { Grid } from "./reference-grid";
import { ReferencePreview } from "./reference-preview";
import { Slots, withoutAt } from "./reference-slots";
import { useCurrent } from "./submit";

type Media = { clips: string[]; sounds: string[]; song: string[] };
const takesReferences = (p: { caps: Parameters<typeof slots>[0] }) => !!slots(p.caps).length;

/** The References chip: numbered slots by role, unused references, and a picker of the gallery and uploads. */
export function ReferencesChip() {
  const { current } = useCurrent();
  const caps = () => current()?.caps ?? { kind: composer.kind };
  const roles = () => slots(caps(), draft().videoMode);
  const refs = () =>
    [...draft().references, ...draft().clips, ...draft().sounds, ...draft().song].filter(Boolean);
  return (
    <Chip
      label="References"
      panel
      active={!!refs().length}
      icon={
        <Show when={refs().length} fallback={<Icon of={ImagePlus} />}>
          <span class="flex -space-x-2">
            <For each={refs().slice(0, 3)} keyed={(id) => id}>
              {(id) => (
                <img
                  src={thumbUrl({ id: id() })}
                  alt=""
                  class="size-5 rounded-xs object-cover ring-2 ring-default"
                />
              )}
            </For>
          </span>
        </Show>
      }
      text={refs().length ? `References · ${refs().length}` : "References"}
      wide
      footer={
        <Button
          variant="ghost"
          class="ml-auto"
          disabled={!refs().length}
          onClick={() => {
            const { references, clips, sounds, song, mask } = draft();
            updateDraft({ references: [], clips: [], sounds: [], song: [] });
            undoable("References cleared", () =>
              updateDraft({ references, clips, sounds, song, mask }),
            );
          }}
        >
          Clear
        </Button>
      }
    >
      {(close) => (
        <Picker roles={roles()} media={clipSlots(caps(), draft().videoMode)} close={close} />
      )}
    </Chip>
  );
}

function Picker(props: { roles: string[]; media: Media; close: () => void }) {
  const { current } = useCurrent();
  const upload = useUploadReferences();
  const framed = useFirstFrame();
  const [tab, setTab] = createSignal<"gallery" | "uploads">("gallery");
  const [q, setQ] = createSignal("");
  const [filters, setFilters] = createSignal<PickerFilter>(fresh);
  const [replacing, setReplacing] = createSignal<number | null>(null);
  const [preview, setPreview] = createSignal<number | null>(null);
  const [target, setTarget] = createSignal<ReferenceField>("references");
  // Pictures, the clips or sounds the model takes, which are gallery videos as they are, or its song.
  const field = () => {
    const t = target();
    return t !== "references" && props.media[t].length ? t : "references";
  };
  const clip = () => field() !== "references";
  const label = () =>
    ({ references: "Pictures", clips: "Clips", sounds: "Sounds", song: "Songs" })[field()];
  const want = () => (field() === "song" ? "audio" : clip() ? "video" : "image");
  const roles = () => (clip() ? props.media[field() as keyof Media] : props.roles);
  const refs = () => draft()[field()];
  const set = (list: number[]) => updateDraft({ [field()]: list });
  const full = () => refs().filter(Boolean).length >= roles().length && replacing() === null;
  const pick = async (m: StoreMedia) => {
    if (clip() && m.kind !== want()) return;
    const at = replacing();
    if (at !== null) {
      const id = clip() ? m.id : await referenceOf(m);
      set(refs().map((r, i) => (i === at ? id : r)));
      setReplacing(null);
      return;
    }
    if (refs().includes(m.id)) return set(withoutAt(refs(), roles(), refs().indexOf(m.id)));
    if (full()) return;
    if (clip()) set([...refs(), m.id]);
    else await addItemReference(m);
    // Single-slot models are done after one pick.
    if (roles().length === 1 && kinds().length === 1) props.close();
  };
  const files = async (list: FileList | null) => {
    const wanted = [...(list ?? [])].filter((f) => f.type.startsWith(`${want()}/`));
    if (!wanted.length) return;
    const items = (await upload.mutate(wanted)) ?? [];
    set([...refs(), ...items.map((m) => m.id)].slice(0, Math.max(roles().length, refs().length)));
  };
  const kinds = () => [
    { value: "references" as const, label: "Pictures" },
    ...(props.media.clips.length ? [{ value: "clips" as const, label: "Clips" }] : []),
    ...(props.media.sounds.length ? [{ value: "sounds" as const, label: "Sounds" }] : []),
    ...(props.media.song.length ? [{ value: "song" as const, label: "Song" }] : []),
  ];
  const gridFilter = createMemo(() =>
    tab() === "uploads"
      ? { origin: "upload", kind: clip() ? want() : undefined, q: q() || undefined }
      : {
          ...filters(),
          kind: clip() ? want() : filters().kind,
          verdict: filters().verdict || undefined,
          q: q() || undefined,
        },
  );

  return (
    <Show
      when={props.roles.length || kinds().length > 1}
      fallback={<ModelTakers what="references" takes={takesReferences} close={props.close} />}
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
              <For each={refs().slice(roles().length)} keyed={(id) => id}>
                {(id) => (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => set(refs().filter((r) => r !== id()))}
                  >
                    <img
                      src={thumbUrl({ id: id() })}
                      alt=""
                      class="size-5 rounded-xs object-cover"
                    />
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
            Pick the {want() === "image" ? "picture" : want()} for slot {replacing()! + 1}.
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
          />
        </div>
        {/* Uploads keeps the filters' room and the grid its height, so changing source moves nothing. */}
        <Show when={!clip()}>
          <div class={tab() === "uploads" ? "invisible" : undefined} inert={tab() === "uploads"}>
            <Show when={framed()}>
              <ReferenceFilters value={filters()} onChange={setFilters} />
            </Show>
          </div>
        </Show>
        {/* In a short window the sheet scrolls the grid with its slots and filters, so pictures always show. */}
        <div class="h-155 [@media(max-height:32rem)]:h-auto">
          <Loading
            fallback={
              <p class="flex h-full items-center justify-center gap-2 py-6 text-sm text-muted">
                <Spinner />
                Loading {label().toLowerCase()}…
              </p>
            }
          >
            <Grid
              label={label()}
              filter={gridFilter()}
              picked={refs()}
              onPick={pick}
              onPreview={setPreview}
              class="h-full grid-cols-3 md:grid-cols-6"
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
                    accept={`${want()}/*`}
                    multiple
                    class="sr-only"
                    onChange={(e) => files(e.currentTarget.files)}
                  />
                </label>
              }
            />
          </Loading>
        </div>
        <Show when={field() !== "references"}>
          <p class="text-xs text-muted">
            {
              {
                clips: "A clip sends its sound too, when it has any.",
                sounds: "A sound is a video's soundtrack.",
                song: "The song plays as the video's soundtrack, from its start.",
              }[field() as keyof Media]
            }
          </p>
        </Show>
      </div>
      <ReferencePreview id={preview()} kind={want()} onClose={() => setPreview(null)} />
    </Show>
  );
}
