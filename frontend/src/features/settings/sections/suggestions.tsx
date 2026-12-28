import { Lightbulb, X } from "lucide";
import { lazy, Loading, Show } from "solid-js";

import { count } from "../../../lib/format";
import { undoable } from "../../../lib/undo";
import { useSuggest } from "../../../queries/dream-projects";
import { hasPlugin, useMe } from "../../../queries/settings";
import { useClearSuggestions, useSuggestionCounts } from "../../../queries/suggestions";
import { useTaste } from "../../../queries/taste";
import { Button } from "../../../ui/button";
import { Empty } from "../../../ui/empty";
import { Icon } from "../../../ui/icon";
import { Toolbar } from "../../../ui/toolbar";

const DreamSuggestions = lazy(() =>
  import("../../dream/waiting").then((m) => ({ default: m.DreamSuggestions })),
);
const TasteSuggestions = lazy(() =>
  import("../../taste/suggestions").then((m) => ({
    default: m.TasteSuggestions,
  })),
);

/** Suggestions: all that waits for a decision, Dream's projects and changes to them, then Taste's. */
export default function Suggestions() {
  const me = useMe();
  const taste = useTaste();
  const waiting = useSuggestionCounts();
  const suggest = useSuggest();
  const clear = useClearSuggestions((cleared, restore) =>
    undoable(`Cleared ${count(cleared, "Suggestion")}`, restore),
  );
  const tidyUps = () => taste.data?.suggestions ?? [];
  return (
    <div class="flex w-full flex-1 flex-col space-y-5 pb-8">
      <Toolbar
        noun="Suggestions"
        tools={
          <Show when={waiting().projects || tidyUps().length}>
            <Button
              variant="ghost"
              label="Clear Suggestions"
              title="Clear Suggestions · Words to avoid wait for an answer."
              disabled={clear.isPending}
              onClick={() =>
                clear.mutate({
                  proposals: waiting().projects > 0,
                  tidyUps: tidyUps(),
                })
              }
            >
              <Icon of={X} />
            </Button>
          </Show>
        }
        primary={
          <Show when={hasPlugin(me, "dream")}>
            <Button
              variant="secondary"
              title="Looks for projects and changes to them."
              disabled={suggest.isPending}
              onClick={() => suggest.mutate()}
            >
              <Icon of={Lightbulb} />
              Suggest Now
            </Button>
          </Show>
        }
      />
      <Show when={waiting().all} fallback={<Empty>No Suggestions</Empty>}>
        <Loading>
          <Show when={waiting().projects}>
            <DreamSuggestions />
          </Show>
          <Show when={waiting().taste}>
            <TasteSuggestions suggestions={tidyUps()} />
          </Show>
        </Loading>
      </Show>
    </div>
  );
}
