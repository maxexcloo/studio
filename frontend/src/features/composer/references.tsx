import { ImagePlus } from "lucide";
import {
  createMemo,
  createSignal,
  flush,
  For,
  Loading,
  Show,
  untrack,
  type Signal,
} from "solid-js";

import { thumbUrl } from "../../api/media";
import type { HttpapiUploadResult, StoreMedia } from "../../api/types.gen";
import { createSearch } from "../../lib/search";
import { undoable } from "../../lib/undo";
import { uploadSent, useUploadReferences } from "../../queries/composer";
import { LoadingState } from "../../ui/empty";
import { ErrorMessage } from "../../ui/error-message";
import { Icon } from "../../ui/icon";
import { PickerChip } from "../../ui/picker-chip";
import { Progress } from "../../ui/progress";
import { Segmented } from "../../ui/segmented";
import { TabList } from "../../ui/tabs";
import {
  addItemReference,
  composer,
  draft,
  referenceFailed,
  referenceOf,
  updateDraft,
  type ReferenceField,
} from "./draft";
import { ChosenHeading, PickerColumns, PickerSwitch, SCROLLS } from "./picker";
import { clipSlots, slots, takesBoth, type VideoMode } from "./profile";
import { fresh, listOf, type PickerFilter, PickerBar } from "./reference-filters";
import { Grid } from "./reference-grid";
import { ReferencePreview } from "./reference-preview";
import { placed, Slots, withoutAt } from "./reference-slots";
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
 * role. Shown only where the model takes references; others stay in the draft, unused, for a model
 * that does.
 */
export function ReferencesChip() {
  const { current } = useCurrent();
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
  const caps = () => current()?.caps ?? { kind: composer.kind };
  const roles = () => slots(caps(), draft().videoMode);
  const media = () => clipSlots(caps(), draft().videoMode);
  const takes = () => !!roles().length || Object.values(media()).some((m) => m.length);
  const refs = () =>
    [
      ...draft().references.slice(0, roles().length),
      ...(["pictures", "clips", "sounds", "song"] as const).flatMap((k) =>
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
  clips: { label: "Clips", want: "video", note: "A clip sends its sound too, when it has any." },
  sounds: { label: "Sounds", want: "video", note: "A sound is a video's soundtrack." },
  song: {
    label: "Songs",
    want: "audio",
    note: "The song plays as the video's soundtrack, from its start.",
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
  // The same signals for the chip's life, so reading them once loses nothing.
  const {
    search: [typed, q, setQ],
    filters: [filters, setFilters],
    target: [target, setTarget],
    tops,
  } = untrack(() => props.browse);
  const [replacing, setReplacing] = createSignal<number | null>(null);
  const [preview, setPreview] = createSignal<{ id: number; kind: "image" | "video" | "audio" }>();
  // Frames/image references, video reference pictures, clips, sounds, or song.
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
  const want = () => FIELDS[field()].want;
  const label = () => (field() === "references" && video() ? "Frames" : FIELDS[field()].label);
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
  const pick = async (items: StoreMedia[], add: boolean) => {
    const at = replacing();
    if (at !== null) {
      const m = items[0]!;
      if (clip() && m.kind !== want()) return;
      const id = clip() ? m.id : await referenceOf(m);
      set(refs().map((r, i) => (i === at ? id : r)));
      setReplacing(null);
      return props.onAdding(false);
    }
    if (!add) {
      for (const m of items)
        if (refs().includes(m.id)) set(withoutAt(refs(), roles(), refs().indexOf(m.id)));
      return;
    }
    for (const m of items) {
      if (full()) break;
      if (refs().includes(m.id) || (clip() && m.kind !== want())) continue;
      if (clip()) set([...refs(), m.id]);
      else if (field() === "pictures") set([...refs(), await referenceOf(m)]);
      else await addItemReference(m);
      flush();
    }
    settle();
  };
  // The files the last upload refused, each with why.
  const [refused, setRefused] = createSignal<HttpapiUploadResult[]>([]);
  // Uploads go to the tab shown, into the slot being replaced or the next free ones; files dropped
  // on a slot go to it.
  const files = async (list: Iterable<File>, to = field(), at = replacing()) => {
    const kind = FIELDS[to].want;
    // A file without a type is sent too, for Studio to tell what it is.
    const wanted = [...list].filter((f) => !f.type || f.type.startsWith(`${kind}/`));
    if (!wanted.length) return;
    const results = (await upload.mutate(wanted)) ?? [];
    setRefused(results.filter((r) => r.error));
    const ids = results.flatMap((r) => (r.media?.kind === kind ? [r.media.id] : []));
    if (!ids.length) return;
    const held = draft()[to];
    const next = at === null ? held : placed(held, rolesOf(to), at, ids.shift()!);
    updateDraft({
      [to]: [...next, ...ids].slice(0, Math.max(rolesOf(to).length, held.length)),
    });
    if (at !== null && at === replacing()) setReplacing(null);
  };
  const sent = (list: Iterable<File>, at?: [ReferenceField, number]) =>
    void (at ? files(list, ...at) : files(list)).catch(() => {});
  // A deleted upload leaves every slot it filled.
  const forget = (id: number) => {
    for (const f of Object.keys(FIELDS) as ReferenceField[]) {
      let list = draft()[f];
      while (list.includes(id)) list = withoutAt(list, rolesOf(f), list.indexOf(id));
      if (list !== draft()[f]) updateDraft({ [f]: list });
    }
  };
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
              <TabList<ReferenceField>
                label="Reference Type"
                class="shrink-0 select-none"
                value={field()}
                onChange={(t) => (setTarget(t), setReplacing(null))}
                options={kinds()}
              />
            </Show>
            <PickerBar
              q={typed()}
              onSearch={setQ}
              filters={filters()}
              onFilters={setFilters}
              types={!clip()}
              accept={`${want()}/*`}
              uploading={upload.isPending}
              onFiles={sent}
            />
            <Show when={upload.isPending}>
              <Progress value={uploadSent()} label="Uploading" class="shrink-0" />
            </Show>
            <For each={refused()} keyed={false}>
              {(r) => (
                <ErrorMessage class="shrink-0 truncate">
                  {r().name}: {r().error}
                </ErrorMessage>
              )}
            </For>
            <Show when={replacing() !== null}>
              <p class="text-xs text-muted">
                Pick the {want() === "image" ? "picture" : want()} for slot {replacing()! + 1}.
              </p>
            </Show>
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
                        onPreview={(m) =>
                          setPreview({ id: m.id, kind: m.kind as "image" | "video" | "audio" })
                        }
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
                      onAdd={() => {
                        setTarget(k().value);
                        setReplacing(null);
                        props.onAdding(true);
                      }}
                      onPreview={(id) => setPreview({ id, kind: FIELDS[k().value].want })}
                      onFiles={(list, at) => sent(list, [k().value, at])}
                    />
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
      <ReferencePreview
        id={preview()?.id ?? null}
        kind={preview()?.kind ?? "image"}
        onClose={() => setPreview(undefined)}
        onDeleted={forget}
      />
    </>
  );
}
