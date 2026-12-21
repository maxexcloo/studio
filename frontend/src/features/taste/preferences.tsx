import type {
  TastePreferenceEditInput,
  TasteProfile,
} from "../../api/types.gen";
import { Chips } from "../../ui/chips";
import { Group } from "../../ui/group";
import { Side } from "./side";

const AREAS: [string, string][] = [
  ["chats", "Chats"],
  ["dream", "Dream"],
  ["suggestions", "Suggestions"],
  ["writing", "Prompt Writing"],
];

/** Likes and dislikes in the person's words, with their models and LoRAs, and where Studio uses them. */
export function TastePreferences(props: {
  prefs: TasteProfile["preferences"];
  onSave: (patch: TastePreferenceEditInput) => void;
}) {
  return (
    <>
      <Side
        title="Likes"
        side={props.prefs.likes}
        placeholder="Soft natural light, coastlines, film photography…"
        onSave={(likes) => props.onSave({ likes })}
      />
      <Side
        title="Dislikes"
        side={props.prefs.dislikes}
        placeholder="Oversaturated colour, text in images…"
        onSave={(dislikes) => props.onSave({ dislikes })}
      />
      <Group title="Use Taste In">
        <div class="py-4">
          <Chips
            label="Use Taste In"
            options={AREAS.map(([, l]) => l)}
            value={AREAS.filter(([a]) => props.prefs.areas?.includes(a)).map(
              ([, l]) => l,
            )}
            onChange={(labels) =>
              props.onSave({
                areas: AREAS.filter(([, l]) => labels.includes(l)).map(
                  ([a]) => a,
                ),
              })
            }
          />
        </div>
      </Group>
    </>
  );
}
