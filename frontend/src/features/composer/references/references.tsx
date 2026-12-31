import { ImagePlus } from "lucide";
import {
  createMemo,
  createSignal,
  flush,
  For,
  Loading,
  Show,
  snapshot,
  untrack,
  type Signal,
} from "solid-js";

import { thumbUrl } from "../../../api/media";
import type { HttpapiUploadResult, StoreMedia } from "../../../api/types.gen";
import { ReferencePreview } from "../../../app/pages/slots";
import { createSearch } from "../../../lib/lists/search";
import { useUploadReferences } from "../../../queries/jobs/references";
import { Button } from "../../../ui/buttons/button";
import { Segmented } from "../../../ui/buttons/segmented";
import { Stepper } from "../../../ui/fields/stepper";
import { TextArea } from "../../../ui/fields/text-field";
import { LoadingState } from "../../../ui/marks/empty";
import { ErrorMessage } from "../../../ui/marks/error-message";
import { Icon } from "../../../ui/marks/icon";
import { PickerChip } from "../../../ui/pickers/picker-chip";
import {
  ChosenHeading,
  PickerColumns,
  PickerSwitch,
  SCROLLS,
} from "../../../ui/pickers/picker-columns";
import { clipSlots, lengths, slots, takesBoth, type VideoMode } from "../../models/profile";
import { useCurrent, useTakesReferences } from "../draft/current";
import {
  addItemReference,
  addVoices,
  composer,
  draft,
  referenceFailed,
  referenceOf,
  saidBy,
  updateDraft,
  type ReferenceField,
} from "../draft/draft";
import { useSavedVoices } from "../voices/queries";
import { openVoice } from "../voices/voice";
import {
  fresh,
  listOf,
  type PickerFilter,
  PickerBar,
  PICTURE_TYPES,
  SONG_TYPES,
  typeOf,
} from "./reference-filters";
import { Grid } from "./reference-grid";
import { forgetReference, placed, Slots, withoutAt } from "./reference-slots";

/** Empties every slot and returns what puts them back. */
function clearReferences() {
  const { references, pictures, clips, muted, sounds, song, voices, transcripts, mask } =
    snapshot(draft());
  updateDraft({ references: [], pictures: [], clips: [], sounds: [], song: [], voices: [] });
  return () =>
    updateDraft({
      references,
      pictures,
      clips,
      muted,
      sounds,
      song,
      voices,
      transcripts,
      mask,
    });
}

type Media = ReturnType<typeof clipSlots>;

/**
 * The References chip: the gallery and uploads to choose from beside the model's numbered slots by
 * role. Shown only where the model takes references; others stay in the draft, unused, for a model
 * that does.
 */
export function ReferencesChip() {
  const { editor } = useCurrent();
  // A phone's sheet shows the slots or the choices.
  const [adding, setAdding] = createSignal(false, { ownedWrite: true });
  // What the picker browses outlives its popup, so reopening it keeps the tab, search, filters and
  // each list's place.
  const [filters, setFilters] = createSignal<PickerFilter>(fresh);
  const [target, setTarget] = createSignal<ReferenceField>("references");
  const browse: Browse = {
    search: createSearch(),
    filters: [filters, setFilters],
    target: [target, setTarget],
    tops: new Map(),
  };
  const caps = () => editor()?.caps ?? { kind: composer.kind };
  const roles = () => slots(caps(), draft().videoMode);
  const media = () => clipSlots(caps(), draft().videoMode);
  const takes = useTakesReferences();
  const refs = () =>
    [
      ...draft().references.slice(0, roles().length),
      ...(["pictures", "clips", "sounds", "song", "voices"] as const).flatMap((k) =>
        draft()[k].slice(0, media()[k].length),
      ),
    ].filter(Boolean);
  return (
    <Show when={takes()}>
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
        wide
        actions={
          <PickerSwitch
            adding={adding()}
            onChange={setAdding}
            noun="References"
            title="Slots"
            count={refs().length}
          />
        }
      >
        {(close) => {
          setAdding(untrack(() => !refs().length));
          return (
            <Picker
              browse={browse}
              roles={roles()}
              media={media()}
              count={refs().length}
              adding={adding()}
              onAdding={setAdding}
              close={close}
            />
          );
        }}
      </PickerChip>
    </Show>
  );
}

/** What each kind of reference is called, its slots' note and what it takes. */
export const FIELDS = {
  references: { label: "Pictures", want: "image", note: "" },
  pictures: { label: "References", want: "image", note: "" },
  clips: { label: "Clips", want: "video", note: "A clip sends its sound too, unless muted." },
  sounds: { label: "Sounds", want: "video", note: "A sound is a video's soundtrack." },
  song: {
    label: "Songs",
    want: "audio",
    note: "The song plays as the video's soundtrack.",
  },
  voices: {
    label: "Voices",
    want: "audio",
    note: "The voice heard here speaks, in place of one chosen by name.",
  },
} as const;

type Browse = {
  search: ReturnType<typeof createSearch>;
  filters: Signal<PickerFilter>;
  target: Signal<ReferenceField>;
  /** How far each list was scrolled, by the kind and source it shows. */
  tops: Map<string, number>;
};

function Picker(props: {
  browse: Browse;
  roles: string[];
  media: Media;
  count: number;
  adding: boolean;
  onAdding: (adding: boolean) => void;
  close: () => void;
}) {
  const { current } = useCurrent();
  const upload = useUploadReferences();
  const { voices } = useSavedVoices();
  // The same signals for the chip's life, so reading them once loses nothing.
  const {
    search: [typed, q, setQ],
    filters: [filters, setFilters],
    target: [target, setTarget],
    tops,
  } = untrack(() => props.browse);
  const [replacing, setReplacing] = createSignal<number | null>(null);
  const [preview, setPreview] = createSignal<number | null>(null);
  // Frames/image references, video reference pictures, clips, sounds, song, or voices.
  const rolesOf = (f: ReferenceField) => (f === "references" ? props.roles : props.media[f]);
  const video = () => (current()?.caps.kind ?? composer.kind) === "video";
  const labelOf = (f: ReferenceField) =>
    f === "references" && video() ? "Frames" : f === "song" ? "Song" : FIELDS[f].label;
  const kinds = () =>
    (Object.keys(FIELDS) as ReferenceField[])
      .filter((f) => rolesOf(f).length)
      .map((f) => ({
        value: f,
        label: labelOf(f),
        count: `${draft()[f].filter(Boolean).length} / ${rolesOf(f).length}`,
      }));
  const field = (): ReferenceField =>
    kinds().some((k) => k.value === target()) ? target() : (kinds()[0]?.value ?? "references");
  const clip = () => field() !== "references" && field() !== "pictures";
  // A song is audio, or a video for its sound, whichever Type shows.
  const want = () => (field() === "song" ? typeOf(filters(), SONG_TYPES) : FIELDS[field()].want);
  // The frame rate a song's start is counted at, and the last whole second it can start on.
  const songLength = () => {
    const caps = current()?.caps,
      fps = caps?.length?.fps;
    return caps && fps && draft().song[0]
      ? { fps, last: Math.max(0, (draft().seconds || lengths(caps).choices.at(-1) || 1) - 1) }
      : undefined;
  };
  const takes = (f: ReferenceField, kind: string) =>
    kind === FIELDS[f].want || (f === "song" && kind === "video");
  const label = () => (field() === "references" && video() ? "Frames" : FIELDS[field()].label);
  const roles = () => rolesOf(field());
  const refs = () => draft()[field()];
  const filled = () => refs().filter(Boolean).length;
  const full = () => filled() >= roles().length && replacing() === null;
  // Once nothing is left to pick, a phone goes back to the slots; a model of one slot is done, but
  // for a voice whose words are still to be written.
  const settle = () => {
    if (filled() < roles().length) return;
    const unsaid = field() === "voices" && refs().some((id) => !draft().transcripts[id]?.trim());
    if (roles().length === 1 && kinds().length === 1 && !unsaid) props.close();
    else props.onAdding(false);
  };
  const pick = async (items: StoreMedia[], add: boolean) => {
    // Where they go, as a video's frame is waited for and another tab or output may be open by then.
    const { kind } = composer,
      to = field(),
      places = roles();
    const held = () => composer[kind][to];
    const put = (list: number[]) => updateDraft({ [to]: list }, kind);
    const at = replacing();
    if (at !== null) {
      const m = items[0]!;
      if (clip() && !takes(to, m.kind)) return;
      const id = clip() ? m.id : await referenceOf(m);
      const list = placed(held(), places, at, id);
      if (to === "voices") updateDraft({ voices: list, transcripts: saidBy([m]) }, kind);
      else put(list);
      if (at === replacing()) setReplacing(null);
      return props.onAdding(false);
    }
    if (!add) {
      for (const m of items)
        if (held().includes(m.id)) put(withoutAt(held(), places, held().indexOf(m.id)));
      return;
    }
    const clips = clip();
    for (const m of items) {
      if (held().filter(Boolean).length >= places.length) break;
      if (held().includes(m.id) || (clips && !takes(to, m.kind))) continue;
      if (to === "voices") addVoices([m]);
      else if (clips) put([...held(), m.id]);
      else if (to === "pictures") {
        const id = await referenceOf(m);
        put([...held(), id]);
      } else await addItemReference(m, undefined, kind);
      flush();
    }
    if (composer.kind === kind && field() === to) settle();
  };
  // The files the last upload refused, each with why.
  const [refused, setRefused] = createSignal<HttpapiUploadResult[]>([]);
  // Uploads go to the tab shown, into the slot being replaced or the next free ones; files dropped
  // on a slot go to it.
  const files = async (list: Iterable<File>, to = field(), at = replacing()) => {
    // A file without a type is sent too, for Studio to tell what it is.
    const wanted = [...list].filter((f) => !f.type || takes(to, f.type.split("/")[0]!));
    if (!wanted.length) return;
    const { kind } = composer,
      places = rolesOf(to);
    const results = (await upload.mutate(wanted)) ?? [];
    setRefused(results.filter((r) => r.error));
    const added = results.flatMap((r) => (r.media && takes(to, r.media.kind) ? [r.media] : []));
    const ids = added.map((m) => m.id);
    if (!ids.length) return;
    const held = composer[kind][to];
    const next = at === null ? held : placed(held, places, at, ids.shift()!);
    updateDraft(
      {
        [to]: [...next, ...ids].slice(0, Math.max(places.length, held.length)),
        ...(to === "voices" && { transcripts: saidBy(added) }),
      },
      kind,
    );
    if (at !== null && at === replacing()) setReplacing(null);
  };
  const sent = (list: Iterable<File>, at?: [ReferenceField, number]) =>
    void (at ? files(list, ...at) : files(list)).catch(() => {});
  const forget = (id: number) => forgetReference(id, rolesOf);
  // Each list stays built once shown, hidden while another is, so switching back is instant; a
  // hidden one keeps the query it was last shown with.
  const shown = () => `${clip() ? want() : "picture"}:${filters().source}`;
  const built = createMemo<string[]>((was) =>
    was?.includes(shown()) ? was : [...(was ?? []), shown()],
  );
  return (
    <>
      <PickerColumns
        adding={props.adding}
        onFiles={sent}
        choices={
          <>
            <Show when={kinds().length > 1}>
              <Segmented<ReferenceField>
                label="Reference Type"
                class="w-full shrink-0 select-none"
                value={field()}
                onChange={(t) => (setTarget(t), setReplacing(null))}
                options={kinds().map((k) => ({
                  value: k.value,
                  label: (
                    <>
                      {k.label}
                      <span class="text-xs text-muted tabular-nums">{k.count}</span>
                    </>
                  ),
                }))}
              />
            </Show>
            <PickerBar
              noun="References"
              q={typed()}
              onSearch={setQ}
              filters={filters()}
              onFilters={setFilters}
              types={clip() ? (field() === "song" ? SONG_TYPES : undefined) : PICTURE_TYPES}
              only={clip() ? want() : undefined}
              accept={field() === "song" ? "audio/*,video/*" : `${want()}/*`}
              uploading={upload.isPending}
              onFiles={sent}
            />
            <For each={refused()} keyed={false}>
              {(r) => (
                <ErrorMessage class="shrink-0 truncate">
                  {r().name}: {r().error}
                </ErrorMessage>
              )}
            </For>
            <For each={built()} keyed={(k) => k}>
              {(key) => {
                const on = () => key() === shown();
                const filter = createMemo<ReturnType<typeof listOf>>((was) => {
                  const [kind] = key().split(":");
                  return on() || !was
                    ? listOf(filters(), q(), kind === "picture" ? undefined : kind)
                    : was;
                });
                return (
                  <div class={["min-h-0 flex-col md:flex-1", on() ? "flex" : "hidden"]}>
                    <Loading fallback={<LoadingState label={`Loading ${label()}`} />}>
                      <Grid
                        label={on() ? label() : key()}
                        filter={filter()}
                        picked={on() ? refs() : []}
                        numbered={roles().length > 1}
                        full={on() && full()}
                        top={tops.get(key())}
                        onTop={(top) => tops.set(key(), top)}
                        onPick={(items, add) => void pick(items, add).catch(referenceFailed)}
                        onPreview={(m) => setPreview(m.id)}
                      />
                    </Loading>
                  </div>
                );
              }}
            </For>
          </>
        }
        chosen={
          <>
            <ChosenHeading
              title="Slots"
              count={props.count}
              most={kinds().reduce((sum, k) => sum + rolesOf(k.value).length, 0)}
              empty={!props.count}
              onClear={() => (setReplacing(null), clearReferences())}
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
                      onPreview={setPreview}
                      onFiles={(list, at) => sent(list, [k().value, at])}
                    />
                    <Show when={k().value === "song" ? songLength() : undefined}>
                      {(length) => (
                        <Stepper
                          label="Song Starts At"
                          format={{ style: "unit", unit: "second", unitDisplay: "narrow" }}
                          value={Math.round((draft().guideFrame ?? 0) / length().fps)}
                          min={0}
                          max={length().last}
                          onChange={(s) =>
                            updateDraft({ guideFrame: Math.round(s * length().fps) })
                          }
                        />
                      )}
                    </Show>
                    <Show when={k().value === "voices"}>
                      <For each={draft().voices.slice(0, rolesOf("voices").length)} keyed>
                        {(id, i) => (
                          <div class="space-y-2">
                            <TextArea
                              label={`${rolesOf("voices")[i()]} Transcript`}
                              value={draft().transcripts[id] ?? ""}
                              onChange={(text) =>
                                updateDraft({ transcripts: { ...draft().transcripts, [id]: text } })
                              }
                              placeholder="What it says, word for word…"
                            />
                            <Show when={!voices().some((v) => v.media === id)}>
                              <Button
                                size="sm"
                                variant="secondary"
                                onClick={() => {
                                  const transcript = draft().transcripts[id] ?? "";
                                  props.close();
                                  openVoice({ media: id, transcript });
                                }}
                              >
                                Save Voice…
                              </Button>
                            </Show>
                          </div>
                        )}
                      </For>
                    </Show>
                    <Show when={FIELDS[k().value].note}>
                      {(note) => <p class="text-xs text-muted">{note()}</p>}
                    </Show>
                  </section>
                )}
              </For>
            </div>
          </>
        }
      />
      <ReferencePreview id={preview()} onClose={() => setPreview(null)} onDeleted={forget} />
    </>
  );
}
