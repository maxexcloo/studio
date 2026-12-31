import { untrack } from "solid-js";

import { byName } from "../../lib/lists/sort";
import {
  type ChatModel,
  unavailableModels,
  useChatFamily,
  useChatModels,
} from "../../queries/models/assistant";
import { answered, offered, unanswered } from "../../queries/models/models";
import { familyOrder } from "../../ui/menus/menu-items";
import { GroupedPicker } from "../../ui/pickers/grouped-picker";
import { Choice } from "../../ui/pickers/picker-chip";
import { chatPrefs } from "./chat-prefs";
import { presetSubtitle } from "./chat-presets";

/** Chat models to pick from: a search, the current and recent models, then families A–Z, Other and
 * Cloud, each by name with its presets among them. Picking a preset gives its ID. */
export function ChatModelList(props: { model: string; onPick: (id: string) => void }) {
  const models = useChatModels(),
    family = useChatFamily();
  // Snapshot Recent on open so picking a model never jumps or grows the list while it closes.
  const opened = untrack(() => [props.model, ...chatPrefs.recent]);
  const groups = (q: string): (readonly [string, ChatModel[]])[] => {
    // A model no administrator has reviewed lists only while it is the one chosen.
    const all = offered(answered(models), props.model);
    const find = q.trim().toLowerCase();
    const byId = new Map(all.map((m) => [m.id, m]));
    const recent = new Set(find ? [] : opened);
    // Recent repeats its models under their families, so each family stays whole; a preset lists once.
    const recentList = [...recent]
      .flatMap((id) => byId.get(id) ?? [])
      .filter((m) => !m.member && !m.preset);
    const families = new Map<string, ChatModel[]>();
    for (const m of all.toSorted(byName))
      if (
        !m.member &&
        `${m.name} ${m.preset?.name ?? ""} ${family(m)}`.toLowerCase().includes(find)
      )
        families.set(family(m), [...(families.get(family(m)) ?? []), m]);
    // Where they are all there is, their families say as much.
    const more = all.filter((m) => !m.member && !m.preset).length > recentList.length;
    return [
      ["Recent", more ? recentList : []] as const,
      ...[...families].sort(([a], [b]) => familyOrder(a, b)),
    ].filter(([, list]) => list.length);
  };
  return (
    <GroupedPicker
      label="Search Models"
      groups={groups}
      id={(m) => m.id}
      loading={models.isPending && !unanswered(models)}
      loadingLabel="Loading Models"
      empty={answered(models).length ? "No Matches" : (unavailableModels(models) ?? "No Models")}
    >
      {(m) => (
        <Choice
          on={props.model === m().id}
          description={presetSubtitle(m().name, m().preset?.name)}
          hint={m().preset?.everyone && "Everyone"}
          onClick={() => props.onPick(m().id)}
        >
          <span class="block truncate">{m().name}</span>
        </Choice>
      )}
    </GroupedPicker>
  );
}
