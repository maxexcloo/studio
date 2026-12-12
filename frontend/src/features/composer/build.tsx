import { Blocks, Dices, Search, X } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";

import { useLibraryItems } from "../../queries/library";
import { Button } from "../../ui/button";
import { Chips } from "../../ui/chips";
import { Empty } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { TextField } from "../../ui/text-field";
import { Chip } from "./chip";
import { draft } from "./draft";
import {
  catalogue,
  replace,
  SECTIONS,
  sectionOf,
  segments,
  surprise,
  toggle,
  type Catalogue,
} from "./phrases";

/** Build: Library's phrases and packs by section, each a tap that adds or replaces prompt text. */
export function BuildChip() {
  const phrases = useLibraryItems(() => "phrases");
  const packs = useLibraryItems(() => "packs");
  const cat = createMemo(() => catalogue(phrases.data ?? [], packs.data ?? []));
  const segs = () => segments(cat(), draft().prompt);
  const placed = () => segs().filter((s) => sectionOf(cat(), s) >= 0).length;
  return (
    <Show when={cat().phrases.length || cat().packs.length}>
      <Chip
        label="Build"
        text={placed() ? `Build · ${placed()}` : "Build"}
        icon={<Icon of={Blocks} />}
        active={!!placed()}
        class="w-128"
      >
        {() => <Picker cat={cat()} segs={segs()} />}
      </Chip>
    </Show>
  );
}

function Picker(props: { cat: Catalogue; segs: string[] }) {
  const [q, setQ] = createSignal("");
  const match = (...texts: string[]) =>
    texts.some((t) => t.toLowerCase().includes(q().trim().toLowerCase()));
  const packs = () => props.cat.packs.filter((p) => match(p.name, ...p.parts.map((x) => x.phrase)));
  const has = (phrase: string) => props.segs.some((s) => s.toLowerCase() === phrase.toLowerCase());
  let root!: HTMLDivElement;
  return (
    // About half the screen, with search and the prompt held above the phrases as they scroll.
    <div ref={root} tabindex={-1} class="flex max-h-[min(50dvh,30rem)] flex-col gap-3 outline-none">
      <div class="flex items-end gap-2">
        <TextField
          label="Search Phrases"
          hideLabel
          value={q()}
          onChange={setQ}
          placeholder="Search phrases"
          icon={<Icon of={Search} />}
          inputmode="search"
          class="text-sm pointer-coarse:text-base"
        />
        <Button variant="secondary" label="Surprise Me" onClick={() => surprise(props.cat)}>
          <Icon of={Dices} />
        </Button>
      </div>
      <Prompt cat={props.cat} segs={props.segs} onRemove={() => root.focus()} />
      <div class="-mx-1 min-h-0 space-y-3 overflow-y-auto overscroll-contain px-1 pb-1">
        <Show when={packs().length}>
          <Group title="Packs">
            <div role="group" aria-label="Packs" class="flex flex-wrap gap-1.5">
              <For each={packs()}>
                {(p) => (
                  <Button
                    variant="tertiary"
                    size="sm"
                    class="pointer-coarse:min-h-11"
                    onClick={() => replace(props.cat, p.parts)}
                  >
                    {p.name}
                  </Button>
                )}
              </For>
            </div>
          </Group>
        </Show>
        <For each={SECTIONS}>
          {(s, i) => {
            const shown = () =>
              props.cat.phrases.filter((p) => p.section === i() && match(p.label, p.phrase));
            return (
              <Show when={shown().length}>
                <Group title={s.name}>
                  <Chips
                    label={s.name}
                    options={shown().map((p) => p.label)}
                    value={shown()
                      .filter((p) => has(p.phrase))
                      .map((p) => p.label)}
                    onChange={(labels) => {
                      const flipped = shown().find(
                        (p) => labels.includes(p.label) !== has(p.phrase),
                      );
                      if (flipped) toggle(props.cat, flipped);
                    }}
                  />
                </Group>
              </Show>
            );
          }}
        </For>
        <Show when={!packs().length && !props.cat.phrases.some((p) => match(p.label, p.phrase))}>
          <Empty class="py-4">Nothing matches “{q()}”.</Empty>
        </Show>
      </div>
    </div>
  );
}

const Group = (props: { title: string; children: import("@solidjs/web").JSX.Element }) => (
  <div class="space-y-1.5">
    <h3 class="text-xs text-muted">{props.title}</h3>
    {props.children}
  </div>
);

/** The prompt as it stands: the person's own words, then each Library phrase with a way out. */
function Prompt(props: { cat: Catalogue; segs: string[]; onRemove: () => void }) {
  return (
    <Show when={props.segs.length}>
      <div
        aria-label="In the Prompt"
        role="group"
        class="flex max-h-28 shrink-0 flex-wrap items-center gap-1.5 overflow-y-auto rounded-md bg-default/60 p-2 text-sm"
      >
        <For each={props.segs}>
          {(s) => (
            <Show when={sectionOf(props.cat, s) >= 0} fallback={<span class="px-1">{s}</span>}>
              <button
                type="button"
                aria-label={`Remove ${s}`}
                title={s}
                // The button goes with its phrase, so focus stays in the popup for Escape.
                onClick={() => {
                  props.onRemove();
                  toggle(props.cat, { label: s, phrase: s, section: sectionOf(props.cat, s) });
                }}
                class="chip chip--default max-w-full min-w-0 gap-1 pointer-coarse:min-h-11"
              >
                <span class="truncate">{props.cat.label.get(s.toLowerCase()) ?? s}</span>
                <Icon of={X} class="size-3.5 shrink-0 opacity-70" />
              </button>
            </Show>
          )}
        </For>
      </div>
    </Show>
  );
}
