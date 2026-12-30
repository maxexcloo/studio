import type { JSX } from "@solidjs/web";
import { For, Show } from "solid-js";

import { dataOf } from "../../../app/library/library-data";
import { follow } from "../../../lib/history/link";
import { isAdmin, useMe } from "../../../queries/account/settings";
import { ready } from "../../../queries/client/client";
import { useLibraryItems, wordsOf } from "../../../queries/library/library";
import { useFamilyName } from "../../../queries/models/models";
import { NameOrId } from "../../../ui/marks/stored-id";
import { DetailSection } from "../../../ui/rows/detail-section";
import { DetailLink } from "../../../ui/rows/row";
import type { FactLink } from "./detail-parts";

/** A LoRA, or a model beside them, that something was made with. */
export type LoraFact = {
  name: string;
  strength?: number;
  /** What it is: its family, role and version. */
  about?: (string | undefined)[];
  description?: string;
  triggers?: string[];
  /** Its Library record's address, for administrators. */
  record?: string;
  /** Where its name leads; `stored` marks an ID nothing names any more. */
  how?: "stored" | FactLink;
  /** Inline action shown on the row (e.g. Install for a missing Civitai LoRA). */
  action?: JSX.Element;
};

/** What the Library says of a LoRA by its ID, which its file is named: its name, family, role, version, description and words. */
export function useLoraFacts() {
  const loras = useLibraryItems(() => "loras");
  const familyName = useFamilyName();
  const me = useMe();
  return (id: string): Partial<Omit<LoraFact, "strength" | "how">> => {
    const record = ready(loras)?.find((l) => l.id === id);
    if (!record) return {};
    const data = dataOf(record);
    return {
      name: record.name || id,
      about: [
        data.family ? familyName(data.family) : data.base,
        data.role && data.role[0]!.toUpperCase() + data.role.slice(1),
        record.source?.version,
      ],
      description: record.description,
      record: isAdmin(me) ? `/administration/loras?lora=${encodeURIComponent(id)}` : undefined,
      triggers: wordsOf(data),
    };
  };
}

/**
 * The LoRAs something was made with, in every Details: each one's name and strength, then what it is,
 * its description and its trigger words.
 */
export function LoraSection(props: { title?: string; items: LoraFact[]; card?: boolean }) {
  const title = () => props.title ?? (props.items.length > 1 ? "LoRAs" : "LoRA");
  const text = () =>
    props.items
      .map((l) => [l.name, l.strength, ...(l.about ?? [])].filter(Boolean).join(" · "))
      .join("\n");
  return (
    <Show when={props.items.length}>
      <DetailSection title={title()} copy={{ text: text(), label: `Copy ${title()}` }}>
        <ul class="divide-y divide-separator/40">
          <For each={props.items} keyed={(l) => l.name}>
            {(l) => {
              const about = () => l().about?.filter(Boolean).join(" · ");
              return (
                <li class="space-y-1 py-2 text-sm first:pt-0 last:pb-0">
                  <div class="flex items-center justify-between gap-3">
                    <span class="min-w-0 truncate font-medium">
                      <Show
                        when={l().how === "stored" ? undefined : (l().how as FactLink | undefined)}
                        fallback={l().how === "stored" ? <NameOrId id={l().name} /> : l().name}
                      >
                        {(link) => (
                          <DetailLink
                            href={link().href}
                            title={link().title}
                            onClick={(e: MouseEvent) => follow(e, link().open)}
                          >
                            {l().name}
                          </DetailLink>
                        )}
                      </Show>
                    </span>
                    <div class="flex shrink-0 items-center gap-1.5">
                      <Show when={l().strength !== undefined}>
                        <span
                          class="rounded-sm bg-surface px-1.5 py-0.5 text-xs text-muted tabular-nums"
                          title="Strength"
                        >
                          {l().strength}
                        </span>
                      </Show>
                      {l().action}
                    </div>
                  </div>
                  <Show when={about() || l().record}>
                    <div class="flex items-center justify-between gap-3 text-xs text-muted">
                      <span class="min-w-0 truncate">{about()}</span>
                      <Show when={l().record}>
                        {(record) => (
                          <span class="shrink-0 text-foreground/80">
                            <DetailLink href={record()}>Library Record</DetailLink>
                          </span>
                        )}
                      </Show>
                    </div>
                  </Show>
                  <Show when={l().description}>
                    <p
                      class="line-clamp-2 text-xs leading-relaxed wrap-break-word text-muted"
                      title={l().description}
                    >
                      {l().description}
                    </p>
                  </Show>
                  <Show when={l().triggers?.length}>
                    <p class="text-xs wrap-anywhere text-muted">
                      <span class="text-foreground/80">Trigger Words: </span>
                      {l().triggers!.join(", ")}
                    </p>
                  </Show>
                </li>
              );
            }}
          </For>
        </ul>
      </DetailSection>
    </Show>
  );
}
