import type { TastePreferenceEditInput, TastePreferences } from "studio-web/types";

import { useProfiles } from "../generation/composer/models";
import { ExclusionsForm, ModelsForm, TasteDialog, TextForm } from "./TasteDialogs";
import { marks } from "./tasteEdit";

type Area = keyof TastePreferences["areas"];
/** Each area by name, A–Z, with what its switch changes; Exclusions apply whatever it says. */
export const areas: [Area, string, string][] = [
  ["chats", "Chats", "Applies to prompts written in chats."],
  ["dream", "Dream", "Applies to ideas. Models, LoRAs and shapes follow your ratings either way."],
  ["writing", "Prompt Writing", "Applies to Improve Prompt and Animate."],
  ["suggestions", "Suggestions", "Applies to ideas in the composer and viewer."],
];
export type Editing = { area: Area } | "exclusions" | "favourites" | "less" | "notes" | null;

/** Taste's editing dialogs: an area's Guidance, Taste Notes, Exclusions and the marked models. */
export function TasteEditors({
  editing,
  own,
  save,
  onClose: close,
}: {
  editing: Editing;
  own: TastePreferences;
  save: (edit: TastePreferenceEditInput) => Promise<unknown>;
  onClose: () => void;
}) {
  const { profiles } = useProfiles();
  const area =
    editing && typeof editing === "object" && areas.find(([key]) => key === editing.area);
  const list = editing === "favourites" || editing === "less" ? editing : null;
  return (
    <>
      <TasteDialog title={area ? `${area[1]} Guidance` : ""} opened={!!area} onClose={close}>
        {area && (
          <TextForm
            label="Guidance"
            description="Sent with this area's work whether or not it uses your taste, after your Exclusions."
            initial={own.areas[area[0]].guidance}
            maxLength={300}
            save={(guidance) => save({ areas: { [area[0]]: { guidance } } })}
            onClose={close}
          />
        )}
      </TasteDialog>
      <TasteDialog title="Edit Taste Notes" opened={editing === "notes"} onClose={close}>
        <TextForm
          label="Taste Notes"
          description="What you want Studio to favour, in your own words."
          initial={own.notes}
          maxLength={2000}
          save={(notes) => save({ notes })}
          onClose={close}
        />
      </TasteDialog>
      <TasteDialog title="Edit Exclusions" opened={editing === "exclusions"} onClose={close}>
        <ExclusionsForm
          initial={own.exclusions ?? []}
          save={(next) =>
            save({
              exclusions: {
                add: next.filter((value) => !own.exclusions?.includes(value)),
                remove: (own.exclusions ?? []).filter((value) => !next.includes(value)),
              },
            })
          }
          onClose={close}
        />
      </TasteDialog>
      <TasteDialog
        title={list === "less" ? "Edit Prefer Less" : "Edit Favourites"}
        opened={!!list}
        onClose={close}
      >
        {list && (
          <ModelsForm
            label={list === "less" ? "Prefer Less" : "Favourites"}
            initial={own[list].models ?? []}
            options={profiles.map((profile) => ({ value: profile.id, label: profile.name }))}
            save={(next) => {
              const current = own[list].models ?? [];
              return save({
                [list]: {
                  add: marks(
                    "models",
                    next.filter((id) => !current.includes(id)),
                  ),
                  remove: marks(
                    "models",
                    current.filter((id) => !next.includes(id)),
                  ),
                },
              });
            }}
            onClose={close}
          />
        )}
      </TasteDialog>
    </>
  );
}
