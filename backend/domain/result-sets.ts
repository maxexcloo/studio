// Variations of a selected image or its set, written by the queue's prompt stage.
import { randomUUID } from "node:crypto";

import { type MediaItem, recreationPrompt } from "../../shared/media.ts";
import type { Profile } from "../../shared/profiles.ts";
import type { GenerationInput } from "../../shared/queue.ts";
import { recreateSource } from "../gallery/recreate.ts";
import type { GenerationScope, createGenerationAdmission } from "./admission.ts";
import { type RouteAccount, directRoute } from "./direct-route.ts";
import { type OwnedJob, type Store, queuePriority } from "./store.ts";

const variations = 2;
type ResultItem = (ownerId: string, id: string) => MediaItem | undefined;
const setOf = (input: GenerationInput) => input.resultSet as MediaItem["resultSet"];
const writingOf = (input: GenerationInput) =>
  input.writing as { kind?: string; scope?: string } | undefined;
const imagePrompt = (selected: MediaItem, source: OwnedJob) => {
  const prompt = selected.jobId
    ? selected.prompt || source.input.prompt || selected.settings?.typedPrompt
    : recreationPrompt(selected) || source.input.prompt;
  return typeof prompt === "string" ? prompt : undefined;
};

/** The exact selected image, or a set's source lineage, with earlier variations for variety. */
export function setPrompts(store: Pick<Store, "job" | "jobs">, job: OwnedJob, item: ResultItem) {
  if (writingOf(job.input)?.scope === "image") {
    const source = job.parentJobId ? store.job(job.ownerId, job.parentJobId) : undefined;
    const selected = job.parentItemId ? item(job.ownerId, job.parentItemId) : undefined;
    const sourceMatches =
      selected?.jobId === source?.id ||
      (!selected?.jobId &&
        source?.resource === "studio" &&
        source.outputs?.[0]?.id === selected?.id);
    if (
      !source ||
      source.sessionId !== job.sessionId ||
      !sourceMatches ||
      selected?.type !== "image"
    )
      throw new Error("That source image is unavailable.");
    const prompt = imagePrompt(selected, source);
    if (!prompt?.trim()) throw new Error("That image has no source prompt.");
    return {
      source: prompt,
      ...(typeof selected.settings?.typedPrompt === "string" &&
      selected.settings.typedPrompt !== prompt
        ? { intent: selected.settings.typedPrompt }
        : {}),
      prompts: store
        .jobs(job.ownerId, job.sessionId)
        .filter(
          (other) =>
            other.parentItemId === selected.id &&
            writingOf(other.input)?.scope === "image" &&
            other.input.prompt,
        )
        .map((other) => String(other.input.prompt)),
    };
  }
  const id = setOf(job.input)?.id;
  let source = job;
  const seen = new Set();
  while (writingOf(source.input)?.kind === "set") {
    if (!source.parentJobId || seen.has(source.id))
      throw new Error("That result set's source is unavailable.");
    seen.add(source.id);
    const parent = store.job(job.ownerId, source.parentJobId);
    if (!parent || parent.sessionId !== job.sessionId || setOf(parent.input)?.id !== id)
      throw new Error("That result set's source is unavailable.");
    source = parent;
  }
  return {
    source: String(source.input.prompt),
    prompts: store
      .jobs(job.ownerId, job.sessionId)
      .filter(
        (other) =>
          setOf(other.input)?.id === id &&
          other.input.prompt &&
          other.input.prompt !== source.input.prompt,
      )
      .map((other) => String(other.input.prompt)),
  };
}

/**
 * `POST /api/result-sets/more` with `{ itemId }` queues two variations of the item's set, each with
 * its run's settings, into the set's session, after the set's last prompt. `scope: "image"`
 * anchors variations to that exact image instead, including images outside a result set. `item(ownerId, id)` is
 * the owner's visible gallery item; `admit` is domain/admission.ts's.
 */
export function registerResultSetRoutes(
  app: object,
  {
    store,
    admit,
    item,
    defaultImageProfile,
  }: {
    store: Store;
    admit: ReturnType<typeof createGenerationAdmission>;
    item: ResultItem;
    defaultImageProfile(
      ownerId: string,
      account: RouteAccount,
    ): Promise<Pick<Profile, "id" | "model" | "workflow"> | undefined>;
  },
) {
  directRoute(app, "POST", "/api/result-sets/more", async (account, { body }) => {
    if (body?.scope !== undefined && !["image", "set"].includes(body.scope))
      return { status: 400, payload: { error: "Choose image or set scope." } };
    const image = body?.scope === "image";
    const ownerId = account?.userId || "";
    const found = item(ownerId, String(body?.itemId || ""));
    const set = found?.resultSet;
    let job =
      found?.jobId && (image ? found.type === "image" && !found.uploaded : set)
        ? store.job(ownerId, found.jobId)
        : undefined;
    let profile;
    if (image && found?.type === "image" && !found.jobId && found.status === "done" && found.url) {
      const prompt = recreationPrompt(found);
      if (!prompt) return { status: 400, payload: { error: "That image has no source prompt." } };
      profile = await defaultImageProfile(ownerId, account);
      if (!profile) return { status: 409, payload: { error: "No image model is available." } };
      job = recreateSource(store, found, prompt);
    }
    if (!job || !found)
      return {
        status: 404,
        payload: {
          error: image ? "That source image is unavailable." : "That result set is unavailable.",
        },
      };
    const members = set
      ? store.jobs(ownerId, job.sessionId).filter((other) => setOf(other.input)?.id === set.id)
      : [];
    const next =
      Math.max(-1, ...members.map((other) => Number(setOf(other.input)?.index) || 0)) + 1;
    const {
      clientJobId: _id,
      writing: _writing,
      assistant: _assistant,
      resultSet: _set,
      ...input
    } = job.input;
    // Its character and chat context carry over; each new prompt is untitled.
    const { variation: _variation, ...kept } = set || {};
    if (image && !imagePrompt(found, job)?.trim())
      return { status: 400, payload: { error: "That image has no source prompt." } };
    if (image) delete input.typedPrompt;
    const jobIds = [];
    const queueSet = set?.id || randomUUID();
    for (let offset = 0; offset < variations; offset++) {
      const result = await admit(
        {
          ...input,
          ...(profile && {
            kind: "image",
            profileId: profile.id,
            model: profile.model,
            workflow: profile.workflow,
            count: 1,
          }),
          prompt: "",
          seed: "",
          writing: { kind: "set", ...(image ? { scope: "image" } : {}) },
          ...(set ? { resultSet: { ...kept, index: next + offset } } : {}),
        },
        account ?? undefined,
        {
          sessionId: job.sessionId,
          operation: job.operation as GenerationScope["operation"],
          parentJobId: job.id,
          parentItemId: found.id,
        },
        {
          queueSet,
          ...(account?.credential === "mcp-token" ? { priority: queuePriority.mcp } : {}),
        },
      );
      if (result.status >= 400)
        return jobIds.length ? { status: 200, payload: { jobIds } } : result;
      jobIds.push(result.payload.jobId);
    }
    return { status: 200, payload: { jobIds } };
  });
}
