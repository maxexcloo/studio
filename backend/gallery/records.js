// Gallery records built from a run: its pending tiles, recorded settings and what ComfyUI's history
// says it made. Pure functions, so code that only builds records never loads the gallery (store.js).
import { animationModifierIds } from "../../shared/animate.ts";
import { maxCardDescription, maxCardName, maxContextNotes } from "../../shared/characters.ts";
import { videoPosterUrl } from "../../shared/media.ts";
import { activeLora } from "../../shared/profiles.ts";
import { titleCase } from "../../shared/titles.ts";
import { hasReferenceImage } from "../domain/workflow-modes.ts";
import { keptTriggers } from "../lora/prompts.js";
import { videoPattern } from "../persistence/media-paths.ts";
import { defaultWorkerId, isRadianceWorker, workerById } from "../workers.ts";

export function promptTitle(text = "") {
  const oneLine = String(text).replace(/\s+/g, " ").trim();
  return oneLine.length > 68 ? `${oneLine.slice(0, 65)}...` : oneLine || "Untitled prompt";
}

/** What a run on `worker` made, as addresses that name it (comfy/media-routes.js). */
export function outputsFrom(worker, history) {
  const urls = [];
  for (const output of Object.values(history.outputs || {})) {
    const imageItems = Array.isArray(output?.images)
      ? output.images.map((item) => [item, "image"])
      : [];
    const videoItems = Array.isArray(output?.videos)
      ? output.videos.map((item) => [item, "video"])
      : [];
    for (const [item, collectionType] of [...imageItems, ...videoItems]) {
      const filename = typeof item?.filename === "string" ? item.filename : "";
      if (!filename || item.type === "input") continue;
      const params = new URLSearchParams({
        filename,
        subfolder: item.subfolder || "",
        type: item.type || "output",
        worker,
      });
      const isVideo = collectionType === "video" || videoPattern.test(filename);
      urls.push({
        url: `/comfy/view?${params}`,
        thumbnailUrl: `/comfy/thumb?${params}`,
        filename,
        type: isVideo ? "video" : "image",
      });
    }
  }
  return urls;
}

/**
 * The chat that asked for a run: its conversation id and the turn within it, as LibreChat names
 * them (X-Studio-Conversation-Id, X-Studio-Turn-Id).
 */
export function storedChatRecord(value) {
  const id = (text) =>
    typeof text === "string" && text.trim().length <= 256 && !/[\x00-\x1f\x7f]/.test(text)
      ? text.trim()
      : "";
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const conversationId = id(value.conversationId);
  const turnId = id(value.turnId);
  return conversationId ? { conversationId, ...(turnId ? { turnId } : {}) } : null;
}

const shortText = (value, max) =>
  typeof value === "string"
    ? value
        .replace(/[\x00-\x1f\x7f]+/g, " ")
        .trim()
        .slice(0, max)
    : "";

export const maxResultCaption = 240;

/**
 * The MCP result set a run belongs to (mcp/media.js queue): one generate call's id and title, the
 * client that asked (`source`), the character card it was made with (`character`), what the chat
 * said it shows (`context`: a character, outfit and scene by name and description, and a series),
 * and this run's prompt position and its own title (`variation`), titles in Title Case; null for
 * anything else.
 */
export function storedResultSet(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const id = typeof value.id === "string" && /^[\w-]{1,64}$/.test(value.id) ? value.id : "";
  const title = titleCase(shortText(value.title, 80));
  if (!id || !title) return null;
  const variation = titleCase(shortText(value.variation, 80));
  const caption = shortText(value.caption, maxResultCaption);
  const source = shortText(value.source, 40);
  const characterId =
    typeof value.character?.id === "string" && /^[\w-]{1,64}$/.test(value.character.id)
      ? value.character.id
      : "";
  const characterName = shortText(value.character?.name, 80);
  const index = Number.isInteger(value.index) && value.index >= 0 ? Math.min(value.index, 99) : 0;
  const context = storedContext(value.context);
  return {
    id,
    title,
    index,
    ...(variation ? { variation } : {}),
    ...(caption ? { caption } : {}),
    ...(source ? { source } : {}),
    ...(characterId && characterName
      ? { character: { id: characterId, name: characterName } }
      : {}),
    ...(context ? { context } : {}),
  };
}

function storedContext(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const context = {};
  for (const kind of ["character", "outfit", "scene"]) {
    const name = shortText(value[kind]?.name, maxCardName);
    const description = shortText(value[kind]?.description, maxCardDescription);
    if (name) context[kind] = { name, ...(description ? { description } : {}) };
  }
  const series = shortText(value.series, 80);
  if (series) context.series = series;
  const notes = shortText(value.notes, maxContextNotes);
  if (notes) context.notes = notes;
  return Object.keys(context).length ? context : null;
}

/**
 * An item as lists carry it. Next steps are asked for in the viewer (`/api/suggestions`) and the
 * prompt's thinking (up to 20,000 characters) in Details (`/api/gallery/items/:id`), not carried
 * in every list.
 */
export function listedRecord({
  editSteps: _edit,
  motionIdeas: _motions,
  nextSteps: _steps,
  recreateSteps: _recreate,
  ...item
}) {
  if (item.type === "video" && !item.thumbnailUrl) item.thumbnailUrl = videoPosterUrl(item.url);
  if (!item.writing?.thinking) return item;
  const { thinking: _thinking, ...writing } = item.writing;
  return { ...item, writing };
}

/**
 * How the queue's writing stage wrote a result's prompt (prompt-stage.ts): its kind, text model
 * and thinking; null for anything else.
 */
export function storedWritingRecord(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (!["animate", "request", "dream", "set"].includes(value.kind)) return null;
  const model = typeof value.model === "string" ? value.model.trim().slice(0, 200) : "";
  const thinking = typeof value.thinking === "string" ? value.thinking.trim().slice(0, 20_000) : "";
  const modifiers = value.kind === "animate" ? animationModifierIds(value.modifiers) : [];
  return {
    kind: value.kind,
    ...(model ? { model } : {}),
    ...(thinking ? { thinking } : {}),
    ...(modifiers.length ? { modifiers } : {}),
  };
}

/** A stored `assistant` record (assistant-routes.js assistantRecord), kept to its known fields, or null. */
export function storedAssistantRecord(value) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    typeof value.preset !== "string" ||
    !/^[a-z-]{1,40}$/.test(value.preset)
  )
    return null;
  const model = typeof value.model === "string" ? value.model.slice(0, 200) : "";
  const loras = Array.isArray(value.lorasSuggested)
    ? value.lorasSuggested.filter((name) => typeof name === "string" && name).slice(0, 8)
    : [];
  return {
    preset: value.preset,
    ...(model ? { model } : {}),
    source: value.source === "chat" ? "chat" : "ui",
    ...(loras.length ? { lorasSuggested: loras } : {}),
  };
}

export function makePendingItems(id, body) {
  const count = body.kind === "image" ? Math.max(1, Math.min(8, Number(body.count || 1))) : 1;
  const title = promptTitle(body.prompt);
  const createdAt = body.createdAt || new Date().toISOString();
  return Array.from({ length: count }, (_, index) => ({
    id: `${id}-${index}`,
    jobId: id,
    index,
    url: "",
    filename: body.kind === "image" && count > 1 ? `${title} ${index + 1}` : title,
    type: body.kind === "video" ? "video" : "image",
    status: "pending",
    prompt: body.prompt || "",
    negative: body.negative || "",
    createdAt,
    ...(body.galleryAt ? { galleryAt: body.galleryAt } : {}),
    // An inpaint result is the whole original picture, whatever size the crop sampled at.
    width: Number(body.inpaint?.image?.width || body.width || 0),
    height: Number(body.inpaint?.image?.height || body.height || 0),
    model: body.model || "",
    settings: generationSettings(body),
    // Written by the prompt assistant: its preset, model and chosen LoRAs (assistant-routes.js assistantRecord).
    ...(body.assistant ? { assistant: body.assistant } : {}),
    ...(body.originalPrompt ? { originalPrompt: body.originalPrompt } : {}),
    // The prompt the queue's writing stage wrote keeps its thinking, under the prompt in Details.
    ...(storedWritingRecord(body.writing) ? { writing: storedWritingRecord(body.writing) } : {}),
    ...(body.chat ? { chat: body.chat } : {}),
    ...(storedResultSet(body.resultSet) ? { resultSet: storedResultSet(body.resultSet) } : {}),
    ...(body.dream ? { dream: body.dream } : {}),
    ...(typeof body.ownerId === "string" && body.ownerId ? { ownerId: body.ownerId } : {}),
  }));
}

export function failedQueueItem(job) {
  if (job?.status !== "failed") return;
  const [item] = makePendingItems(job.id, {
    ...job.input,
    count: 1,
    comfyBackend: job.backend,
    createdAt: job.createdAt,
    ownerId: job.ownerId,
  });
  return { ...item, status: "failed", error: job.reason };
}

export function generationSettings(body) {
  const providerModel = String(body.modelName || body.model || "");
  const grok = providerModel.startsWith("grok-imagine-");
  const steps = Number(body.steps);
  const settings = {
    comfyBackend: body.comfyBackend || defaultWorkerId(),
    workflow: body.workflow || "",
    profileId: body.profileId || "",
    // The backend Studio routed a combined profile's run to.
    ...(body.profileBackend ? { profileBackend: String(body.profileBackend) } : {}),
    // The profile's name when it ran, for Details once the profile is renamed or removed.
    ...(body.profileName ? { profileName: String(body.profileName).slice(0, 200) } : {}),
    ...(body.variationCount ? { variationCount: Number(body.variationCount) } : {}),
    ...(body.duration ? { duration: Number(body.duration) } : {}),
    ...(body.resolution ? { resolution: String(body.resolution) } : {}),
    ...(body.resolutionTier ? { resolutionTier: String(body.resolutionTier) } : {}),
    ...(body.quality ? { quality: String(body.quality) } : {}),
    ...(body.rebalance ? { rebalance: String(body.rebalance) } : {}),
    ...(body.transparent ? { transparent: true } : {}),
    // The cloud model that refused the run before it moved to this one, and why.
    ...(body.fallbackFrom ? { fallbackFrom: body.fallbackFrom } : {}),
    // The prompt as typed, before its LoRAs' trigger words, for reuse in the prompt field.
    ...(body.typedPrompt !== undefined ? { typedPrompt: String(body.typedPrompt) } : {}),
    ...(!grok
      ? {
          ...(steps > 0 && { steps }),
          // A distilled profile takes no CFG (backend/validation.ts), so none is recorded for it.
          ...(body.cfg !== undefined && body.cfg !== null ? { cfg: Number(body.cfg || 0) } : {}),
          sampler: body.sampler || "",
          scheduler: body.scheduler || "",
        }
      : {}),
    seed: body.seed === 0 ? 0 : body.seed || "Random",
    ...(body.seedRandom ? { seedRandom: true } : {}),
    // An imported workflow's model is the workflow; this is the file it loaded.
    ...(body.modelName && String(body.model || "").startsWith("custom:")
      ? { modelName: String(body.modelName) }
      : {}),
    textEncoder: body.textEncoder || "",
    ...(Array.isArray(body.encoders) && body.encoders.length > 1
      ? { textEncoders: body.encoders.map(String) }
      : {}),
    vae: body.vae || "",
    clipType: body.clipType || "",
    weightDtype: body.weightDtype || "",
    autoResizeInputs: body.autoResizeInputs !== false,
    ...(body.requestedSize
      ? { width: body.requestedSize.width, height: body.requestedSize.height }
      : {}),
    referenceAssets: Array.isArray(body.referenceAssets)
      ? body.referenceAssets.map(({ slot, assetId, source, name, strength }) => ({
          slot,
          assetId,
          source,
          name,
          ...(Number.isFinite(strength) ? { strength } : {}),
        }))
      : [],
    ...(body.audioGuide ? { audioGuide: body.audioGuide } : {}),
    // A first reference that only guided: kept, so a retry runs it the same way (Edit is the default).
    ...(body.referenceRole === "reference" &&
    Array.isArray(body.referenceAssets) &&
    body.referenceAssets.length
      ? { referenceRole: "reference" }
      : {}),
    promptPolicy: body.promptPolicy || null,
  };
  const loras = Array.isArray(body.loras)
    ? body.loras
        .filter((item) => item?.name && activeLora(item))
        .slice(0, 8)
        .map((item) => ({
          name: String(item.name || ""),
          enabled: true,
          strength: Number(item.strength ?? 0.7),
          ...keptTriggers(item.triggers),
        }))
    : [];
  settings.loras = loras;
  if (body.kind === "image") {
    settings.count = Number(body.count || 1);
    if (hasReferenceImage(body) && !isRadianceWorker(workerById(body.comfyBackend)))
      settings.denoise = Number(body.denoise || 0);
    // Where the painted part sat in the reference; the mask itself is never kept.
    if (body.inpaint?.box) {
      settings.inpaint = {
        box: body.inpaint.box,
        strength: body.inpaint.strength,
        feather: body.inpaint.feather,
      };
      if (body.inpaint.image?.width)
        settings.inpaint.image = {
          width: body.inpaint.image.width,
          height: body.inpaint.image.height,
        };
      // The reference's id lets the live preview draw over the original.
      if (body.inpaint.referenceId) settings.inpaint.referenceId = body.inpaint.referenceId;
    }
    if (body.maskSkipped) settings.maskSkipped = true;
  }
  if (body.kind === "video" && !body.duration) {
    settings.frames = Number(body.frames || 0);
    settings.fps = Number(body.fps || 0);
  }
  return settings;
}
