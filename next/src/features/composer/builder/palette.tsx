import { Blocks, Dices, Search } from "lucide";
import { createSignal, For, Show } from "solid-js";

import { Button } from "../../../ui/button";
import { Icon } from "../../../ui/icon";
import { TextField } from "../../../ui/text-field";
import { Chip } from "../chip";
import { draft } from "../draft";
import { SECTIONS } from "./catalogue";
import { Phrases, Placed } from "./phrases";
import { sectionOf, segments, surprise } from "./segments";

/** B: one Build chip in the rail. Search every phrase, see and remove what the prompt holds. */
export default function Palette() {
  const [q, setQ] = createSignal("");
  const placed = () => segments(draft().prompt).filter((s) => sectionOf(s) >= 0);
  const match = (p: string) => p.toLowerCase().includes(q().trim().toLowerCase());
  return (
    <Chip
      label="Build"
      text={placed().length ? `Build · ${placed().length}` : "Build"}
      icon={<Icon of={Blocks} />}
      active={!!placed().length}
      class="w-[30rem]"
    >
      {() => (
        <div class="space-y-3">
          <div class="flex items-end gap-2">
            <TextField
              label="Search Phrases"
              hideLabel
              value={q()}
              onChange={setQ}
              placeholder="Search phrases"
              icon={<Icon of={Search} />}
              inputmode="search"
              class="text-base md:text-sm"
            />
            <Button variant="secondary" label="Surprise Me" onClick={surprise}>
              <Icon of={Dices} />
            </Button>
          </div>
          <Show when={placed().length}>
            <div class="space-y-1.5">
              <h3 class="text-xs font-medium text-muted">In the Prompt</h3>
              <div class="flex flex-wrap gap-1.5">
                <For each={placed()}>{(p) => <Placed phrase={p} />}</For>
              </div>
            </div>
          </Show>
          <For each={SECTIONS}>
            {(s) => (
              <Show when={s.phrases.some(match)}>
                <div class="space-y-1.5">
                  <h3 class="text-xs font-medium text-muted">{s.name}</h3>
                  <Phrases label={s.name} phrases={s.phrases.filter(match)} />
                </div>
              </Show>
            )}
          </For>
        </div>
      )}
    </Chip>
  );
}
