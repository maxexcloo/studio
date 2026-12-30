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

import { useReviewFirst } from "../../app/review-first";
import { firstReady } from "../../data/models";
import { ready } from "../../queries/client";
import { checkJob, uploading, useCompareRun } from "../../queries/composer";
import { useSubmit } from "../../queries/jobs";
import { useLoraNames } from "../../queries/library";
import { likeSources } from "../../queries/media";
import { type MediaModel, rereadModels, useMediaModels } from "../../queries/models";
import { type ClassKind, isClass, useModelClasses, useWorkDefaults } from "../../queries/work";
import { toast } from "../../ui/toast";
import { compareProblem, loraVariants, variantCount } from "./compare";
import {
  chooseModel,
  composer,
  draft,
  randomSeed,
  revision,
  updateDraft,
  type Draft,
} from "./draft";
import { useDraftCharacters } from "./draft-characters";
import { GUIDES, OFF, useEnhance, useEnhanceReview } from "./enhance";
import {
  clipReferences,
  clipSlots,
  draftSize,
  isDraftSize,
  leastSize,
  lengths,
  ownSize,
  sentPictures,
  slots,
  stateOf,
  voiceReferences,
} from "./profile";
import { busy, previewed, settleProposal } from "./proposal";
import { request } from "./request";
import {
  editingPrompt,
  iterating,
  leaveModes,
  sendStep,
  varyingPrompt,
  writingStep,
} from "./trail";
import { useUpscaleAfter } from "./upscale-after";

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

/** The most images one run makes on a cloud model, each its own request. */
const CLOUD_COUNT = 8;

/**
 * How many images a run makes: the draft's, else the defaults', else one. A cloud model makes one
 * unless the draft asks for more, as each is paid for.
 */
export function useCount() {
  const work = useWorkDefaults();
  const { current } = useCurrent();
  return () =>
    current()?.cloud
      ? Math.min(draft().count || 1, CLOUD_COUNT)
      : draft().count || work.data?.imageCount || 1;
}

/** The models for the current output and the one the run uses; without `wait`, from what has loaded so far, never failing as they do. */
export function readCurrent(wait = true) {
  const models = useMediaModels();
  const work = useWorkDefaults(),
    classes = useModelClasses();
  // What the run is asked for: the draft's model or class, else an image's default, which is Fast
  // until Settings chooses another.
  const choice = () =>
    draft().model || (composer.kind === "image" ? defaults()?.imageChoice : undefined);
  // An image class with a picture to work from is one that edits: Quality's where Fast has none.
  const classKind = (pictured = draft().references.some(Boolean)): ClassKind =>
    composer.kind === "video" ? "video" : pictured ? "edit" : "image";
  const comesTo = (kind: ClassKind) =>
    kind === "video"
      ? classes.resolve(kind, choice())
      : (classes.start(kind, choice()) ?? classes.start("image", choice()));
  // The draft's own model; Fast and Quality are the one each comes to.
  const asked = () => (composer.kind === "audio" ? draft().model : comesTo(classKind()));
  const list = createMemo(() => models[wait ? "list" : "loaded"](composer.kind));
  const defaults = () => (wait ? work.data : ready(work));
  // Studio's default model for the output; audio has none.
  const defaultModel = () =>
    ({ image: defaults()?.imageModel, video: defaults()?.videoModel, audio: undefined })[
      composer.kind
    ];
  // The model picked, else Studio's default for the output, else the first ready.
  const picked = createMemo(() => {
    const chosen = defaultModel();
    return (
      list().find((p) => p.id === asked()) ??
      list().find((p) => p.id === chosen) ??
      firstReady(list())
    );
  });
  const current = picked;
  // The model asked for, by the draft or Studio's default, when Radiance has no such card to run.
  const missing = () => {
    const wanted = asked() || defaultModel();
    return wanted && picked() && picked()!.id !== wanted ? wanted : "";
  };
  /** Whether `current` can be read without waiting, as another query's options must. */
  const settled = () => models.settled() && work.isSuccess;
  // Fast, the class, drafts at about 1K; a model picked by name starts at its own size. A comparison
  // of models runs each at its own.
  const drafting = () => {
    const axis = draft().compare?.axis;
    return (
      composer.kind === "image" &&
      choice() === "fast" &&
      current()?.caps.speed === "fast" &&
      !current()!.cloud &&
      axis !== "model" &&
      axis !== "matrix"
    );
  };
  /** Draft, a Fast model at about 1K, or Quality, a Quality one; empty for neither. */
  const mode = (): "" | "draft" | "quality" => {
    const p = current();
    if (composer.kind !== "image" || !p || p.cloud) return "";
    if (p.caps.speed !== "fast") return "quality";
    const [w = 0, h = 0] = leastSize(draft().size, p.caps).split("x").map(Number);
    const pixels = w * h || (drafting() ? 0 : (ownSize(p.caps)?.pixels ?? 0));
    return isDraftSize(pixels, p.caps) ? "draft" : "";
  };
  /** The size the run is sent: the draft's, else a draft's own unless it edits a picture, whose shape it keeps. */
  const size = () => {
    const d = draft(),
      caps = current()?.caps;
    if (d.size || !caps || !drafting()) return leastSize(d.size, caps);
    if (d.references.slice(0, slots(caps).length).some(Boolean)) return "";
    const { w, h } = draftSize(caps);
    return `${w}x${h}`;
  };
  /** The model the run would use given a picture: `current`, unless its class moves to one that edits. */
  const editor = () => {
    const p = current();
    if (composer.kind !== "image" || !isClass(choice()) || p?.caps.references) return p;
    return list().find((m) => m.id === comesTo("edit")) ?? p;
  };
  return { list, current, missing, settled, drafting, mode, size, editor, classKind };
}

/** One reading of `readCurrent` for the whole composer, which its chips share. */
export const CurrentModel = createContext<ReturnType<typeof readCurrent> | null>(null);
export const useCurrent = () => useContext(CurrentModel) ?? readCurrent();

/** Whether the draft's model takes a reference of any kind: the References chip shows, and Reference in Composer runs, only then. */
export function useTakesReferences() {
  const { editor } = useCurrent();
  return () => {
    const caps = editor()?.caps ?? { kind: composer.kind };
    const mode = draft().videoMode;
    return (
      slots(caps, mode).length > 0 || Object.values(clipSlots(caps, mode)).some((m) => m.length)
    );
  };
}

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
export type Blocker = {
  why: string;
  /** It only asks for the draft to be written, which an empty one shows by itself. */
  empty?: boolean;
  fix?: { label: string; apply: () => void };
};

/** Why Generate can't run yet, most useful first. */
function blockers(d: Draft, p: MediaModel | undefined, all: MediaModel[]): Blocker[] {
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
        empty: true,
        why: p.caps.audioKind === "music" ? "Write the lyrics." : "Write the text to speak.",
      },
      p.caps.instructionsRequired &&
        !d.instructions?.trim() && { why: `${p.name} needs instructions.` },
      unavailable,
      uploading() && { why: "Wait for the reference upload to finish." },
      voiceReferences(d, p.caps).some((r) => !r.text) && {
        why: "Write what the reference says, in References.",
      },
    ].filter((r): r is Blocker => !!r);
  // Only references the model takes count; the rest wait in the draft for a model that does.
  const refs =
    d.references.slice(0, slots(p.caps, d.videoMode).length).length +
    clipReferences(d, p.caps).length;
  // A prompt being varied needs nothing typed: Studio then chooses what to vary.
  const varying = iterating() && varyingPrompt() && !d.compare;
  // A comparison of prompts runs its own.
  const prompts =
    (d.compare?.axis === "prompt" || d.compare?.axis === "matrix") && d.compare.values.length > 0;
  return [
    !d.prompt.trim() &&
      !varying &&
      !prompts &&
      !refs && { empty: true, why: "Write a prompt or add a reference." },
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

/** What stops a comparison from running. */
function compareBlocker(d: Draft, p: MediaModel, all: MediaModel[]): Blocker | undefined {
  const why = compareProblem(d.compare!, p, all);
  return why ? { why } : undefined;
}

/** Whether the draft edits its reference picture. */
export const editing = (d: Draft, p: MediaModel | undefined) =>
  p?.caps.kind !== "video" && !!d.references.length && !!p?.caps.edit;

/** The submit label: Generate 4 Images, Edit Image, Generate Video, or Compare · N. */
export function label(d: Draft, p: MediaModel | undefined, short: boolean, count: number) {
  if (d.compare) return `Compare · ${variantCount(d.compare)}`;
  if (short) return editing(d, p) ? "Edit" : "Generate";
  if (p?.caps.kind === "video") return "Generate Video";
  if (p?.caps.kind === "audio")
    return p.caps.audioKind === "music" ? "Generate Music" : "Generate Speech";
  if (editing(d, p)) return "Edit Image";
  return count > 1 ? `Generate ${count} Images` : "Generate Image";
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
/** How long Generate stays greyed out after a send, before a phone's composer closes. */
export const SENT_FOR = 600;
const [sent, setSent] = createSignal(false);
export { error, sent };

/** Sends the draft as a run or, for a comparison, after a server check. */
export function useGenerate() {
  const navigate = useNavigate();
  const submit = useSubmit(),
    compare = useCompareRun();
  const { current, list, missing, settled, size } = useCurrent();
  const count = useCount();
  const length = useLength(current);
  const characters = useDraftCharacters(current);
  // Only fetched while an enabled LoRA could be one the model can't use.
  const fits = useLoraNames(() =>
    settled() && current()?.caps.loras && draft().loras.some((l) => l.enabled)
      ? current()?.id
      : undefined,
  );
  const blocks = () => blockers(draft(), current(), list());
  const reasons = () => blocks().map((b) => b.why);
  const review = useReviewFirst(),
    enhance = useEnhance(),
    enhanceFirst = useEnhanceReview(
      () =>
        current() && {
          id: current()!.id,
          negative: !!current()!.caps.negative,
          pictures: sentPictures(draft(), current()!.caps),
        },
    );
  // An Enhance preview, or a step's prompt edited or varied in Iterate, is sent as written.
  const asWritten = () => previewed() || (iterating() && (editingPrompt() || !!varyingPrompt()));
  const upscale = useUpscaleAfter();
  // LoRAs the model can't use stay in the draft, unsent, for a model that can. The upscale sends
  // the account's choices it showed, so a rerun repeats it.
  const sendable = (): Draft => {
    const d = draft(),
      fit = ready(fits);
    return {
      ...d,
      size: size(),
      loras: fit ? d.loras.filter((l) => fit.includes(l.name)) : d.loras,
      upscaleModel: upscale.engine(),
      upscaleSize: upscale.size(),
      upscaleStrength: upscale.strength(),
      // Sent as written, the guide's negative prompt still follows Follow Guides.
      ...(asWritten() && {
        enhance: OFF,
        enhanceAddOns: enhance.addOnsOn().filter((a) => a === GUIDES),
      }),
    };
  };
  const job = () => ({
    kind: composer.kind,
    provider: current()!.cloud ? ("cloud" as const) : ("radiance" as const),
    model: current()!.id,
    request: { ...request(sendable(), current()!, count(), length()), characters: characters() },
  });
  const submitDraft = async () => {
    const d = draft(),
      asked = job(),
      // A comparison of prompts is checked on its first, as it runs none of the draft's own.
      body =
        (d.compare?.axis === "prompt" || d.compare?.axis === "matrix") && d.compare.values[0]
          ? { ...asked, request: { ...asked.request, prompt: d.compare.values[0] } }
          : asked;
    const like = () => likeSources(body.kind, body.request.references);
    try {
      // A comparison's pictures wait for its check.
      if (!d.compare) like();
      if (d.compare) {
        const problems = (await checkJob(body)).problems ?? [];
        if (problems.length) {
          setError(problems.map((p) => p.message).join(" "));
          return false;
        }
        like();
        const { axis, values } = d.compare;
        const base = {
          kind: body.kind,
          model: body.model,
          provider: body.provider,
          settings: {
            ...body.request,
            count: 1,
            // A comparison of prompts runs its own, which took none of the draft's steps.
            ...((axis === "prompt" || axis === "matrix") &&
              values.length && { history: undefined }),
          },
        };
        // The compared LoRAs go on top of the rest of the stack, every run on one seed.
        const stack = base.settings.loras ?? [],
          compared = new Set(d.compare.loras?.map((l) => l.name)),
          seed = base.settings.seed ?? randomSeed();
        const vary = { axis, base, values: axis === "seed" ? values.map(Number) : values };
        const { id } = await compare.mutate({
          prompt: axis === "prompt" || axis === "matrix" ? (values[0] ?? d.prompt) : d.prompt,
          ...(axis === "matrix"
            ? {
                matrix: {
                  base,
                  prompts: values.length ? values : [d.prompt.trim()],
                  models: d.compare.models ?? [],
                  count: d.compare.count,
                  scout: d.compare.scout,
                },
              }
            : axis === "lora"
              ? {
                  variants: loraVariants(d.compare).map((run) => ({
                    ...base,
                    label: run.length
                      ? run.map((l) => `${l.name} ${l.strength}`).join(" + ")
                      : "Without",
                    settings: {
                      ...base.settings,
                      seed,
                      loras: [
                        ...stack.filter((l) => !compared.has(l.name)),
                        ...run.map((l) => ({ ...stack.find((s) => s.name === l.name), ...l })),
                      ],
                    },
                  })),
                }
              : { vary }),
        });
        navigate(`/compare/${id}`);
      } else if (iterating()) {
        // Iterate adds the run to its trail as a step and clears the field for the next, as Chat does.
        const typed = { prompt: d.prompt, history: snapshot(d).history },
          mode = { verbatim: editingPrompt(), varying: varyingPrompt(), source: d.parentId },
          restoreMode = leaveModes();
        updateDraft({ prompt: "" });
        const putBack = () => {
          if (draft().prompt || editingPrompt() || varyingPrompt()) return;
          updateDraft(typed);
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
        if (missing()) toast(`That model isn't available, so Studio used ${current()!.name}.`);
      }
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    }
  };
  /** Sends the draft unless it's blocked or already sending: true once it's queued, false when it can't be, nothing while a send is in flight. */
  const run = async (written = asWritten()) => {
    if (inFlight) return;
    // A model that reads blocked may have started since its state was read, so it is read again first.
    if (reasons().length && current() && stateOf(current()!.state).blocked) await rereadModels();
    if (reasons().length) return false;
    setError("");
    inFlight = true;
    setSending(true);
    try {
      if (review.first() && !written && !draft().compare && (await enhanceFirst())) return false;
      settleProposal();
      if (!(await submitDraft())) return false;
    } finally {
      inFlight = false;
      setSending(false);
    }
    setSent(true);
    setTimeout(() => setSent(false), SENT_FOR);
    return true;
  };
  return { current, blocks, reasons, job, run, pending: sending };
}
