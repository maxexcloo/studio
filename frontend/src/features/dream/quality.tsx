import { ScanSearch } from "lucide";
import { For, Show } from "solid-js";

import type { DreamModelQuality, DreamQualityFinding } from "../../api/types.gen";
import { sortedBy } from "../../lib/sort";
import { useQuality } from "../../queries/dream";
import { Empty } from "../../ui/empty";
import { Group, RecordRow } from "../../ui/group";
import { type Stat, StatTable } from "../../ui/stat-table";

const mark = (label: string, value: number): Stat => [label, value.toFixed(1), value];
const marks = (m: DreamModelQuality): Stat[] => [
  ["Images", String(m.checked), m.checked],
  mark("Overall", m.overall),
  mark("Artefacts", m.artefacts),
  mark("Anatomy", m.anatomy),
  // Images checked before placement was marked leave a model without it.
  m.placement ? mark("Placement", m.placement) : ["Placement", "", 0],
  mark("Text", m.lettering),
  mark("Sharpness", m.sharpness),
  mark("Composition", m.composition),
  mark("Prompt", m.adherence),
];

/** Which of a model's images marked higher, as the end of "Marks 1.4 higher …". */
const BETTER: Record<string, string> = {
  large: "above 1 MP",
  long: "from prompts of 100 words or more",
  loras: "with LoRAs",
  "no-loras": "without LoRAs",
  short: "from prompts under 100 words",
  small: "at about 1 MP",
};
const finding = (f: DreamQualityFinding) =>
  `Marks ${f.gap.toFixed(1)} higher ${BETTER[f.better]}: ${f.of} images against ${f.others}.`;

/** Quality: how Dream's own checks mark each model's images, and the settings that mark apart. */
export function Quality() {
  const quality = useQuality();
  const models = () => sortedBy(quality.data?.models, (m) => m.modelName);
  const found = () => models().filter((m) => m.findings?.length);
  const misplaced = () => models().filter((m) => m.faults?.length);
  return (
    <Show
      when={quality.isPending || models().length}
      fallback={
        <Empty
          icon={ScanSearch}
          hint="Dream's images over 30 days, each marked from 1 to 10 by the vision model, show here."
        >
          No Images Checked
        </Empty>
      }
    >
      <Group
        title="Marks"
        hint="Dream's images over 30 days, each marked from 1 to 10 by the vision model."
      >
        <StatTable
          sorted="Name"
          rows={models().map((m) => ({ key: m.model, name: m.modelName, stats: marks(m) }))}
        />
      </Group>
      <Show when={found().length}>
        <Group title="What Works" hint="Settings whose images marked a point or more apart.">
          <For each={found()} keyed={(m) => m.model}>
            {(m) => (
              <RecordRow
                name={m().modelName}
                meta={m().findings!.map(finding).join(" ")}
                wrapMeta
              />
            )}
          </For>
        </Group>
      </Show>
      <Show when={misplaced().length}>
        <Group title="Placement Faults" hint="The worst ways each model placed people.">
          <For each={misplaced()} keyed={(m) => m.model}>
            {(m) => <RecordRow name={m().modelName} meta={m().faults!.join(" · ")} wrapMeta />}
          </For>
        </Group>
      </Show>
    </Show>
  );
}
