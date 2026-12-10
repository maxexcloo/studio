import { Dices, Plus, Shuffle } from "lucide";
import { createSignal, For, Show } from "solid-js";

import { Button } from "../../../ui/button";
import { Icon } from "../../../ui/icon";
import { draft } from "../draft";
import { PACKS, SECTIONS } from "./catalogue";
import { Phrases, Placed } from "./phrases";
import { inSection, replace, sectionOf, segments, shuffle, surprise } from "./segments";

/** C: the prompt as a recipe. A row per section with its phrases, Add and Shuffle, plus packs. */
export default function Recipe() {
  const [open, setOpen] = createSignal(-1);
  const own = () => segments(draft().prompt).filter((s) => sectionOf(s) < 0);
  return (
    <section aria-label="Prompt Recipe" class="space-y-1 rounded-lg bg-default/50 p-2">
      <div
        role="group"
        aria-label="Packs"
        class="-mx-2 flex items-center gap-1.5 overflow-x-auto px-2 pb-1 [scrollbar-width:none]"
      >
        <Button variant="secondary" size="sm" class="shrink-0 rounded-full" onClick={surprise}>
          <Icon of={Dices} />
          Surprise Me
        </Button>
        <For each={PACKS}>
          {(p) => (
            <Button
              variant="tertiary"
              size="sm"
              class="shrink-0 rounded-full"
              onClick={() => replace(p.phrases)}
            >
              {p.name}
            </Button>
          )}
        </For>
      </div>
      <For each={SECTIONS}>
        {(s, i) => (
          <div class="border-t border-border/60 pt-1 first:border-0">
            <div class="flex min-h-11 items-center gap-2 md:min-h-9">
              <span class="w-16 shrink-0 text-xs font-medium text-muted">{s.name}</span>
              <div class="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                <Show when={i() === 0 && own().length}>
                  <span class="truncate text-sm">{own().join(", ")}</span>
                </Show>
                <For each={inSection(i())}>{(p) => <Placed phrase={p} />}</For>
                <Show when={!inSection(i()).length && !(i() === 0 && own().length)}>
                  <span class="text-sm text-muted">Any</span>
                </Show>
              </div>
              <Button
                variant="ghost"
                size="sm"
                label={`Shuffle ${s.name}`}
                onClick={() => shuffle(i())}
              >
                <Icon of={Shuffle} />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                label={`Add ${s.name}`}
                aria-expanded={open() === i() ? "true" : "false"}
                onClick={() => setOpen(open() === i() ? -1 : i())}
              >
                <Icon of={Plus} />
              </Button>
            </div>
            <Show when={open() === i()}>
              <div class="pt-1 pb-2">
                <Phrases label={s.name} phrases={s.phrases} />
              </div>
            </Show>
          </div>
        )}
      </For>
    </section>
  );
}
