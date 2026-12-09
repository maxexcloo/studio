import { Plus } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";
import type { JSONValue, LibraryEntry } from "studio-web/types";

import { useLibraryItems, useProposals, useSaveItem } from "../../queries/library";
import { modelName, useModels } from "../../queries/models";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Segmented } from "../../ui/segmented";
import { Switch } from "../../ui/switch";
import { Pending } from "./downloads";
import { blank, openEditor } from "./editor";
import { useRecordMenu } from "./menu";
import { dataOf, Heading, RecordRow, Rows, Toolbar } from "./parts";

type Type = "presets" | "styles";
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

/** Prompts & Templates: saved composer presets and the Animate, Edit & Recreate and Improve Prompt templates. */
export function Prompts() {
  const [q, setQ] = createSignal("");
  const [type, setType] = createSignal<Type>("presets");
  const presets = useLibraryItems(() => "presets");
  const styles = useLibraryItems(() => "styles");
  const proposals = useProposals();
  const models = useModels();
  const save = useSaveItem();
  const menu = useRecordMenu();
  const match = (e: LibraryEntry) =>
    `${e.name} ${e.id} ${e.description}`.toLowerCase().includes(q().trim().toLowerCase());
  const rows = createMemo(() => (type() === "presets" ? presets.data : styles.data) ?? []);
  const shown = () => rows().filter(match);
  const drafts = () =>
    (proposals.data ?? []).filter((p) => p.status === "pending" && p.entry.kind === type());
  const meta = (e: LibraryEntry) => {
    const d = dataOf(e);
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
      <Toolbar q={q()} onQ={setQ} noun={type() === "presets" ? "presets" : "templates"}>
        <Segmented
          label="Type"
          value={type()}
          onChange={setType}
          options={[
            { value: "presets", label: "Presets" },
            { value: "styles", label: "Templates" },
          ]}
        />
        <Show when={type() === "styles"}>
          <Button
            variant="secondary"
            onClick={() =>
              openEditor({
                entry: { ...blank("styles"), data: { kind: "improve", instruction: "" } },
                isNew: true,
              })
            }
          >
            <Icon of={Plus} class="size-4" />
            New
          </Button>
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
      <Heading>{type() === "presets" ? "Presets" : "Templates"}</Heading>
      <Rows>
        <For
          each={shown()}
          fallback={
            <p class="py-8 text-center text-sm text-muted">
              {rows().length
                ? `Nothing matches “${q()}”.`
                : type() === "presets"
                  ? "No presets. Save one from the composer’s Presets."
                  : "No templates yet."}
            </p>
          }
        >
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
  );
}
