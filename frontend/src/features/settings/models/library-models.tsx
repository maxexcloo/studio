import { useQuery } from "@tanstack/solid-query";
import { createSignal, Show } from "solid-js";

import { settingsQueries } from "../../../data/cache/settings";
import { useModelNameOrId } from "../../../queries/models/models";
import { type Stat, Stats } from "../../../ui/rows/stat-table";
import { Placed } from "../../config/placed";
import { Models } from "../../library/models/models";
import { BenchmarkDialog, useModelBenchmarks } from "../monitoring/benchmarks";

/** Whether anyone is here, and the model Studio's background work uses now. */
function AssistantNow() {
  const status = useQuery(() => ({ ...settingsQueries.assistant(), refetchInterval: 60_000 }));
  const modelName = useModelNameOrId();
  const facts = (): Stat[] => {
    const now = status.data;
    if (!now?.model) return [];
    return [
      ["Now", now.away ? "Away" : "Here"],
      ["Model", now.name || modelName(now.model)],
      ["Tasks Done Today", now.away ? String(now.done) : undefined],
    ];
  };
  return (
    <Show when={facts().length}>
      <div class="px-4 py-2">
        <Stats stats={facts()} />
      </div>
    </Show>
  );
}

/** Administration › Models: Studio's model for each role, A–Z, which a person's own under Settings › Models goes before, then what its background work uses now. */
const Roles = () => (
  <Placed section="models" trail={{ "Default Models": () => <AssistantNow /> }} />
);

/** Administration › Models: the Library's models under Studio's choice for each role, with Performance's dialog to benchmark them. */
export function LibraryModels() {
  const [picked, setPicked] = createSignal<string[]>([]);
  const [open, setOpen] = createSignal(false);
  const benchmarks = useModelBenchmarks((ids) => {
    setPicked(ids);
    setOpen(true);
  });
  return (
    <>
      <Models roles={<Roles />} benchmarks={benchmarks} />
      <BenchmarkDialog open={open()} onOpenChange={setOpen} models={picked()} />
    </>
  );
}
