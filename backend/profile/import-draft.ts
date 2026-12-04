import { familiesFromMetadata } from "../lora/info.ts";
import { catalogueDownloadsForFile } from "../model/catalogue-downloads.ts";
import { familyFromName, refinedFamily } from "../model/family-catalogue.ts";
import { draftedProfile } from "../prompting/assistant.ts";
import { draftProfileFromImport } from "./drafts.ts";
import {
  createEditableProfile,
  listEditableProfiles,
  profileIdTaken,
  readEditableProfile,
  validateProfileText,
} from "./editor.ts";
import { guideStore } from "./store.ts";

/**
 * A checkpoint or diffusion model import's AI-drafted profile and guide (profile/drafts.ts): the
 * nearest same-family profile as template, parts through Download Missing, checked against
 * ComfyUI's object_info (`info()`) before it is written. Administrators only until approved.
 * `engine` is the prompt assistant that drafts it.
 */
type DraftArgs = Parameters<typeof draftProfileFromImport>;

export async function draftCheckpointProfile(
  record: DraftArgs[0],
  options: DraftArgs[1],
  { engine, info }: Pick<DraftArgs[2], "engine" | "info">,
) {
  return draftProfileFromImport(record, options, {
    templates: () =>
      listEditableProfiles()
        .filter((item) => item.readable)
        .map((item) => {
          try {
            return { ...item, raw: JSON.parse(readEditableProfile(item.id).text) };
          } catch {
            return null;
          }
        })
        .filter((item) => item !== null),
    info,
    // A base model's families as the file's name narrows them (MiniMax H3 Image from MiniMax H3).
    families: (baseModel, file) =>
      familiesFromMetadata({ base_model: String(baseModel || "") }).map((id) =>
        refinedFamily(id, file),
      ),
    familyFromName: (file) => familyFromName(file),
    taken: profileIdTaken,
    downloadsFor: catalogueDownloadsForFile,
    engine,
    draftedProfile,
    validate: validateProfileText,
    create: (id, text, { by }) =>
      createEditableProfile(id, text, {
        by,
        origin: "ai",
        aiDrafted: true,
        info: null,
        note: `Drafted from import ${record.id}`,
      }),
    guides: guideStore(),
  });
}
