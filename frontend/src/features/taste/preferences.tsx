import { Show } from "solid-js";

import type { TastePreferenceEditInput, TasteProfile } from "../../api/types.gen";
import { hasPlugin, useMe } from "../../queries/settings";
import { Chips } from "../../ui/chips";
import { Group } from "../../ui/group";
import { Rule, Side } from "./side";

/** Each area's ID, label and the plugin it belongs to. */
const AREAS: [string, string, string][] = [
  ["chats", "Chats", "chat"],
  ["dream", "Dream", "dream"],
  ["writing", "Prompt Writing", "chat"],
  ["suggestions", "Suggestions", "chat"],
];

type Props = {
  prefs: TasteProfile["preferences"];
  onSave: (patch: TastePreferenceEditInput) => void;
};

/** Always and Never: rules for every prompt Studio writes, wherever taste applies or not. */
export function PromptRules(props: Props) {
  return (
    <>
      <Rule title="Always" side={props.prefs.likes} onSave={(likes) => props.onSave({ likes })} />
      <Rule
        title="Never"
        side={props.prefs.dislikes}
        onSave={(dislikes) => props.onSave({ dislikes })}
      />
    </>
  );
}

/** Where taste applies, then likes and dislikes in the person's words, with their models and LoRAs. */
export function TastePreferences(props: Props) {
  const me = useMe();
  // An area is offered only where its plugin runs; one not offered keeps its saved choice.
  const areas = () => AREAS.filter(([, , plugin]) => hasPlugin(me, plugin));
  return (
    <>
      {/* The full width of a two-column dialog, above Likes and Dislikes. */}
      <Show when={areas().length}>
        <div class="md:col-span-2">
          <Group title="Use Taste In">
            <div class="py-3">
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
        </div>
      </Show>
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
    </>
  );
}
