import { useNavigate } from "@solidjs/router";
// Turning the draft into a run: the request Studio takes, why Generate is blocked, and sending it.
import { createMemo, createSignal } from "solid-js";
import type { JSONValue } from "studio-web/types";

import { checkJob, recordPrompt, useCompareRun } from "../../queries/composer";
import { useSubmit } from "../../queries/jobs";
import { useCloudModels, useCloudUsage, useModels } from "../../queries/models";
import { useWorkDefaults } from "../../queries/settings";
import { composer, draft, type Draft } from "./draft";
import { profiles, roleOf, slots, stateOf, type Profile } from "./profile";
import { busy, previewed } from "./proposal";

/** The models for the current output and the one the draft names. */
export function useCurrent() {
  const models = useModels(),
    cloud = useCloudModels();
  const work = useWorkDefaults();
  const list = createMemo(() => profiles(models.data ?? [], cloud.data ?? [], composer.kind));
  // The model picked, else Studio's default for the output, else the first one that runs at once.
  const current = createMemo(() => {
    const chosen = composer.kind === "video" ? work.data?.videoModel : work.data?.imageModel;
    return (
      list().find((p) => p.id === draft().model) ??
      list().find((p) => p.id === chosen) ??
      list().find((p) => p.state === "resident") ??
      list()[0]
    );
  });
  return { list, current };
}

const plain = (v: object) => JSON.parse(JSON.stringify(v)) as JSONValue;

/** Studio's request fields for a draft: Radiance's names, with only what the model takes and the draft changed. */
export function request(d: Draft, p: Profile) {
  const video = p.caps.kind === "video";
  const enhance = previewed() ? "off" : d.enhance;
  if (p.cloud)
    return plain({
      prompt: d.prompt.trim(),
      enhance,
      size: d.size || undefined,
      quality: d.quality && p.qualities?.includes(d.quality) ? d.quality : undefined,
      duration: video ? d.seconds || undefined : undefined,
    });
  const loras = p.caps.loras ? d.loras.filter((l) => l.enabled) : [];
  const roles = slots(p.caps, d.videoMode).map(roleOf);
  const refs = d.references.slice(0, roles.length);
  return plain({
    prompt: d.prompt.trim(),
    negative_prompt: p.caps.negative ? d.negative.trim() || undefined : undefined,
    n: video ? undefined : d.count,
    size: d.size || undefined,
    num_inference_steps: p.caps.fixedSteps ? undefined : d.steps,
    guidance_scale: d.guidance,
    seed: d.seed ? Number(d.seed) : undefined,
    sampler: d.sampler && p.caps.samplers?.includes(d.sampler) ? d.sampler : undefined,
    background: p.caps.transparent && d.transparent ? "transparent" : undefined,
    seconds: video && d.seconds ? String(d.seconds) : undefined,
    loras: loras.length ? loras.map((l) => `${l.name}:${l.strength}`) : undefined,
    loraTriggers: loras.length
      ? Object.fromEntries(loras.filter((l) => l.triggers).map((l) => [l.name, l.triggers]))
      : undefined,
    referenceIds: refs.length
      ? video
        ? refs.map((id, i) => ({ id, role: roles[i] }))
        : refs
      : undefined,
    mask: p.caps.inpaint && d.mask ? d.mask : undefined,
    upscaleAfter: !video && d.upscale ? true : undefined,
    enhance,
  });
}

/** Why Generate can't run yet, most useful first. */
export function blockers(
  d: Draft,
  p: Profile | undefined,
  usage?: { used: number; limit: number } | null,
) {
  if (!p) return ["Loading models…"];
  const unused = d.references.length - slots(p.caps, d.videoMode).length;
  return [
    !d.prompt.trim() && !d.references.length && "Write a prompt or add a reference.",
    unused > 0 &&
      (slots(p.caps, d.videoMode).length
        ? `Remove ${unused} reference${unused > 1 ? "s" : ""} ${p.name} can't use.`
        : `${p.name} doesn't take references.`),
    stateOf(p.state).blocked && `${p.name} ${stateOf(p.state).blocked}`,
    p.cloud && usage && usage.used >= usage.limit && "Today's cloud limit is used up.",
    busy() && "Wait for the assistant to finish.",
    d.compare && d.compare.values.length < 2 && "Add at least two values to compare.",
  ].filter((r): r is string => !!r);
}

/** The submit label: Generate 4 Images, Edit Image, Generate Video, or Compare · N. */
export function label(d: Draft, p: Profile | undefined, short: boolean) {
  if (d.compare) return `Compare · ${d.compare.values.length}`;
  if (short) return "Generate";
  if (p?.caps.kind === "video") return "Generate Video";
  if (d.references.length && p?.caps.edit) return "Edit Image";
  const n = p?.cloud ? 1 : d.count;
  return n > 1 ? `Generate ${n} Images` : "Generate Image";
}

const [error, setError] = createSignal("");
export { error };

/** Sends the draft: a pre-check, then the run or the comparison. Resolves true once it's queued. */
export function useGenerate() {
  const navigate = useNavigate();
  const submit = useSubmit(),
    compare = useCompareRun(),
    usage = useCloudUsage();
  const { current } = useCurrent();
  const reasons = () => blockers(draft(), current(), usage.data);
  const job = () => ({
    kind: composer.kind,
    provider: current()!.cloud ? ("cloud" as const) : ("radiance" as const),
    model: current()!.id,
    request: request(draft(), current()!),
  });
  const run = async () => {
    setError("");
    if (reasons().length) return false;
    const d = draft(),
      body = job();
    const problems = (await checkJob(body)).problems ?? [];
    if (problems.length) {
      setError(problems.map((p) => p.message).join(" "));
      return false;
    }
    try {
      if (d.compare) {
        const { axis, lora, values } = d.compare;
        const vary = {
          axis: axis === "lora" ? "strength" : axis,
          lora,
          base: {
            kind: body.kind,
            model: body.model,
            provider: body.provider,
            settings: { ...(body.request as Record<string, JSONValue>), n: 1 },
          },
          values: axis === "seed" || axis === "lora" ? values.map(Number) : values,
        };
        const { id } = await compare.mutate({
          prompt: axis === "prompt" ? values[0]! : d.prompt,
          vary,
        });
        navigate(`/compare/${id}`);
      } else {
        await submit.mutate({
          ...body,
          parentId: d.parentId ?? null,
          action: d.parentId ? "recreate" : undefined,
        });
      }
      if (d.prompt.trim()) void recordPrompt(d.prompt.trim());
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    }
  };
  return { current, reasons, job, run, pending: () => submit.isPending || compare.isPending };
}
