import { useNavigate } from "@solidjs/router";
// Turning the draft into a run: the request Studio takes, why Generate is blocked, and sending it.
import {
  createContext,
  createMemo,
  createSignal,
  flush,
  snapshot,
  untrack,
  useContext,
} from "solid-js";

import { firstReady, modelName } from "../../data/models";
import { checkJob, uploading, useCompareRun } from "../../queries/composer";
import { useSubmit } from "../../queries/jobs";
import { useLoraNames } from "../../queries/library";
import { type MediaModel, rereadModels, useMediaModels } from "../../queries/models";
import { useWorkDefaults } from "../../queries/settings";
import { toast } from "../../ui/toast";
import {
  editingPrompt,
  iterating,
  leaveModes,
  sendStep,
  varyingPrompt,
  writingStep,
} from "../iterate/trail";
import { useReviewFirst } from "../viewer/change";
import { compareProblem, loraMixes, maxVariants, variantCount } from "./compare";
import { chooseModel, composer, draft, revision, updateDraft, type Draft } from "./draft";
import { useEnhanceReview } from "./enhance";
import { clipReferences, clipSlots, lengths, slots, stateOf } from "./profile";
import { busy, previewed } from "./proposal";
import { request } from "./request";

/** The video length a run asks for: the draft's, else the defaults' when the model allows it, else the model's own (0). */
function useLength(current: () => MediaModel | undefined) {
  const standard = useStandardLength(current);
  return () => draft().seconds || standard();
}

/** The Studio default video length where the model allows it, else 0 for the model's own. */
export function useStandardLength(current: () => MediaModel | undefined) {
  const work = useWorkDefaults();
  return () => {
    const own = work.data?.videoSeconds ?? 0;
    return current() && lengths(current()!.caps).choices.includes(own) ? own : 0;
  };
}

/** How many images a run makes: the draft's, else the defaults', else one. */
export function useCount() {
  const work = useWorkDefaults();
  return () => draft().count || work.data?.imageCount || 1;
}

/** The models for the current output and the one the run uses. */
export function readCurrent() {
  const models = useMediaModels();
  const work = useWorkDefaults();
  const list = createMemo(() => models.list(composer.kind));
  // Studio's default model for the output; audio has none.
  const defaultModel = () =>
    ({ image: work.data?.imageModel, video: work.data?.videoModel, audio: undefined })[
      composer.kind
    ];
  // The model picked, else Studio's default for the output, else the first ready.
  const picked = createMemo(() => {
    const chosen = defaultModel();
    return (
      list().find((p) => p.id === draft().model) ??
      list().find((p) => p.id === chosen) ??
      firstReady(list())
    );
  });
  const current = picked;
  // The model asked for, by the draft or Studio's default, when Radiance has no such card to run.
  const missing = () => {
    const wanted = draft().model || defaultModel();
    return wanted && picked() && picked()!.id !== wanted ? wanted : "";
  };
  return { list, current, missing };
}

/** One reading of `readCurrent` for the whole composer, which its chips share. */
export const CurrentModel = createContext<ReturnType<typeof readCurrent> | null>(null);
export const useCurrent = () => useContext(CurrentModel) ?? readCurrent();

/** The prompt field's name and hint: audio's is the text spoken, or a song's lyrics. */
export function usePromptText() {
  const { current } = useCurrent();
  return () => {
    if (iterating() && varyingPrompt())
      return { label: "Prompt", placeholder: "What to vary? (e.g. outfits, lighting)…" };
    if (composer.kind === "image") return { label: "Prompt", placeholder: "Describe an image…" };
    if (composer.kind === "video") return { label: "Prompt", placeholder: "Describe a video…" };
    return current()?.caps.audioKind === "music"
      ? { label: "Lyrics", placeholder: "Write the words sung…" }
      : { label: "Text", placeholder: "Write the words spoken…" };
  };
}

/** Why Generate can't run, and the one action that resolves it where there is one. */
export type Blocker = { why: string; fix?: { label: string; apply: () => void } };

/** Why Generate can't run yet, most useful first. */
function blockers(
  d: Draft,
  p: MediaModel | undefined,
  all: MediaModel[],
  loras?: string[],
): Blocker[] {
  if (!p) return [{ why: "Loading models…" }];
  // A model that failed or is offline gives way to the first other one that isn't.
  const down = stateOf(p.state).blocked;
  const other = down && firstReady(all.filter((m) => m.id !== p.id && !stateOf(m.state).blocked));
  const unavailable = down && {
    why: `${p.name} ${down}`,
    fix: other ? { label: `Switch to ${other.name}`, apply: () => chooseModel(other) } : undefined,
  };
  if (p.caps.kind === "audio")
    return [
      !d.prompt.trim() && {
        why: p.caps.audioKind === "music" ? "Write the lyrics." : "Write the text to speak.",
      },
      p.caps.instructionsRequired &&
        !d.instructions?.trim() && { why: `${p.name} needs instructions.` },
      unavailable,
    ].filter((r): r is Blocker => !!r);
  const unusable =
    p.caps.loras && loras ? d.loras.filter((l) => l.enabled && !loras.includes(l.name)).length : 0;
  const taken = slots(p.caps, d.videoMode).length;
  const unused = d.references.length - taken;
  const clips = d.pictures.length + d.clips.length + d.sounds.length + d.song.length;
  const unusedClips = clips - clipReferences(d, p.caps).length;
  const plural = (n: number) => (n > 1 ? "s" : "");
  // A prompt being varied needs nothing typed: Studio then chooses what to vary.
  const varying = iterating() && varyingPrompt() && !d.compare;
  return [
    !d.prompt.trim() &&
      !varying &&
      !d.references.length &&
      !clips && { why: "Write a prompt or add a reference." },
    unused > 0 && {
      why: taken
        ? `Remove ${unused} reference${plural(unused)} ${p.name} can't use.`
        : `${p.name} doesn't take references.`,
      fix: {
        label: `Remove ${unused} Reference${plural(unused)}`,
        apply: () => updateDraft({ references: d.references.slice(0, taken) }),
      },
    },
    unusedClips > 0 && {
      why: `Remove ${unusedClips} reference, clip, sound or song${plural(unusedClips)} ${p.name} can't use here.`,
      fix: {
        label: `Remove ${unusedClips} Unused`,
        apply: () => {
          const fit = clipSlots(p.caps, d.videoMode);
          updateDraft({
            pictures: d.pictures.slice(0, fit.pictures.length),
            clips: d.clips.slice(0, fit.clips.length),
            sounds: d.sounds.slice(0, fit.sounds.length),
            song: d.song.slice(0, fit.song.length),
          });
        },
      },
    },
    unusable > 0 && {
      why: `Turn off ${unusable} LoRA${plural(unusable)} ${p.name} can't use.`,
      fix: {
        label: `Turn Off ${unusable > 1 ? `${unusable} LoRAs` : "LoRA"}`,
        apply: () =>
          updateDraft({
            loras: snapshot(d.loras).map((l) =>
              loras!.includes(l.name) ? l : { ...l, enabled: false },
            ),
          }),
      },
    },
    unavailable,
    uploading() && { why: "Wait for the reference upload to finish." },
    busy() && { why: "Wait for the assistant to finish." },
    iterating() &&
      !editingPrompt() &&
      !varyingPrompt() &&
      writingStep() && { why: "Wait for the last change to be written." },
    d.compare && compareBlocker(d, p, all),
  ].filter((r): r is Blocker => !!r);
}

/** What stops a comparison, which a plain list of too many values fixes by dropping the last. */
function compareBlocker(d: Draft, p: MediaModel, all: MediaModel[]): Blocker | undefined {
  const c = d.compare!,
    why = compareProblem(c, d, p, all);
  if (!why) return;
  const trim = !c.mix && c.values.length > maxVariants;
  return {
    why,
    fix: trim
      ? {
          label: "Choose Fewer Variants",
          apply: () => updateDraft({ compare: { ...c, values: c.values.slice(0, maxVariants) } }),
        }
      : undefined,
  };
}

/** Whether the draft edits its reference picture. */
export const editing = (d: Draft, p: MediaModel | undefined) =>
  p?.caps.kind !== "video" && !!d.references.length && !!p?.caps.edit;

/** The submit label: Generate 4 Images, Edit Image, Generate Video, or Compare · N. */
export function label(d: Draft, p: MediaModel | undefined, short: boolean, count: number) {
  if (d.compare) return `Compare · ${variantCount(d.compare, d)}`;
  if (short) return editing(d, p) ? "Edit" : "Generate";
  if (p?.caps.kind === "video") return "Generate Video";
  if (p?.caps.kind === "audio")
    return p.caps.audioKind === "music" ? "Generate Music" : "Generate Speech";
  if (editing(d, p)) return "Edit Image";
  const n = p?.cloud ? 1 : count;
  return n > 1 ? `Generate ${n} Images` : "Generate Image";
}

// The last run's error, which holds only until the draft changes or the output switches.
const [failed, setFailed] = createSignal({ message: "", kind: composer.kind, revision: 0 });
const setError = (message: string) => {
  // A draft put back just before must count as before the error.
  flush();
  setFailed({ message, kind: composer.kind, revision: untrack(revision) });
};
const error = () => {
  const f = failed();
  return f.kind === composer.kind && f.revision === revision() ? f.message : "";
};
const [sending, setSending] = createSignal(false);
// A signal write applies on flush, so a second tap in the same tick still reads false from it.
let inFlight = false;
const [sent, setSent] = createSignal(false);
export { error, sent };

/** Sends the draft as a run or, for a comparison, after a server check. */
export function useGenerate() {
  const navigate = useNavigate();
  const submit = useSubmit(),
    compare = useCompareRun();
  const { current, list, missing } = useCurrent();
  const count = useCount();
  const length = useLength(current);
  // Only fetched while an enabled LoRA could be one the model can't use.
  const fits = useLoraNames(() =>
    current()?.caps.loras && draft().loras.some((l) => l.enabled) ? current()?.id : undefined,
  );
  const blocks = () => blockers(draft(), current(), list(), fits.data);
  const reasons = () => blocks().map((b) => b.why);
  const review = useReviewFirst(),
    enhanceFirst = useEnhanceReview(() => (current()?.cloud ? undefined : current()?.id));
  // An Enhance preview, or a step's prompt edited or varied in Iterate, is sent as written.
  const asWritten = () => previewed() || (iterating() && (editingPrompt() || !!varyingPrompt()));
  const job = () => ({
    kind: composer.kind,
    provider: current()!.cloud ? ("cloud" as const) : ("radiance" as const),
    model: current()!.id,
    request: request(
      asWritten() ? { ...draft(), enhance: "off" } : draft(),
      current()!,
      count(),
      length(),
    ),
  });
  const submitDraft = async () => {
    const d = draft(),
      body = job();
    try {
      if (d.compare) {
        const problems = (await checkJob(body)).problems ?? [];
        if (problems.length) {
          setError(problems.map((p) => p.message).join(" "));
          return false;
        }
        const { axis, lora, values } = d.compare;
        const base = {
          kind: body.kind,
          model: body.model,
          provider: body.provider,
          settings: { ...body.request, count: 1 },
        };
        const mixes = d.compare.axis === "lora" && d.compare.mix ? loraMixes(d.compare, d) : null;
        const vary = {
          axis: axis === "lora" ? "strength" : axis,
          lora,
          base,
          values: axis === "seed" || axis === "lora" ? values.map(Number) : values,
        };
        const { id } = await compare.mutate({
          prompt: axis === "prompt" ? values[0]! : d.prompt,
          ...(mixes
            ? {
                variants: mixes.map((mix) => ({
                  ...base,
                  label: mix.length
                    ? mix.map((l) => `${l.name} ${l.strength}`).join(" + ")
                    : "Without",
                  settings: { ...base.settings, loras: mix },
                })),
              }
            : { vary }),
        });
        navigate(`/compare/${id}`);
      } else if (iterating()) {
        // Iterate adds the run to its trail as a step and clears the field for the next, as Chat does.
        const typed = d.prompt,
          mode = { verbatim: editingPrompt(), varying: varyingPrompt() },
          restoreMode = leaveModes();
        updateDraft({ prompt: "" });
        const putBack = () => {
          if (draft().prompt || editingPrompt() || varyingPrompt()) return;
          updateDraft({ prompt: typed });
          restoreMode();
        };
        await sendStep(
          { ...body, parentId: null },
          (job) => submit.mutate(job),
          mode,
          (why) => {
            putBack();
            setError(why);
          },
        ).catch((e) => {
          putBack();
          throw e;
        });
      } else {
        // Studio checks the request as it admits it, so a refusal comes back as this call's error.
        await submit.mutate({
          ...body,
          parentId: d.parentId ?? null,
          action: d.parentId ? "recreate" : undefined,
        });
        if (missing())
          toast(`${modelName(missing())} isn't available, so Studio used ${current()!.name}.`);
      }
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    }
  };
  /** Sends the draft unless it's blocked or already sending: true once it's queued, false when it can't be, nothing while a send is in flight. */
  const run = async () => {
    if (inFlight) return;
    // A model that reads blocked may have started since its state was read, so it is read again first.
    if (reasons().length && current() && stateOf(current()!.state).blocked) await rereadModels();
    if (reasons().length) return false;
    setError("");
    inFlight = true;
    setSending(true);
    try {
      if (review.first() && !asWritten() && !draft().compare && (await enhanceFirst()))
        return false;
      if (!(await submitDraft())) return false;
    } finally {
      inFlight = false;
      setSending(false);
    }
    setSent(true);
    setTimeout(() => setSent(false), 1500);
    return true;
  };
  return { current, blocks, reasons, job, run, pending: sending };
}
