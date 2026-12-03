import { characterProfiles } from "../../shared/characters.ts";
import { compareVariants } from "../../shared/compare.ts";
import {
  pictureSlots,
  profileBackendLabels,
  slotMedia,
  withReferenceMode,
} from "../../shared/profiles.ts";
import type { ModelProfile } from "../model/models.ts";
import { mcpControls } from "./controls.js";
import type { GenerateInput } from "./generation-requests.ts";
import type { McpMedia } from "./media.ts";
import { namedInTier, referenceCount } from "./models.ts";
import { briefLine, type createChatChoices, projectTargets } from "./project.ts";
import {
  asksForCloud,
  chooseProfile,
  localUnlessAsked,
  profileFromRequest,
  profilesForTier,
} from "./tiers.ts";

type Target = {
  profile: ModelProfile;
  note?: string;
  chosen?: "request" | "chat" | "studio" | "project";
};

/** Studio's usual pick; with several to choose from, the note says which, and where it gave way to the other side. */
const picked = ({
  pool,
  profile,
  note,
}: {
  pool: readonly ModelProfile[];
  profile: ModelProfile;
  note?: string;
}) => ({
  profile,
  note: `${pool.length < 2 ? "" : `Chose ${profile.label || profile.id}, the default. `}${note || ""}`,
});

export async function selectGenerationModels(
  media: McpMedia,
  owner: string,
  {
    args,
    axis,
    characters,
    choices,
    compareLoras,
    constraintNote,
    each_profile,
    exclusions,
    kind,
    profile_ids,
    project,
    remembered,
    request,
    requestedTier,
    review,
    waitingNote,
    wanted,
  }: Pick<GenerateInput, "each_profile" | "kind" | "profile_ids" | "request"> & {
    args: Pick<
      GenerateInput,
      | "audio_reference_ids"
      | "loras"
      | "mask_asset_id"
      | "mask_selection"
      | "profile_id"
      | "reference_asset_ids"
      | "video_reference_ids"
    >;
    axis: string;
    characters: number;
    choices: ReturnType<ReturnType<typeof createChatChoices>["read"]>;
    compareLoras?: boolean;
    constraintNote: string;
    exclusions: string[];
    project: (Parameters<typeof projectTargets>[0] & Parameters<typeof briefLine>[0]) | null;
    remembered: { kept: string[] };
    requestedTier?: GenerateInput["tier"];
    review(key: string): boolean;
    waitingNote: string;
    wanted?: GenerateInput["tier"];
  },
) {
  // A character needs a model that takes references; its images then fill what room each has.
  const references = (args.reference_asset_ids?.length || 0) + characters;
  const several = Boolean(profile_ids || each_profile);
  const masks =
    args.mask_selection || args.mask_asset_id
      ? (candidate: ModelProfile) => {
          const active = media.runProfile(candidate, {
            references: true,
            loras: Boolean(args.loras?.length || compareLoras),
          });
          return Boolean(mcpControls(withReferenceMode(active)).mask_selection);
        }
      : undefined;
  // Video and audio references need a model with that many video and audio slots.
  const clips = { video: args.video_reference_ids || [], audio: args.audio_reference_ids || [] };
  const holdsClips = (candidate: ModelProfile) =>
    Object.entries(clips).every(
      ([kind, ids]) =>
        (candidate.mediaInputs || []).filter((slot) => slotMedia(slot) === kind).length >=
        ids.length,
    );
  const eligible =
    masks || clips.video.length || clips.audio.length
      ? (candidate: ModelProfile) => masks?.(candidate) !== false && holdsClips(candidate)
      : undefined;
  // Cloud (Grok) profiles only when the user asks for Grok or the cloud.
  const cloud = asksForCloud(request);
  // A model named by profile_id or in the request is used even for a character.
  let modelNamed = args.profile_id !== undefined;
  let targets: Target[];
  if (profile_ids) {
    const profiles = await media.profiles(kind || "all", owner);
    targets = profile_ids.map((value) => namedInTier(profiles, value, wanted));
  } else if (each_profile) {
    const local = localUnlessAsked(await media.profiles(kind || "image", owner), { request });
    targets = (wanted ? profilesForTier(local, wanted) : local)
      .filter(
        (profile) =>
          pictureSlots(profile.mediaInputs).length >= references &&
          pictureSlots(profile.mediaInputs).filter((slot) => slot.required).length <= references &&
          eligible?.(profile) !== false,
      )
      .map((profile) => ({ profile, note: "" }));
    if (!targets.length)
      throw new Error(
        `No ready ${kind || "image"} profile${wanted ? ` in tier ${wanted}` : ""}. Call models to see what is ready.`,
      );
  } else {
    // A model the request names ("fast moss") counts as its profile_id when the chat left it out.
    const fromRequest =
      args.profile_id === undefined && request && !args.loras?.length
        ? profileFromRequest(
            localUnlessAsked(await media.profiles(kind || "image", owner), { request }),
            request,
            requestedTier,
          )
        : null;
    const fits = fromRequest && pictureSlots(fromRequest.profile.mediaInputs).length >= references;
    if (fits) {
      modelNamed = true;
      if (!requestedTier && wanted)
        remembered.kept = remembered.kept.filter((choice) => choice !== wanted);
    }
    // The model this chat chose earlier, unless this call names another, a tier or a character.
    const keptId = choices[kind || "image"]?.profile_id;
    let keptModel = null;
    if (args.profile_id === undefined && !fits && keptId && !requestedTier && !characters)
      try {
        const candidate = namedInTier(
          localUnlessAsked(await media.profiles(kind || "all", owner), { request }),
          keptId,
        );
        const profile = media.runProfile(candidate.profile, {
          references: references > 0,
          loras: Boolean(args.loras?.length),
        });
        const active = references ? withReferenceMode(profile) : profile;
        const { max, required } = referenceCount(active);
        if (
          references >= required &&
          references <= max &&
          eligible?.(candidate.profile) !== false
        ) {
          keptModel = candidate;
          remembered.kept.push(candidate.profile.label || keptId);
        }
      } catch {
        // Gone or no longer granted: Studio picks as usual.
      }
    targets = [
      args.profile_id === undefined
        ? fits
          ? { ...fromRequest, chosen: "request" }
          : keptModel
            ? { ...keptModel, chosen: "chat" }
            : {
                ...picked(
                  await media.choices(owner, {
                    kind,
                    tier: wanted,
                    references,
                    loras: args.loras || [],
                    cloud,
                    eligible,
                  }),
                ),
                chosen: "studio",
              }
        : {
            ...namedInTier(await media.profiles(kind || "all", owner), args.profile_id, wanted),
            chosen: "request",
          },
    ];
  }
  // A character keeps its identity only on a model that edits with references (an img2img start
  // image carries its pose and layout over), best on a family that keeps characters: without a
  // named model, Studio picks from those first (characterProfiles), in the wanted tier.
  if (characters && !modelNamed && !several && (kind || "image") === "image") {
    const defaultId = (await media.catalogue(owner)).defaults?.imageModel;
    const ranked = characterProfiles(
      localUnlessAsked(await media.profiles("image", owner), { request }).filter(
        (profile) => eligible?.(profile) !== false,
      ),
      [defaultId],
    );
    for (const pool of [ranked.filter((profile) => profile.keepsCharacters), ranked]) {
      try {
        const editor = chooseProfile(pool, {
          kind: "image",
          tier: wanted,
          references: characters,
          defaultId,
        });
        targets = [{ profile: editor, note: "", chosen: "studio" }];
        break;
      } catch {
        // None in reach (or in the tier): the next pool, else the usual pick, whose reply says img2img.
      }
    }
  }
  let projectNote = waitingNote;
  if (project) {
    const kept = projectTargets(project, targets, await media.profiles("all", owner), {
      references,
      eligible,
    });
    targets = kept.targets.map((target) =>
      "chosen" in target && target.chosen ? target : { ...target, chosen: "project" },
    );
    projectNote = `${waitingNote}${constraintNote}${kept.note}${briefLine(project)}`;
  }
  if (remembered.kept.length)
    projectNote = `Kept from earlier: ${remembered.kept.join(", ")}. ${projectNote}`;
  if (exclusions.length && review(`exclusions:${JSON.stringify(exclusions)}`))
    projectNote = `The user excludes these subjects, props or settings: ${exclusions.join(", ")}. Leave them and anything equivalent out of positive prompts; Studio removes any a prompt names and says what it removed. Keep the user's own wording and vary only details they left open. ${projectNote}`;
  if (axis && targets.some(({ profile }) => !mcpControls(profile).seed))
    throw new Error("These models cannot hold a seed for a controlled comparison.");
  if (axis && several && targets.length < compareVariants.min)
    throw new Error(`Compare at least ${compareVariants.min} models.`);
  // Each target as the backend its run uses, whose sizes and slots then apply; a combined
  // profile's reply names it for a run with LoRAs or one that leaves the default backend.
  targets = targets.map((target) => {
    const profile: ModelProfile = media.runProfile(target.profile, {
      references: references > 0,
      loras: Boolean(args.loras?.length || compareLoras),
    });
    const moved = profile.backend !== target.profile.backend;
    const backend =
      target.profile.backend && (args.loras?.length || moved)
        ? `${profile.label || profile.id} runs on ${profileBackendLabels[profile.backend ?? ""] || profile.backend}${args.loras?.length ? " with LoRAs" : references ? " with references" : ""}${profile.ready === false ? `, which isn't ready${profile.readyReason ? ` (${profile.readyReason})` : ""}` : ""}. `
        : "";
    return { ...target, profile, note: `${target.note || ""}${backend}` };
  });
  return { targets, modelNamed, projectNote, references };
}
