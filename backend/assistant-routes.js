import sharp from "sharp";

import { cardKinds } from "../shared/characters.ts";
import { runBackend } from "../shared/profiles.ts";
import { maxProjectBrief, projectBriefTextFields } from "../shared/projects.ts";
import { imageChangeActions } from "../shared/suggestions.ts";
import { mayUseFeature, promptWriter } from "./account-policy.js";
import { changeTemplateGroups } from "./assistant-presets.js";
/**
 * The prompt assistant's routes. Every route is account-scoped: it needs the Prompt Assistant
 * access-profile feature, works only with profiles the account may use, and an uncensored style needs Uncensored Models.
 * LoRA suggestions need the LoRAs feature.
 *
 *   GET  /api/assistant                 what this account may use: presets (Improve Prompt's styles),
 *                                       themes (Animate's), changes (fixed AI edits), models, vision, and the
 *                                       profiles whose guide takes no negative (noNegative)
 *   GET  /api/assistant/change-templates/:id  the selected Edit or Recreate template's instruction
 *   POST /api/assistant/rewrite         { profileId, prompt, preset, instruction?, context?, references?, loras? }
 *                                       (instruction for Custom) → streamed
 *                                       (text/event-stream: delta, done, error) or JSON
 *   POST /api/assistant/animate         { profileId, theme, instruction?, source, extend?, assetId?,
 *                                       duration?, frames?, fps? } → { prompt, model, thinking }:
 *                                       Animate's motion prompt for Review Prompt
 *   POST /api/assistant/negative        { profileId, prompt, cfg?, loras? } → { negative | null, unused }
 *   POST /api/assistant/loras           { profileId, prompt, profileBackend?, hasReferences? } → { loras }
 */
import { AssistantError, createAssistant, gatewaySettings, uncensoredText } from "./assistant.js";
import { directRoute, disconnectSignal } from "./domain/direct-route.ts";
import { projectPatch } from "./domain/projects.ts";
import { tasteLines } from "./domain/taste.ts";
import { americanEnglish, contentRule, generationStory } from "./domain/writing-standard.ts";
import { defaultTextSide } from "./generation-defaults.js";
import { animateClip, animateIssue, animateRequest, writeAnimatePrompt } from "./prompt-animate.js";
import { promptInstruction } from "./prompt-instructions.js";
import { changeTemplate, promptStyleStore } from "./prompt-styles.js";
import { runProfile } from "./workflow-modes.js";

const maxReferences = 4;
const maxImageBytes = 12 * 1024 * 1024;
const referenceEdge = 1024;
const modelPattern = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,199}$/;

export const promptAssistantOff = "The prompt assistant is off for this account.";

/** Whether an account (or single-user Studio, with no account) has a feature. */
const allowed = (account, feature) => !account || mayUseFeature(account, feature);

/** A pasted image as { mime, data } (base64), or null. */
export function imageFromDataUrl(value) {
  const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/.exec(
    String(value || ""),
  );
  if (!match) return null;
  const data = match[2].replace(/\s+/g, "");
  if (Math.floor((data.length * 3) / 4) > maxImageBytes) return null;
  return { mime: match[1], data };
}

/** References downscaled (longest edge 1024 px, JPEG) so a vision call stays small. */
export async function downscaleReferences(values) {
  const images = (Array.isArray(values) ? values : [])
    .slice(0, maxReferences)
    .map(imageFromDataUrl)
    .filter(Boolean);
  return Promise.all(
    images.map(async (image) => {
      try {
        const data = await sharp(Buffer.from(image.data, "base64"))
          .rotate()
          .resize({
            width: referenceEdge,
            height: referenceEdge,
            fit: "inside",
            withoutEnlargement: true,
          })
          .jpeg({ quality: 85 })
          .toBuffer();
        return { mime: "image/jpeg", data: data.toString("base64") };
      } catch {
        return image;
      }
    }),
  );
}

/**
 * What a generation records about the assistant (gallery items' `assistant`): the preset, the model,
 * where it ran (`ui` or `chat`) and the suggested LoRAs that were chosen, only those in the run's
 * stack. Anything malformed records nothing.
 */
export function assistantRecord(value, loras = []) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  // Any style the list holds, enabled or not, or Custom: the record names what ran.
  const preset = [...promptStyleStore().list().styles, { id: "custom", kind: "improve" }].find(
    (item) => item.kind === "improve" && item.id === value.preset,
  )?.id;
  if (!preset) return null;
  const model = String(value.model || "").trim();
  const stacked = new Set(
    (Array.isArray(loras) ? loras : [])
      .filter((item) => item && item.enabled !== false)
      .map((item) => String(item.name || "")),
  );
  const chosen = [
    ...new Set(
      (Array.isArray(value.lorasSuggested) ? value.lorasSuggested : [])
        .map((name) => String(name || ""))
        .filter((name) => stacked.has(name)),
    ),
  ].slice(0, 8);
  return {
    preset,
    ...(modelPattern.test(model) ? { model } : {}),
    source: value.source === "chat" ? "chat" : "ui",
    ...(chosen.length ? { lorasSuggested: chosen } : {}),
  };
}

/** The effective default model Studio uses for background text work. */
export async function deploymentTextModel({ environment = process.env, engine }) {
  try {
    return gatewaySettings(environment) && engine ? await engine.model("title") : "";
  } catch {
    return "";
  }
}

/**
 * The text models to choose from: the gateway's curated aliases (`cloud/…`, `local/…`, not every
 * model it can reach) and those of Studio's workloads serving text.
 */
export async function textModels(engine, workloadModels) {
  return [...new Set([...(await engine.listModels()), ...workloadModels])].filter((model) =>
    /^(cloud|local)\//.test(model),
  );
}

/**
 * `workloadModels()`: the models of Studio's workloads serving text, running or not, which prompt writing
 * may pick too. `profiles(req)`: the generation profiles this account may use (account-scoped).
 * `guide(profile)`: its detailed prompting guide. `loras(req)`: [{ name, info }] the account may stack. `liked(req,
 * profile)`: { examples, loras } from liked results on the same family. `taste(req)`: what Prompt
 * Writing receives of the account's taste (domain/taste.ts `area`). `frame(req, assetId)`: a
 * reference image the account may use, as the text model reads it; `caption(req, assetId)` what it
 * shows in words.
 */
export function registerAssistantRoutes(
  app,
  {
    environment = process.env,
    fetchImpl = fetch,
    localText,
    engine = createAssistant(environment, { fetchImpl, localText }),
    workloadModels = () => [],
    profiles = async () => [],
    guide = () => null,
    loras = async () => [],
    liked = async () => ({ examples: [], loras: [] }),
    taste = () => ({ on: false, guidance: "", prefer: "", learnt: "", exclusions: [] }),
    frame = async () => null,
    caption = () => "",
    sourceResult = () => undefined,
    shutdown,
  } = {},
) {
  const failure = (error) => {
    const status = error instanceof AssistantError ? error.status : Number(error?.status) || 400;
    return {
      status: status >= 400 && status < 600 ? status : 502,
      payload: {
        ok: false,
        error:
          error instanceof AssistantError && error.status >= 500
            ? `The prompt assistant is unavailable (${error.reason}).`
            : error.message,
      },
    };
  };
  const refuse = (status, error) => ({ refusal: { status, payload: { ok: false, error } } });
  /** The account's prompt writer (account-policy.js `promptWriter`). */
  const writerOf = (account) => promptWriter(account);
  const writingProfile = (listed, body, withLoras = false) => {
    const hasReferences = body?.hasReferences === true;
    const backend = runBackend(
      listed.backendOptions || [],
      listed.backend,
      body?.profileBackend,
      hasReferences,
      withLoras,
    );
    const selected = runProfile(listed, backend);
    const mode = hasReferences ? selected.imageModes?.reference : undefined;
    return mode
      ? { ...selected, ...mode, defaults: { ...selected.defaults, ...mode.defaults } }
      : selected;
  };
  /** The engine and the account's profile, or `refusal`: the answer explaining why not. */
  const ready = async (account, body) => {
    if (!allowed(account, "promptAssistant")) return refuse(403, promptAssistantOff);
    if (!engine) return refuse(503, "The prompt assistant is not configured.");
    const id = String(body?.profileId || "");
    const listed = (await profiles({ studioAccount: account })).find((item) => item.id === id);
    if (!listed) return refuse(404, "Choose a model this account can use.");
    const profile = writingProfile(listed, body);
    return { listed, profile, guide: guide(profile) };
  };
  const stackFrom = async (account, names) => {
    if (!Array.isArray(names) || !names.length || !allowed(account, "loras"))
      return { stack: [], infos: {} };
    const known = new Map(
      (await loras({ studioAccount: account })).map((item) => [item.name, item.info || {}]),
    );
    const stack = names
      .map((item) => String(typeof item === "string" ? item : item?.name || ""))
      .filter((name) => known.has(name))
      .slice(0, 8)
      .map((name) => ({ name, triggers: known.get(name).triggers || [] }));
    return { stack, infos: Object.fromEntries(stack.map(({ name }) => [name, known.get(name)])) };
  };
  /**
   * An assistant route that writes with the account's profile: `write(account, body, context,
   * stop)` runs once `ready` passes; `stop` ends the work when the caller goes away.
   */
  const writer = (path, write) =>
    directRoute(app, "POST", path, async (account, { body, stop }) => {
      const context = await ready(account, body);
      // A caller that went away during the checks starts nothing; no one reads this answer.
      if (stop?.aborted) return { status: 499, payload: {} };
      if (context.refusal) return context.refusal;
      try {
        return await write(account, body, context, stop);
      } catch (error) {
        return failure(error);
      }
    });

  // Assistant answers are never cached, and a caller that goes away ends the work it asked for.
  app.use("/api/assistant", (req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    req.stop = disconnectSignal(res);
    next();
  });

  directRoute(app, "GET", "/api/assistant", async (account) => {
    // Without the feature the app hides every assistant control, as without a gateway.
    if (!engine || !allowed(account, "promptAssistant"))
      return {
        status: 200,
        payload: { ok: true, available: false, presets: [], themes: [], changes: [] },
      };
    try {
      const uncensored = allowed(account, "uncensoredModels");
      // Profiles whose guide says a negative does nothing: the composer hides its negative writer there.
      const noNegative = (await profiles({ studioAccount: account }))
        .filter((profile) => {
          try {
            return guide(profile)?.negative?.effect === "none";
          } catch {
            return false;
          }
        })
        .map((profile) => profile.id);
      const writer = writerOf(account);
      // Settings › Preferences' Text picker: the text models, uncensored ones only for
      // accounts that may use them, and the one its writing asks for.
      const models = (await textModels(engine, workloadModels())).filter(
        (model) => writer.uncensored || !uncensoredText(model),
      );
      const payload = {
        ok: true,
        available: true,
        vision: await engine.supportsVision(writer),
        writingModel: await engine.model("rewrite", false, writer),
        defaultTextSide: defaultTextSide(environment),
        models,
        defaultPreset: promptStyleStore().defaultId(),
        // Library › Templates' menus: Improve Prompt's styles, Animate's themes and fixed AI edits.
        ...Object.fromEntries(
          [
            ["presets", "improve"],
            ["themes", "animate"],
            ["changes", "change"],
          ].map(([key, kind]) => [
            key,
            promptStyleStore()
              .usable(kind)
              .filter((style) => uncensored || !style.uncensored)
              .map(({ id, label, description, instruction, actions, system, uncensored }) => ({
                id,
                label,
                description,
                ...(system ? { system } : {}),
                ...(uncensored ? { uncensored } : {}),
                ...(kind === "animate" ? { instruction } : {}),
                ...(kind === "change" && actions ? { actions } : {}),
                ...(kind === "change" && Object.hasOwn(changeTemplateGroups, id)
                  ? { group: changeTemplateGroups[id] }
                  : {}),
              })),
          ]),
        ),
        modifiers: promptStyleStore()
          .modifiers()
          .filter((style) => uncensored || !style.uncensored)
          .map(({ id, label, description, uncensored }) => ({
            id,
            label,
            description,
            ...(uncensored ? { uncensored } : {}),
          })),
        uncensored,
        loras: allowed(account, "loras"),
        noNegative,
      };
      return { status: 200, payload };
    } catch (error) {
      return failure(error);
    }
  });

  directRoute(app, "GET", "/api/assistant/change-templates/:id", (account, { params, query }) => {
    if (!allowed(account, "promptAssistant")) return refuse(403, promptAssistantOff).refusal;
    if (!engine) return refuse(503, "The prompt assistant is not configured.").refusal;
    const action = query.action;
    if (action !== undefined && !imageChangeActions.includes(action))
      return refuse(400, "Choose Edit or Recreate.").refusal;
    const template = changeTemplate(params.id, allowed(account, "uncensoredModels"));
    if (!template || (action && template.actions && !template.actions.includes(action)))
      return refuse(404, "That template is no longer available.").refusal;
    const { instruction, actions } = template;
    return { status: 200, payload: { instruction, actions } };
  });

  /** Rewrite's engine call, after its checks; `begin()` runs just before the model writes. */
  const rewrite = async (account, body, context, { signal, begin, onDelta } = {}) => {
    const references = await downscaleReferences(body?.references);
    const { stack } = await stackFrom(account, body?.loras);
    // Learning from likes: the account's liked prompts on this family, computed per request.
    const examples = (await liked({ studioAccount: account }, context.profile)).examples || [];
    begin?.();
    return engine.rewrite({
      profile: context.profile,
      guide: context.guide,
      prompt: body?.prompt,
      preset: String(body?.preset || promptStyleStore().defaultId()),
      instruction: body?.instruction,
      context: body?.context,
      explicit: allowed(account, "uncensoredModels"),
      references,
      stack,
      examples,
      taste: tasteLines(taste({ studioAccount: account })),
      negative: context.profile.capabilities?.negativePrompt !== false,
      writer: writerOf(account),
      signal,
      onDelta,
    });
  };
  /** An uncensored style's refusal without Uncensored Models, else null. */
  const uncensoredRefusal = (account, body) => {
    const style = promptStyleStore().style("improve", String(body?.preset || ""));
    return style?.uncensored && !allowed(account, "uncensoredModels")
      ? { ok: false, error: `${style.label} needs Uncensored Models for this account.` }
      : null;
  };
  // A streamed rewrite (text/event-stream: delta, done, error) answers here; a JSON one below.
  app.post("/api/assistant/rewrite", async (req, res, next) => {
    if (req.body?.stream !== true && !/text\/event-stream/i.test(String(req.headers.accept || "")))
      return next();
    const signal = shutdown ? AbortSignal.any([req.stop, shutdown]) : req.stop;
    const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    const stop = () => {
      if (res.destroyed) return;
      const error = "Studio is stopping.";
      if (!res.headersSent) return res.status(503).set("Connection", "close").json({ error });
      send("error", { error });
      res.end();
    };
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    res.once("close", () => signal.removeEventListener("abort", stop));
    const account = req.studioAccount;
    const context = await ready(account, req.body);
    if (signal.aborted) return;
    if (context.refusal) return res.status(context.refusal.status).json(context.refusal.payload);
    const refused = uncensoredRefusal(account, req.body);
    if (refused) return res.status(403).json(refused);
    try {
      const result = await rewrite(account, req.body, context, {
        signal,
        begin: () => {
          if (signal.aborted) return;
          res.writeHead(200, {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-store",
            "X-Accel-Buffering": "no",
            Connection: "keep-alive",
          });
          res.flushHeaders?.();
        },
        onDelta: (text) => {
          if (!signal.aborted) send("delta", { text });
        },
      });
      if (signal.aborted) return;
      send("done", result);
      res.end();
    } catch (error) {
      if (signal.aborted) return;
      if (res.headersSent) {
        send("error", { error: error.message });
        res.end();
        return;
      }
      const { status, payload } = failure(error);
      res.status(status).json(payload);
    }
  });
  writer("/api/assistant/rewrite", async (account, body, context, signal) => {
    const refused = uncensoredRefusal(account, body);
    if (refused) return { status: 403, payload: refused };
    return {
      status: 200,
      payload: { ok: true, ...(await rewrite(account, body, context, { signal })) },
    };
  });

  // The queue's writing stage writes the same prompt (prompt-stage.js); this one returns it unqueued.
  writer("/api/assistant/animate", async (account, body, context, signal) => {
    const writing = animateRequest(body);
    const issue = animateIssue(writing, { allowed: (feature) => allowed(account, feature) });
    if (issue) return { status: issue.status, payload: { ok: false, error: issue.error } };
    const assetId = String(body?.assetId || "");
    const source =
      typeof body.sourceResultId === "string" && body.sourceResultId
        ? sourceResult(account, body.sourceResultId)
        : undefined;
    return {
      status: 200,
      payload: {
        ok: true,
        ...(await writeAnimatePrompt({
          ...context,
          engine,
          writing,
          clip: animateClip(body, context.profile),
          story: generationStory(undefined, source),
          taste: tasteLines(taste({ studioAccount: account })),
          explicit: allowed(account, "uncensoredModels"),
          writer: writerOf(account),
          frame: () => frame({ studioAccount: account }, assetId),
          caption: () => caption({ studioAccount: account }, assetId),
          signal,
        })),
      },
    };
  });

  writer("/api/assistant/negative", async (account, body, context, signal) => {
    const { stack, infos } = await stackFrom(account, body?.loras);
    const cfg = Number(body?.cfg);
    return {
      status: 200,
      payload: {
        ok: true,
        ...(await engine.negative({
          writer: writerOf(account),
          signal,
          profile: context.profile,
          guide: context.guide,
          prompt: body?.prompt,
          cfg: Number.isFinite(cfg) ? cfg : undefined,
          stack,
          infos,
        })),
      },
    };
  });

  writer("/api/assistant/loras", async (account, body, context, signal) => {
    if (!allowed(account, "loras"))
      return { status: 403, payload: { ok: false, error: "LoRAs are off for this account." } };
    const profile = writingProfile(context.listed, body, true);
    const names = profile.options?.loras;
    const req = { studioAccount: account };
    const likes = await liked(req, profile);
    return {
      status: 200,
      payload: {
        ok: true,
        ...(await engine.matchLoras({
          signal,
          profile,
          prompt: body?.prompt,
          negative: body?.negative,
          loras: await loras(req, names),
          liked: likes.loras || [],
          writer: writerOf(account),
        })),
      },
    };
  });

  directRoute(app, "POST", "/api/assistant/project-brief", async (account, { body, stop }) => {
    if (!allowed(account, "promptAssistant")) return refuse(403, promptAssistantOff).refusal;
    if (!allowed(account, "dream")) return refuse(403, "Dream is off for this account.").refusal;
    if (!engine) return refuse(503, "The prompt assistant is not configured.").refusal;
    const field = body?.field;
    if (!projectBriefTextFields.includes(field))
      return refuse(400, "Choose a project brief field.").refusal;
    try {
      const { name, brief } = projectPatch({
        ...(body.name && { name: body.name }),
        brief: body.brief,
      });
      const fields = Object.fromEntries(
        projectBriefTextFields.flatMap((key) => (brief?.[key] ? [[key, brief[key]]] : [])),
      );
      const model = await engine.model("rewrite", false, writerOf(account));
      const reply = await engine.chat({
        call: "rewrite",
        model,
        signal: stop,
        messages: [
          {
            role: "system",
            content: promptInstruction("project-brief", {
              maxProjectBrief,
              americanEnglish,
              contentRule: contentRule(false),
            }),
          },
          { role: "user", content: JSON.stringify({ field, name, brief: fields }) },
        ],
      });
      const text = reply.text.trim();
      if (!text || text.length > maxProjectBrief)
        return refuse(422, "The assistant did not return a usable brief field.").refusal;
      return { status: 200, payload: { text } };
    } catch (error) {
      return failure(error);
    }
  });

  // A card's assistant work from its images: name and description ideas and Rate Images in the
  // card editors, and the MCP `cards` tool. Each needs a text model that reads images.
  async function cardImages(account, assetIds, stop, work) {
    if (!allowed(account, "promptAssistant")) return refuse(403, promptAssistantOff).refusal;
    if (!allowed(account, "characters"))
      return refuse(403, "Characters are off for this account.").refusal;
    if (!engine) return refuse(503, "The prompt assistant is not configured.").refusal;
    try {
      if (!(await engine.supportsVision()))
        return refuse(409, "The running text model can't read images.").refusal;
      const images = [];
      for (const id of assetIds) {
        const image = await frame({ studioAccount: account }, String(id || ""));
        if (!image) return refuse(404, "That image is gone.").refusal;
        images.push(image);
      }
      const result = await work(images, allowed(account, "uncensoredModels"));
      return { status: 200, payload: { ok: true, ...result } };
    } catch (error) {
      return failure(error);
    }
  }
  const cardKind = (kind) => (Object.hasOwn(cardKinds, kind) ? kind : null);
  directRoute(app, "POST", "/api/assistant/cards/describe", (account, { body, stop }) => {
    const kind = cardKind(body?.kind);
    if (!kind) return refuse(400, "Name a card kind: characters, outfits or scenes.").refusal;
    return cardImages(account, [body?.assetId], stop, ([image], explicit) =>
      engine.character({ kind, image, explicit, signal: stop }),
    );
  });
  directRoute(app, "POST", "/api/assistant/cards/ideas", (account, { body, stop }) => {
    const kind = cardKind(body?.kind);
    if (!kind) return refuse(400, "Name a card kind: characters, outfits or scenes.").refusal;
    if (!["name", "description"].includes(body?.field))
      return refuse(400, "Ask for names or descriptions.").refusal;
    const ids = Array.isArray(body?.assetIds) ? body.assetIds : [];
    if (!ids.length || ids.length > cardKinds[kind].images.max)
      return refuse(400, `Send 1 to ${cardKinds[kind].images.max} images.`).refusal;
    const avoid = Array.isArray(body?.avoid) ? body.avoid.map(String).slice(0, 20) : [];
    return cardImages(account, ids, stop, (images, explicit) =>
      engine.cardIdeas({
        kind,
        field: body.field,
        images,
        request: String(body?.request || ""),
        avoid,
        explicit,
        signal: stop,
      }),
    );
  });
  // Improve: a card's typed description rewritten to its kind's rules, no image needed.
  directRoute(app, "POST", "/api/assistant/cards/improve", async (account, { body, stop }) => {
    const kind = cardKind(body?.kind);
    if (!kind) return refuse(400, "Name a card kind: characters, outfits or scenes.").refusal;
    const description = String(body?.description || "").trim();
    if (!description) return refuse(400, "Write a description to improve.").refusal;
    if (!allowed(account, "promptAssistant")) return refuse(403, promptAssistantOff).refusal;
    if (!allowed(account, "characters"))
      return refuse(403, "Characters are off for this account.").refusal;
    if (!engine) return refuse(503, "The prompt assistant is not configured.").refusal;
    try {
      const result = await engine.improveCard({
        kind,
        name: String(body?.name || "").trim(),
        description,
        request: String(body?.request || ""),
        explicit: allowed(account, "uncensoredModels"),
        signal: stop,
      });
      return { status: 200, payload: { ok: true, ...result } };
    } catch (error) {
      return failure(error);
    }
  });
  directRoute(app, "POST", "/api/assistant/cards/rate", (account, { body, stop }) => {
    const kind = cardKind(body?.kind);
    if (!kind) return refuse(400, "Name a card kind: characters, outfits or scenes.").refusal;
    const ids = Array.isArray(body?.assetIds) ? body.assetIds : [];
    if (!ids.length || ids.length > cardKinds[kind].images.max)
      return refuse(400, `Rate 1 to ${cardKinds[kind].images.max} images.`).refusal;
    return cardImages(account, ids, stop, (images, explicit) =>
      engine.rateCardImages({ kind, images, explicit, signal: stop }),
    );
  });

  return engine;
}
