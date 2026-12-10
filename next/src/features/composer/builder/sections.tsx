import { createSignal } from "solid-js";

import { TabList } from "../../../ui/tabs";
import { SECTIONS } from "./catalogue";
import { Phrases } from "./phrases";
import { inSection } from "./segments";

/** A: the reference's stepper. Section tabs with counts, one section's phrases at a time. */
export default function Sections() {
  const [tab, setTab] = createSignal(SECTIONS[1]!.id);
  const index = () => SECTIONS.findIndex((s) => s.id === tab());
  const filled = () => SECTIONS.filter((_, i) => inSection(i).length).length;
  return (
    <section aria-label="Prompt Builder" class="space-y-2 rounded-lg bg-default/50 p-2">
      <div class="flex items-center justify-between px-1 text-xs text-muted">
        <span class="font-medium text-foreground">Build</span>
        <span class="tabular-nums">
          {filled()} of {SECTIONS.length} Sections
        </span>
      </div>
      <TabList
        label="Prompt Sections"
        value={tab()}
        onChange={setTab}
        options={SECTIONS.map((s, i) => ({
          value: s.id,
          label: s.name,
          count: inSection(i).length || undefined,
        }))}
      />
      <Phrases label={SECTIONS[index()]!.name} phrases={SECTIONS[index()]!.phrases} />
    </section>
  );
}
