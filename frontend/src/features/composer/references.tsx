import { ImagePlus, Upload } from "lucide";
import { createMemo, createSignal, flush, For, Loading, Show, untrack } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { StoreMedia } from "../../api/types.gen";
import { createSearch } from "../../lib/search";
import { undoable } from "../../lib/undo";
import { desktop } from "../../lib/viewport";
import { useUploadReferences } from "../../queries/composer";
import { Button } from "../../ui/button";
import { LoadingState, Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { PickerChip } from "../../ui/picker-chip";
import { Segmented } from "../../ui/segmented";
import {
  addItemReference,
  composer,
  draft,
  referenceOf,
  updateDraft,
  type ReferenceField,
} from "./draft";
import { ChosenHeading, PickerColumns, PickerSwitch, SCROLLS } from "./picker";
import { clipSlots, slots, takesBoth, type VideoMode } from "./profile";
import { fresh, type PickerFilter, type PickerTab, PickerBar } from "./reference-filters";
import { Grid } from "./reference-grid";
import { ReferencePreview } from "./reference-preview";
import { Slots, withoutAt } from "./reference-slots";
import { useCurrent } from "./submit";

/** Empties every slot, with Undo. */
function clearReferences() {
  const { references, pictures, clips, sounds, song, mask } = draft();
  updateDraft({ references: [], pictures: [], clips: [], sounds: [], song: [] });
  undoable("References cleared", () =>
    updateDraft({ references, pictures, clips, sounds, song, mask }),
  );
}

type Media = { pictures: string[]; clips: string[]; sounds: string[]; song: string[] };

/**
 * The References chip: the gallery and uploads to choose from beside the model's numbered slots by
 * role. Shown where the model takes references, or the draft still holds some to clear.
 */
export function ReferencesChip() {
  const { current } = useCurrent();
  // A phone's sheet shows the slots or the choices.
  const [adding, setAdding] = createSignal(false, { ownedWrite: true });
  const caps = () => current()?.caps ?? { kind: composer.kind };
  const roles = () => slots(caps(), draft().videoMode);
  const media = () => clipSlots(caps(), draft().videoMode);
  const takes = () => !!roles().length || Object.values(media()).some((m) => m.length);
  const refs = () =>
    [
      ...draft().references,
      ...draft().pictures,
      ...draft().clips,
      ...draft().sounds,
      ...draft().song,
    ].filter(Boolean);
  return (
    <Show when={takes() || refs().length}>
      <PickerChip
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
        wide={takes()}
        actions={
          <Show when={takes()}>
            <PickerSwitch
              adding={adding()}
              onChange={setAdding}
              noun="References"
              title="Slots"
              count={refs().length}
            />
          </Show>
        }
      >
        {(close) => {
          setAdding(untrack(() => !refs().length));
          return (
            <Show
              when={takes()}
              fallback={
                <div class="flex items-center justify-between gap-3">
                  <p class="text-sm text-muted">Clear these to generate with {current()?.name}.</p>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => (clearReferences(), close())}
                  >
                    Clear
                  </Button>
                </div>
              }
            >
              <Picker
                roles={roles()}
                media={media()}
                count={refs().length}
                adding={adding()}
                onAdding={setAdding}
                close={close}
              />
            </Show>
          );
        }}
      </PickerChip>
    </Show>
  );
}

function Picker(props: {
  roles: string[];
  media: Media;
  count: number;
  adding: boolean;
  onAdding: (adding: boolean) => void;
  close: () => void;
}) {
  const { current } = useCurrent();
  const upload = useUploadReferences();
  const [tab, setTab] = createSignal<PickerTab>("gallery");
  const [typed, q, setQ] = createSearch();
  const [filters, setFilters] = createSignal<PickerFilter>(fresh);
  const [replacing, setReplacing] = createSignal<number | null>(null);
  const [preview, setPreview] = createSignal<{ id: number; kind: "image" | "video" | "audio" }>();
  const [target, setTarget] = createSignal<ReferenceField>("references");
  // Frames/image references, video reference pictures, clips, sounds, or song.
  const rolesOf = (f: ReferenceField) => (f === "references" ? props.roles : props.media[f]);
  const video = () => (current()?.caps.kind ?? composer.kind) === "video";
  const kinds = () =>
    (
      [
        { value: "references", label: video() ? "Frames" : "Pictures" },
        { value: "pictures", label: "References" },
        { value: "clips", label: "Clips" },
        { value: "sounds", label: "Sounds" },
        { value: "song", label: "Song" },
      ] as const
    ).filter((k) => rolesOf(k.value).length);
  const field = (): ReferenceField =>
    kinds().some((k) => k.value === target()) ? target() : (kinds()[0]?.value ?? "references");
  const clip = () => field() !== "references" && field() !== "pictures";
  const label = () =>
    ({
      references: video() ? "Frames" : "Pictures",
      pictures: "References",
      clips: "Clips",
      sounds: "Sounds",
      song: "Songs",
    })[field()];
  const wants = (f: ReferenceField) =>
    f === "song" ? "audio" : f === "references" || f === "pictures" ? "image" : "video";
  const want = () => wants(field());
  const roles = () => rolesOf(field());
  const refs = () => draft()[field()];
  const set = (list: number[]) => updateDraft({ [field()]: list });
  const filled = () => refs().filter(Boolean).length;
  const full = () => filled() >= roles().length && replacing() === null;
  // Once nothing is left to pick, a phone goes back to the slots; a model of one slot is done.
  const settle = () => {
    if (filled() < roles().length) return;
    if (roles().length === 1 && kinds().length === 1) props.close();
    else props.onAdding(false);
  };
  const pick = async (m: StoreMedia) => {
    if (clip() && m.kind !== want()) return;
    const at = replacing();
    if (at !== null) {
      const id = clip() ? m.id : await referenceOf(m);
      set(refs().map((r, i) => (i === at ? id : r)));
      setReplacing(null);
      return props.onAdding(false);
    }
    if (refs().includes(m.id)) return set(withoutAt(refs(), roles(), refs().indexOf(m.id)));
    if (full()) return;
    if (clip()) set([...refs(), m.id]);
    else if (field() === "pictures") set([...refs(), await referenceOf(m)]);
    else await addItemReference(m);
    flush();
    settle();
  };
  const files = async (list: FileList | null) => {
    const wanted = [...(list ?? [])].filter((f) => f.type.startsWith(`${want()}/`));
    if (!wanted.length) return;
    const items = (await upload.mutate(wanted)) ?? [];
    set([...refs(), ...items.map((m) => m.id)].slice(0, Math.max(roles().length, refs().length)));
  };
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
    <>
      <PickerColumns
        adding={props.adding}
        choices={
          <>
            <PickerBar
              tab={tab()}
              onTab={setTab}
              q={typed()}
              onSearch={setQ}
              filters={clip() ? undefined : filters()}
              onFilters={setFilters}
            />
            <Show when={kinds().length > 1}>
              <Segmented<ReferenceField>
                label="Reference Type"
                class="w-full"
                value={field()}
                onChange={(t) => (setTarget(t), setReplacing(null))}
                options={kinds()}
              />
            </Show>
            <Show when={full() || replacing() !== null}>
              <p class="text-xs text-muted">
                {full()
                  ? "All slots are filled. Tap an item to remove it, or use a slot's Replace."
                  : `Pick the ${want() === "image" ? "picture" : want()} for slot ${replacing()! + 1}.`}
              </p>
            </Show>
            <Loading fallback={<LoadingState label={`Loading ${label()}`} />}>
              <Grid
                label={label()}
                filter={gridFilter()}
                picked={refs()}
                onPick={pick}
                onPreview={(id) => setPreview({ id, kind: want() })}
                upload={
                  tab() === "uploads" && (
                    <label class="grid aspect-square cursor-pointer place-items-center rounded-md border border-dashed border-border text-center text-xs text-muted hover:bg-default">
                      <span class="flex flex-col items-center gap-1 px-1">
                        <Show
                          when={upload.isPending}
                          fallback={<Icon of={Upload} class="size-5" />}
                        >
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
                  )
                }
              />
            </Loading>
          </>
        }
        chosen={
          <>
            <ChosenHeading
              title="Slots"
              count={props.count}
              most={kinds().reduce((sum, k) => sum + rolesOf(k.value).length, 0)}
              empty={!props.count}
              onClear={() => (clearReferences(), setReplacing(null))}
            />
            <div class={["space-y-4", SCROLLS]}>
              <Show when={takesBoth(current()?.caps ?? { kind: "video" })}>
                <Segmented<VideoMode>
                  label="Video Inputs"
                  class="w-full"
                  value={draft().videoMode}
                  onChange={(videoMode) => updateDraft({ videoMode })}
                  options={[
                    { value: "frames", label: "Frames" },
                    { value: "references", label: "References" },
                  ]}
                />
              </Show>
              <For each={kinds()} keyed={(k) => k.value}>
                {(k) => (
                  <section aria-label={`${k().label} Slots`} class="space-y-2">
                    <Slots
                      field={k().value}
                      roles={rolesOf(k().value)}
                      replacing={k().value === field() ? replacing() : null}
                      onReplace={(at) => {
                        setTarget(k().value);
                        setReplacing(at);
                        props.onAdding(true);
                      }}
                      onAdd={
                        desktop()
                          ? undefined
                          : () => {
                              setTarget(k().value);
                              setReplacing(null);
                              props.onAdding(true);
                            }
                      }
                      onPreview={(id) => setPreview({ id, kind: wants(k().value) })}
                    />
                    <Extra field={k().value} most={rolesOf(k().value).length} />
                    <Show when={k().value !== "references" && k().value !== "pictures"}>
                      <p class="text-xs text-muted">
                        {
                          {
                            clips: "A clip sends its sound too, when it has any.",
                            sounds: "A sound is a video's soundtrack.",
                            song: "The song plays as the video's soundtrack, from its start.",
                          }[k().value as Exclude<keyof Media, "pictures">]
                        }
                      </p>
                    </Show>
                  </section>
                )}
              </For>
            </div>
          </>
        }
      />
      <ReferencePreview
        id={preview()?.id ?? null}
        kind={preview()?.kind ?? "image"}
        onClose={() => setPreview(undefined)}
      />
    </>
  );
}

/** The references past the model's slots, to remove before it can run. */
function Extra(props: { field: ReferenceField; most: number }) {
  const { current } = useCurrent();
  const refs = () => draft()[props.field];
  return (
    <Show when={refs().length > props.most}>
      <div class="rounded-md bg-danger/10 p-3 text-xs">
        <p class="mb-2 text-danger">
          {current()?.name} uses {props.most}. Remove the rest to generate.
        </p>
        <div class="flex flex-wrap gap-2">
          <For each={refs().slice(props.most)} keyed={(id) => id}>
            {(id) => (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => updateDraft({ [props.field]: refs().filter((r) => r !== id()) })}
              >
                <img src={thumbUrl({ id: id() })} alt="" class="size-5 rounded-xs object-cover" />
                Remove
              </Button>
            )}
          </For>
        </div>
      </div>
    </Show>
  );
}
