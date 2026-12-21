import { useNavigate } from "@solidjs/router";
// Turning the draft into a run: the request Studio takes, why Generate is blocked, and sending it.
import { createContext, createMemo, createSignal, flush, untrack, useContext } from "solid-js";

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
import { compareProblem, loraMixes, variantCount } from "./compare";
import { composer, draft, revision, updateDraft, type Draft } from "./draft";
import { useEnhanceReview } from "./enhance";
import { clipReferences, lengths, slots, stateOf } from "./profile";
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

/** Why Generate can't run yet, most useful first. */
function blockers(d: Draft, p: MediaModel | undefined, all: MediaModel[], loras?: string[]) {
  if (!p) return ["Loading models…"];
  if (p.caps.kind === "audio")
    return [
      !d.prompt.trim() &&
        (p.caps.audioKind === "music" ? "Write the lyrics." : "Write the text to speak."),
      p.caps.instructionsRequired && !d.instructions?.trim() && `${p.name} needs instructions.`,
      stateOf(p.state).blocked && `${p.name} ${stateOf(p.state).blocked}`,
    ].filter((r): r is string => !!r);
  const unusable =
    p.caps.loras && loras ? d.loras.filter((l) => l.enabled && !loras.includes(l.name)).length : 0;
  const unused = d.references.length - slots(p.caps, d.videoMode).length;
  const clips = d.pictures.length + d.clips.length + d.sounds.length + d.song.length;
  const unusedClips = clips - clipReferences(d, p.caps).length;
  // A prompt being varied needs nothing typed: Studio then chooses what to vary.
  const varying = iterating() && varyingPrompt() && !d.compare;
  return [
    !d.prompt.trim() &&
      !varying &&
      !d.references.length &&
      !clips &&
      "Write a prompt or add a reference.",
    unused > 0 &&
      (slots(p.caps, d.videoMode).length
        ? `Remove ${unused} reference${unused > 1 ? "s" : ""} ${p.name} can't use.`
        : `${p.name} doesn't take references.`),
    unusedClips > 0 &&
      `Remove ${unusedClips} reference, clip, sound or song${unusedClips > 1 ? "s" : ""} ${p.name} can't use here.`,
    unusable > 0 && `Turn off ${unusable} LoRA${unusable > 1 ? "s" : ""} ${p.name} can't use.`,
    stateOf(p.state).blocked && `${p.name} ${stateOf(p.state).blocked}`,
    uploading() && "Wait for the reference upload to finish.",
    busy() && "Wait for the assistant to finish.",
    iterating() &&
      !editingPrompt() &&
      !varyingPrompt() &&
      writingStep() &&
      "Wait for the last change to be written.",
    d.compare && compareProblem(d.compare, d, p, all),
  ].filter((r): r is string => !!r);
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
  const reasons = () => blockers(draft(), current(), list(), fits.data);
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
  return { current, reasons, job, run, pending: sending };
}
