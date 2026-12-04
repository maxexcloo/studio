import type { ComposerInput } from "../../shared/generation-input.ts";
import type { MediaItem } from "../../shared/media.ts";
import { modelKeyName, profileOnBackend, slotMedia } from "../../shared/profiles.ts";
import { mayUseFeature, promptWriter } from "../account/account-policy.ts";
import type { RouteAccount } from "../domain/direct-route.ts";
import type { DreamWriting } from "../domain/dream-prompt.ts";
import { type createDream, dreamRequest } from "../domain/dream.ts";
import type { ModelImage } from "../domain/model-content.ts";
import type { PromptWriter } from "../domain/queue.ts";
import type { setPrompts as resultSetPrompts } from "../domain/result-sets.ts";
import type { OwnedJob } from "../domain/store.ts";
import { tasteLines } from "../domain/taste.ts";
import { resolveImageMode } from "../domain/workflow-modes.ts";
import { generationStory } from "../domain/writing-standard.ts";
/**
 * The queue's writing stage (domain/queue.ts). Every prompt-assistant use that leads to a generation
 * writes its prompt as the queue item's first stage, from the request a surface sets as
 * `input.writing`:
 *
 *   animate   the viewer's Animate menu and MCP reuse's themes (prompt-animate.ts)
 *   dream     Dream's ideas (domain/dream.ts)
 *   set       More Like This Set's new variations of an MCP result set (prompt-set.ts)
 *
 * Admission keeps only the request (writingRequest) and refuses one the account can't have written
 * (writingIssue). The stage resolves the job's profile and guide and streams the thinking and the
 * prompt into the item; a failure throws with the reason, which fails the item.
 */
import type { ModelProfile as Profile } from "../model/models.ts";
import { promptAssistantOff } from "./assistant-routes.ts";
import type { createAssistant } from "./assistant.ts";
import { animateClip, animateIssue, animateRequest, writeAnimatePrompt } from "./prompt-animate.ts";
import { writeSetPrompt } from "./prompt-set.ts";

const noTaste = { on: false, guidance: "", prefer: "", learnt: "", exclusions: [] };

type Assistant = NonNullable<ReturnType<typeof createAssistant>>;
type AnimateWriting = ReturnType<typeof animateRequest>;
type SetWriting = { kind: "set"; scope?: "image" };
type WritingRequest = AnimateWriting | DreamWriting | SetWriting;

/** The admitted writing request: only its kind's request fields, never a written result; or null. */
export function writingRequest(value: unknown): WritingRequest | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const request = value as Record<string, unknown>;
  if (request.kind === "animate") return animateRequest(request);
  if (request.kind === "set")
    return { kind: "set", ...(request.scope === "image" ? { scope: "image" } : {}) };
  if (request.kind === "dream") return dreamRequest(request);
  return null;
}

/** Why the account can't have this prompt written, as { status, error }, or null. */
export function writingIssue(
  writing: WritingRequest | null,
  { engine, account }: { engine: Assistant | null | undefined; account: RouteAccount },
) {
  const allowed = (feature: string) => !account || mayUseFeature(account, feature);
  if (!writing) return { status: 400, error: "Choose a known way to write the prompt." };
  // Animate's themes and a set's variations are written for the person; Dream's writing
  // follows the Dream feature.
  if (writing.kind !== "dream" && !allowed("promptAssistant"))
    return { status: 403, error: promptAssistantOff };
  if (!engine) return { status: 503, error: "The prompt assistant is not configured." };
  if (writing.kind === "dream" && writing.uncensored && !allowed("uncensoredModels"))
    return { status: 403, error: "Uncensored themes need Uncensored access for this account." };
  return writing.kind === "animate" ? animateIssue(writing, { allowed }) : null;
}

/**
 * The stage's writer. `account(ownerId)` is the owner's access (undefined in single-user mode, null
 * once gone), `profiles(account)` the generation profiles it may use, `guide(profile)` a profile's
 * prompting guide, `dream()` Dream, `frame(account, assetId)` a reference image as the text model
 * reads it, `caption(account, assetId)` what it shows in words, `setPrompts(job)` the selected
 * source and the prompts the job's result set holds so far and `taste(ownerId)` what Prompt Writing
 * receives of the owner's taste (domain/taste.ts `area`).
 */
export function createPromptStage({
  engine,
  account,
  profiles,
  guide,
  dream,
  frame,
  caption = () => "",
  setPrompts,
  resultItem = () => undefined,
  taste = () => noTaste,
}: {
  engine: Assistant | null | undefined;
  account: (ownerId: string) => RouteAccount;
  profiles: (account: RouteAccount) => Promise<Profile[]>;
  guide: (profile: Profile) => unknown;
  dream: () => Pick<ReturnType<typeof createDream>, "write" | "text" | "allowsUncensored">;
  frame: (account: RouteAccount, assetId?: string) => Promise<ModelImage | null>;
  caption?: (account: RouteAccount, assetId?: string) => string | Promise<string>;
  setPrompts: (job: OwnedJob) => ReturnType<typeof resultSetPrompts>;
  resultItem?: (ownerId: string, assetId: string) => MediaItem | undefined;
  taste?: (ownerId: string) => Parameters<typeof tasteLines>[0];
}): PromptWriter {
  return async (job, stream) => {
    const { signal, onThinking, onDelta } = stream;
    const writing = job.input.writing as WritingRequest;
    if (writing.kind === "dream") return dream().write(job, stream);
    const access = account(job.ownerId);
    if (access === null) throw new Error("This account no longer has access.");
    const issue = writingIssue(writingRequest(writing), { engine, account: access });
    if (issue) throw new Error(issue.error);
    const listed = (await profiles(access)).find((item) => item.id === job.input.profileId);
    if (!listed) throw new Error("The model is no longer available to this account.");
    const profile = profileOnBackend(listed, job.input.profileBackend as string | undefined)!;
    const writer = job.dream ? dream().text(job.ownerId) : promptWriter(access);
    const resultSet = job.input.resultSet as MediaItem["resultSet"];
    const story = generationStory(
      resultSet?.context,
      job.parentItemId ? resultItem(job.ownerId || "", job.parentItemId) : undefined,
      { setWide: writing.kind === "set" && writing.scope !== "image" },
    );
    if (writing.kind === "set")
      return writeSetPrompt({
        engine: engine!,
        profile,
        guide: guide(profile),
        title: resultSet?.title || "",
        scope: writing.scope,
        frame: () => frame(access, job.parentItemId),
        caption: () => caption(access, job.parentItemId),
        ...setPrompts(job),
        story,
        writer,
        signal,
        onThinking,
        onDelta,
      });
    const references = (job.input.referenceAssets || []) as ComposerInput["referenceAssets"];
    const writingTaste = taste(job.ownerId || "");
    const video = { ...profile, ...resolveImageMode(profile, job.input) };
    const startSlot = video.mediaInputs?.find((slot) => slot.role === "start");
    const pictures = references.filter(
      (item) => slotMedia(video.mediaInputs?.find((slot) => slot.id === item.slot)) === "image",
    );
    const start = (startSlot ? references.find((item) => item.slot === startSlot.id) : pictures[0])
      ?.assetId;
    const written = await writeAnimatePrompt({
      engine: engine!,
      profile: video,
      guide: guide(video),
      writing,
      clip: animateClip(job.input, video),
      explicit: job.dream
        ? Boolean(job.dream.uncensored) && dream().allowsUncensored(job.ownerId)
        : !access || mayUseFeature(access, "uncensoredModels"),
      story,
      // The person's clips follow Prompt Writing's taste; Dream's keep only the Exclusions.
      taste: tasteLines(
        job.dream ? { ...noTaste, exclusions: writingTaste.exclusions } : writingTaste,
      ),
      writer,
      frame: () => frame(access, start),
      caption: () => caption(access, start),
      named: Boolean(job.dream),
      signal,
      onThinking,
      onDelta,
    });
    if (!job.dream) return written;
    // Dream's card heads a clip with how it was made, as its ideas head theirs with a direction.
    const made = `${writing.extend ? "Extended" : "Animated"} with ${(profile.label || modelKeyName(profile.id)).split(" · ")[0]}`;
    return { ...written, why: [made, job.dream.why, written.why].filter(Boolean).join(" · ") };
  };
}
