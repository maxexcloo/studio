import { Show } from "solid-js";

import { hasPlugin, useMe } from "../../../queries/settings";
import { Empty } from "../../../ui/empty";
import { Suggestions as DreamSuggestions } from "../../dream/suggestions";
import { TasteSuggestions, useTasteSuggestions } from "../../taste/suggestions";

/** Suggestions: Taste's tidy-ups of its own lists, then Dream's for projects; with Dream off, Taste's alone. */
export default function Suggestions() {
  const me = useMe();
  const taste = useTasteSuggestions();
  const tidy = () => (hasPlugin(me, "taste") ? <TasteSuggestions /> : undefined);
  return (
    <Show
      when={hasPlugin(me, "dream")}
      fallback={
        <div class="flex w-full flex-1 flex-col space-y-3 pb-8">
          <Show when={taste().length} fallback={<Empty>No Suggestions</Empty>}>
            <p class="text-sm text-muted">Nothing changes until you accept it.</p>
            {tidy()}
          </Show>
        </div>
      }
    >
      <DreamSuggestions others={tidy()} otherCount={hasPlugin(me, "taste") ? taste().length : 0} />
    </Show>
  );
}
