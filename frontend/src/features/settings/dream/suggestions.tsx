import { Lightbulb, ListX } from "lucide";
import { lazy, Loading, Show } from "solid-js";

import { count } from "../../../lib/values/format";
import { hasPlugin, useMe } from "../../../queries/account/settings";
import { useClearSuggestions, useSuggestionCounts } from "../../../queries/plugins/suggestions";
import { useTaste } from "../../../queries/plugins/taste";
import { Toolbar } from "../../../ui/bars/toolbar";
import { Button } from "../../../ui/buttons/button";
import { Empty } from "../../../ui/marks/empty";
import { Icon } from "../../../ui/marks/icon";
import { undoable } from "../../../ui/notices/undo";
import { useSuggest } from "../../dream/queries/projects";

const DreamSuggestions = lazy(() =>
  import("../../dream/projects/waiting").then((m) => ({ default: m.DreamSuggestions })),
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
    <>
      <Toolbar
        noun="Suggestions"
        tools={
          <Show when={waiting().projects || tidyUps().length}>
            <Button
              variant="ghost"
              label="Clear Suggestions"
              title="Clear Suggestions · Words to avoid wait for an answer."
              onClick={() =>
                // A copy, as hiding the cards empties the list itself before their requests go.
                void clear({ proposals: waiting().projects > 0, tidyUps: [...tidyUps()] })
              }
            >
              <Icon of={ListX} />
            </Button>
          </Show>
        }
        primary={
          <Show when={hasPlugin(me, "dream")}>
            <Button
              variant="secondary"
              title="Looks for projects and changes to them."
              pending={suggest.isPending}
              onClick={() => suggest.mutate()}
            >
              <Icon of={Lightbulb} />
              Suggest Now
            </Button>
          </Show>
        }
      />
      <Show when={!waiting().all}>
        <Empty>No Suggestions</Empty>
      </Show>
      <Loading>
        {/* Stays once its last card goes, as its form may still be closing. */}
        <Show when={hasPlugin(me, "dream")}>
          <DreamSuggestions />
        </Show>
        <Show when={waiting().taste}>
          <TasteSuggestions suggestions={tidyUps()} />
        </Show>
      </Loading>
    </>
  );
}
