import type { TastePreferenceEditInput, TasteProfile } from "../../api/types.gen";
import { hasPlugin, useMe } from "../../queries/settings";
import { Chips } from "../../ui/chips";
import { Group } from "../../ui/group";
import { Side } from "./side";

/** Each area's ID, label and the plugin it belongs to. */
const AREAS: [string, string, string][] = [
  ["chats", "Chats", "chat"],
  ["dream", "Dream", "dream"],
  ["suggestions", "Suggestions", "chat"],
  ["writing", "Prompt Writing", "chat"],
];

/** Likes and dislikes in the person's words, with their models and LoRAs, and where Studio uses them. */
export function TastePreferences(props: {
  prefs: TasteProfile["preferences"];
  onSave: (patch: TastePreferenceEditInput) => void;
}) {
  const me = useMe();
  // An area is offered only where its plugin runs; one not offered keeps its saved choice.
  const areas = () => AREAS.filter(([, , plugin]) => hasPlugin(me, plugin));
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
      <Group
        title="Use Taste In"
        hint="Where your likes, dislikes and learnt taste apply. Never and learnt avoidances apply everywhere."
      >
        <div class="py-4">
          <Chips
            label="Use Taste In"
            options={areas().map(([, l]) => l)}
            value={areas()
              .filter(([a]) => props.prefs.areas?.includes(a))
              .map(([, l]) => l)}
            onChange={(labels) =>
              props.onSave({
                areas: AREAS.filter(([a, l]) =>
                  areas().some(([x]) => x === a)
                    ? labels.includes(l)
                    : props.prefs.areas?.includes(a),
                ).map(([a]) => a),
              })
            }
          />
        </div>
      </Group>
    </>
  );
}
