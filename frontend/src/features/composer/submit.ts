import { useNavigate } from "@solidjs/router";
// Turning the draft into a run: the request Studio takes, why Generate is blocked, and sending it.
import { createMemo, createSignal } from "solid-js";
import { toast } from "solid-sonner";

import type { StoreJobInputInput } from "../../api/types.gen";
import { checkJob, recordPrompt, uploading, useCompareRun } from "../../queries/composer";
import { useSubmit } from "../../queries/jobs";
import { useLoraNames } from "../../queries/library";
import { useCloudModels, useCloudUsage, useModels } from "../../queries/models";
import { useWorkDefaults } from "../../queries/settings";
import { compareProblem, loraMixes, variantCount } from "./compare";
import { composer, draft, type Draft } from "./draft";
import { faces, named, usePeople } from "./people";
import {
  clipReferences,
  lengths,
  profiles,
  resolutions,
  roleOf,
  slots,
  stateOf,
  type Profile,
} from "./profile";
import { busy, previewed } from "./proposal";

/** The video length a run asks for: the draft's, else the defaults' when the model allows it, else the model's own (0). */
export function useLength(current: () => Profile | undefined) {
  const work = useWorkDefaults();
  return () => {
    if (draft().seconds) return draft().seconds;
    const own = work.data?.videoSeconds ?? 0;
    return current() && lengths(current()!.caps).choices.includes(own) ? own : 0;
  };
}

/** How many images a run makes: the draft's, else the defaults', else one. */
export function useCount() {
  const work = useWorkDefaults();
  return () => draft().count || work.data?.imageCount || 1;
}

/**
 * The models for the current output and the one the run uses: the draft's, or, while its prompt
 * names people and that model can't edit, Studio's edit model, which keeps their faces. The draft
 * keeps its own model, which returns once the prompt names no one.
 */
export function useCurrent() {
  const models = useModels(),
    cloud = useCloudModels();
  const work = useWorkDefaults();
  const people = usePeople();
  const list = createMemo(() => profiles(models.data ?? [], cloud.data ?? [], composer.kind));
  // The model picked, else Studio's default for the output, else the first one that runs at once.
  const picked = createMemo(() => {
    const chosen = composer.kind === "video" ? work.data?.videoModel : work.data?.imageModel;
    return (
      list().find((p) => p.id === draft().model) ??
      list().find((p) => p.id === chosen) ??
      list().find((p) => p.state === "resident") ??
      list()[0]
    );
  });
  const names = createMemo(() => named(draft().prompt, people()).join("\n"));
  const person = createMemo(() => {
    const p = picked();
    // Studio fills people's faces only on Radiance's edit models.
    if (composer.kind !== "image" || !p || (p.caps.references && !p.cloud) || !names()) return;
    const editing = list().filter((p) => !p.cloud && p.caps.references);
    const keeper =
      editing.find((p) => p.id === work.data?.editModel) ??
      editing.find((p) => p.state === "resident");
    if (!keeper) return;
    const kept = faces(names().split("\n"));
    return {
      keeper,
      why: `${picked()!.name} can't take people, so Studio uses ${keeper.name} for this run to keep ${kept}.`,
    };
  });
  const current = () => person()?.keeper ?? picked();
  // The model asked for, by the draft or Studio's default, when Radiance has no such card to run.
  const missing = () => {
    const wanted =
      draft().model || (composer.kind === "video" ? work.data?.videoModel : work.data?.imageModel);
    return wanted && picked() && picked()!.id !== wanted ? wanted : "";
  };
  return { list, current, person, missing };
}

/** Drops undefined fields, as the JSON request body would. */
const plain = (v: StoreJobInputInput) => JSON.parse(JSON.stringify(v)) as StoreJobInputInput;

/** Studio's request for a draft, with only what the model takes and the draft changed. */
export function request(d: Draft, p: Profile, count: number, seconds: number) {
  const video = p.caps.kind === "video";
  const enhance = previewed() ? "off" : d.enhance;
  const roles = slots(p.caps, d.videoMode).map(roleOf);
  const refs = [
    ...d.references.slice(0, roles.length).map((id, i) => ({ id, role: roles[i]! })),
    ...clipReferences(d, p.caps),
  ];
  if (p.cloud)
    return plain({
      prompt: d.prompt.trim(),
      enhance,
      size: d.size || undefined,
      quality: d.quality && p.qualities?.includes(d.quality) ? d.quality : undefined,
      resolution:
        d.resolution && resolutions(p, d).includes(d.resolution) ? d.resolution : undefined,
      sound: video && p.caps.audio && d.sound === false ? false : undefined,
      seconds: video ? seconds || undefined : undefined,
      references: refs.length ? refs : undefined,
    });
  const loras = p.caps.loras ? d.loras.filter((l) => l.enabled) : [];
  return plain({
    prompt: d.prompt.trim(),
    negative: p.caps.negative ? d.negative.trim() || undefined : undefined,
    count: video ? undefined : count,
    size: d.size || undefined,
    steps: p.caps.fixedSteps ? undefined : d.steps,
    guidance: d.guidance,
    seed: d.seed ? Number(d.seed) : undefined,
    sampler: d.sampler && p.caps.samplers?.includes(d.sampler) ? d.sampler : undefined,
    background: p.caps.transparent && d.transparent ? "transparent" : undefined,
    seconds: video && seconds ? seconds : undefined,
    loras: loras.length
      ? loras.map(({ name, strength, triggers }) => ({
          name,
          strength,
          triggers,
        }))
      : undefined,
    references: refs.length ? refs : undefined,
    mask: p.caps.inpaint && d.mask ? d.mask : undefined,
    upscaleAfter: !video && d.upscale ? true : undefined,
    enhance,
  });
}

/** Why Generate can't run yet, most useful first. */
function blockers(
  d: Draft,
  p: Profile | undefined,
  all: Profile[],
  usage?: { used: number; limit: number } | null,
  loras?: string[],
) {
  if (!p) return ["Loading models…"];
  const unusable =
    p.caps.loras && loras ? d.loras.filter((l) => l.enabled && !loras.includes(l.name)).length : 0;
  const unused = d.references.length - slots(p.caps, d.videoMode).length;
  const clips = d.clips.length + d.sounds.length;
  const unusedClips = clips - clipReferences(d, p.caps).length;
  return [
    !d.prompt.trim() && !d.references.length && !clips && "Write a prompt or add a reference.",
    unused > 0 &&
      (slots(p.caps, d.videoMode).length
        ? `Remove ${unused} reference${unused > 1 ? "s" : ""} ${p.name} can't use.`
        : `${p.name} doesn't take references.`),
    unusedClips > 0 &&
      `Remove ${unusedClips} clip or sound${unusedClips > 1 ? "s" : ""} ${p.name} can't use here.`,
    unusable > 0 && `Turn off ${unusable} LoRA${unusable > 1 ? "s" : ""} ${p.name} can't use.`,
    stateOf(p.state).blocked && `${p.name} ${stateOf(p.state).blocked}`,
    p.cloud && usage && usage.used >= usage.limit && "Today's cloud limit is used up.",
    uploading() && "Wait for the reference upload to finish.",
    busy() && "Wait for the assistant to finish.",
    d.compare && compareProblem(d.compare, d, p, all),
  ].filter((r): r is string => !!r);
}

/** The submit label: Generate 4 Images, Edit Image, Generate Video, or Compare · N. */
export function label(d: Draft, p: Profile | undefined, short: boolean, count: number) {
  if (d.compare) return `Compare · ${variantCount(d.compare, d)}`;
  const editing = p?.caps.kind !== "video" && !!d.references.length && !!p?.caps.edit;
  if (short) return editing ? "Edit" : "Generate";
  if (p?.caps.kind === "video") return "Generate Video";
  if (editing) return "Edit Image";
  const n = p?.cloud ? 1 : count;
  return n > 1 ? `Generate ${n} Images` : "Generate Image";
}

const [error, setError] = createSignal("");
const [sending, setSending] = createSignal(false);
// A signal write applies on flush, so a second tap in the same tick still reads false from it.
let inFlight = false;
const [sent, setSent] = createSignal(false);
export { error, sent };

/** Sends the draft as a run or, for a comparison, after a server check. */
export function useGenerate() {
  const navigate = useNavigate();
  const submit = useSubmit(),
    compare = useCompareRun(),
    usage = useCloudUsage();
  const { current, list, missing } = useCurrent();
  const count = useCount();
  const length = useLength(current);
  // Only fetched while an enabled LoRA could be one the model can't use.
  const fits = useLoraNames(() =>
    current()?.caps.loras && draft().loras.some((l) => l.enabled) ? current()?.id : undefined,
  );
  const reasons = () => blockers(draft(), current(), list(), usage.data, fits.data);
  const job = () => ({
    kind: composer.kind,
    provider: current()!.cloud ? ("cloud" as const) : ("radiance" as const),
    model: current()!.id,
    request: request(draft(), current()!, count(), length()),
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
      } else {
        // Studio checks the request as it admits it, so a refusal comes back as this call's error.
        await submit.mutate({
          ...body,
          parentId: d.parentId ?? null,
          action: d.parentId ? "recreate" : undefined,
        });
        if (missing()) toast(`${missing()} isn't available, so Studio used ${current()!.name}.`);
      }
      if (d.prompt.trim()) void recordPrompt(d.prompt.trim());
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    }
  };
  /** Sends the draft unless it's blocked or already sending: true once it's queued, false when it can't be, nothing while a send is in flight. */
  const run = async () => {
    if (inFlight) return;
    if (reasons().length) return false;
    setError("");
    inFlight = true;
    setSending(true);
    try {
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
