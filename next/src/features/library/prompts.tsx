import { Plus } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";
import type { JSONValue, LibraryEntry } from "studio-web/types";

import { useLibraryItems, useProposals, useSaveItem } from "../../queries/library";
import { modelName, useModels } from "../../queries/models";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Segmented } from "../../ui/segmented";
import { Switch } from "../../ui/switch";
import { SECTIONS } from "../composer/phrases";
import { Pending } from "./downloads";
import { blank, openEditor } from "./editor";
import { useRecordMenu } from "./menu";
import { dataOf, Heading, RecordRow, Rows, Toolbar } from "./parts";

type Type = "presets" | "styles" | "phrases" | "packs";
const TYPES: { value: Type; label: string; noun: string; empty: string; data?: JSONValue }[] = [
  {
    value: "presets",
    label: "Presets",
    noun: "presets",
    empty: "No presets. Save one from the composer’s Presets.",
  },
  {
    value: "styles",
    label: "Templates",
    noun: "templates",
    empty: "No templates yet.",
    data: { kind: "improve", instruction: "" },
  },
  {
    value: "phrases",
    label: "Phrases",
    noun: "phrases",
    empty: "No phrases yet.",
    data: { section: "subject", phrase: "" },
  },
  { value: "packs", label: "Packs", noun: "packs", empty: "No packs yet.", data: { phrases: {} } },
];
const MENUS = [
  { value: "animate", label: "Animate" },
  { value: "edit", label: "Edit" },
  { value: "improve", label: "Improve Prompt" },
  { value: "recreate", label: "Recreate" },
];
const PARTS: Record<string, string> = {
  loras: "LoRAs",
  negative: "Negative",
  prompt: "Prompt",
  references: "References",
  settings: "Model & Settings",
  size: "Size",
};
/** Where a template shows: a change template's actions (both by default), else its type. */
const usedIn = (e: LibraryEntry) => {
  const d = dataOf(e);
  if (d.kind !== "change") return [d.kind ?? "improve"];
  return d.actions?.length ? d.actions : ["edit", "recreate"];
};
/** What a preset holds: "Everything", "All but References" or the parts it keeps. */
const holds = (parts?: string[]) => {
  if (!parts) return "Everything";
  const left = Object.keys(PARTS).filter((p) => !parts.includes(p));
  return left.length < parts.length
    ? `All but ${left.map((p) => PARTS[p]).join(" · ")}`
    : parts.map((p) => PARTS[p] ?? p).join(" · ");
};
const flags = (e: LibraryEntry, ...more: (string | false)[]) => [
  ...(e.uncensored ? ["Uncensored"] : []),
  ...more.filter((f): f is string => !!f),
];

/** Prompts & Templates: composer presets, the Animate, Edit & Recreate and Improve Prompt templates, and the Build chip's phrases and packs. */
export function Prompts() {
  const [q, setQ] = createSignal("");
  const [type, setType] = createSignal<Type>("presets");
  const items = useLibraryItems(type);
  const proposals = useProposals();
  const models = useModels();
  const save = useSaveItem();
  const menu = useRecordMenu();
  const about = () => TYPES.find((t) => t.value === type())!;
  const match = (e: LibraryEntry) =>
    `${e.name} ${e.id} ${e.description} ${dataOf(e).phrase ?? ""}`
      .toLowerCase()
      .includes(q().trim().toLowerCase());
  const rows = createMemo(() => items.data ?? []);
  const shown = () => rows().filter(match);
  /** Phrases list by section, in prompt order; the rest in one group. */
  const groups = () => {
    const of = (id?: string) => shown().filter((e) => dataOf(e).section === id);
    const known = (e: LibraryEntry) => SECTIONS.some((s) => s.id === dataOf(e).section);
    return (
      type() === "phrases"
        ? [
            ...SECTIONS.map((s) => ({ title: s.name, rows: of(s.id) })),
            { title: "Other", rows: shown().filter((e) => !known(e)) },
          ]
        : [{ title: about().label, rows: shown() }]
    ).filter((g) => g.rows.length);
  };
  const drafts = () =>
    (proposals.data ?? []).filter((p) => p.status === "pending" && p.entry.kind === type());
  const meta = (e: LibraryEntry) => {
    const d = dataOf(e);
    if (e.kind === "phrases") return d.phrase;
    if (e.kind === "packs") return SECTIONS.flatMap((s) => d.phrases?.[s.id] ?? []).join(", ");
    if (e.kind === "presets")
      return [
        d.kind === "video" ? "Video" : "Image",
        d.model && modelName(models.data, d.model),
        holds(d.parts),
      ]
        .filter(Boolean)
        .join(" · ");
    return [
      MENUS.filter((m) => usedIn(e).includes(m.value))
        .map((m) => m.label)
        .join(" & "),
      d.modifier && "Modifier",
      e.description,
    ]
      .filter(Boolean)
      .join(" · ");
  };
  const toggle = (e: LibraryEntry, on: boolean) =>
    save.mutate({
      ...e,
      data: { ...(e.data as object), enabled: on ? undefined : false } as JSONValue,
    });
  return (
    <>
      <Toolbar q={q()} onQ={setQ} noun={about().noun}>
        <Segmented label="Type" value={type()} onChange={setType} options={TYPES} />
        <Show when={about().data}>
          {(data) => (
            <Button
              variant="secondary"
              onClick={() => openEditor({ entry: { ...blank(type()), data: data() }, isNew: true })}
            >
              <Icon of={Plus} class="size-4" />
              New
            </Button>
          )}
        </Show>
      </Toolbar>
      <Pending directories={["library"]} />
      <Show when={drafts().length}>
        <Heading>Waiting for You</Heading>
        <Rows>
          <For each={drafts()}>
            {(p) => (
              <RecordRow
                name={p.entry.name}
                flags={["AI Draft"]}
                meta={meta(p.entry)}
                onOpen={() => openEditor({ entry: p.entry, proposal: p })}
                menu={[
                  { label: "Review…", onSelect: () => openEditor({ entry: p.entry, proposal: p }) },
                ]}
              />
            )}
          </For>
        </Rows>
      </Show>
      <For
        each={groups()}
        fallback={
          <p class="py-8 text-center text-sm text-muted">
            {rows().length ? `Nothing matches “${q()}”.` : about().empty}
          </p>
        }
      >
        {(g) => (
          <>
            <Heading>{g.title}</Heading>
            <Rows>
              <For each={g.rows}>
                {(e) => (
                  <RecordRow
                    name={e.name}
                    flags={flags(e)}
                    meta={meta(e)}
                    onOpen={() => openEditor({ entry: e })}
                    trailing={
                      e.kind === "styles" ? (
                        <Switch
                          label={`Enable ${e.name}`}
                          checked={dataOf(e).enabled !== false}
                          onChange={(on) => toggle(e, on)}
                        />
                      ) : undefined
                    }
                    menu={menu(e)}
                  />
                )}
              </For>
            </Rows>
          </>
        )}
      </For>
    </>
  );
}
