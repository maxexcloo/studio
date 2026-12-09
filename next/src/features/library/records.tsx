import { useNavigate } from "@solidjs/router";
import { Plus } from "lucide";
import { createSignal, For, Show } from "solid-js";
import { toast } from "solid-sonner";
import type { LibraryEntry } from "studio-web/types";

import { copy } from "../../lib/clipboard";
import { dayLabel } from "../../lib/format";
import { useDeleteItem, useLibraryItems, useProposals, useSaveItem } from "../../queries/library";
import { modelName, useModels } from "../../queries/models";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { Segmented } from "../../ui/segmented";
import { useInComposer } from "./compose";
import { blank, openEditor } from "./editor";
import { dataOf, Heading, Pending, RecordRow, Rows, Toolbar } from "./parts";

const TYPE: Record<string, string> = {
  animate: "Animate",
  edit: "Edit & Recreate",
  improve: "Improve Prompt",
};

/** Every record's menu, in one order: Use in Composer, Edit…, Copy ID, Duplicate…, Versions…, Delete. */
export function useRecordMenu() {
  const navigate = useNavigate();
  const remove = useDeleteItem();
  const save = useSaveItem();
  return (e: LibraryEntry, extra: MenuItem[] = []): MenuItem[] => [
    {
      label: "Use in Composer",
      disabled: e.kind === "guide",
      onSelect: () => {
        useInComposer(e);
        navigate("/create");
      },
    },
    { label: "Edit…", onSelect: () => openEditor({ entry: e }) },
    {
      label: "Copy ID",
      onSelect: () => {
        void copy(e.id);
        toast(`Copied ${e.id}`);
      },
    },
    { label: "Duplicate…", onSelect: () => openEditor({ entry: blank(e.kind, e), isNew: true }) },
    { label: "Versions…", onSelect: () => openEditor({ entry: e, versions: true }) },
    ...extra,
    {
      label: "Delete",
      danger: true,
      divider: true,
      onSelect: () => {
        remove.mutate(e);
        toast(`Deleted ${e.name}`, {
          action: { label: "Undo", onClick: () => save.mutate({ ...e, version: e.version - 1 }) },
        });
      },
    },
  ];
}

const flags = (e: LibraryEntry, ...more: (string | false)[]) => [
  ...(e.uncensored ? ["Uncensored"] : []),
  ...more.filter((f): f is string => !!f),
];

/** Prompts & Templates, with presets: one list, filtered by type. */
export function Prompts() {
  const [q, setQ] = createSignal("");
  const [type, setType] = createSignal<"all" | "prompt" | "template" | "preset">("all");
  const prompts = useLibraryItems(() => "prompt", q);
  const templates = useLibraryItems(() => "template", q);
  const presets = useLibraryItems(() => "preset", q);
  const proposals = useProposals();
  const models = useModels();
  const menu = useRecordMenu();
  const show = (kind: string) => type() === "all" || type() === kind;
  const meta = (e: LibraryEntry) => {
    const d = dataOf(e);
    if (e.kind === "template")
      return `${TYPE[d.type ?? "improve"]}${d.group ? ` › ${d.group}` : ""} · ${d.showIn?.join(" and ") ?? "Everywhere"} · Used by ${d.usedBy ?? 0}`;
    if (e.kind === "preset")
      return `${d.output === "video" ? "Video" : "Image"}${d.model ? ` · ${modelName(models.data, d.model)}` : ""} · ${e.description}`;
    return `${e.description} · ${dayLabel(e.savedAt ?? 0)}`;
  };
  const list = (kind: string, title: string, items: LibraryEntry[] | undefined) => (
    <Show when={show(kind) && items?.length}>
      <Heading>{title}</Heading>
      <Rows>
        <For each={items}>
          {(e) => (
            <RecordRow
              thumb={dataOf(e).cover}
              name={e.name}
              flags={flags(e, e.kind === "template" && dataOf(e).enabled === false && "Off")}
              meta={meta(e)}
              onOpen={() => openEditor({ entry: e })}
              menu={menu(e)}
            />
          )}
        </For>
      </Rows>
    </Show>
  );
  return (
    <>
      <Toolbar q={q()} onQ={setQ} noun="prompts and templates">
        <Segmented
          label="Type"
          value={type()}
          onChange={setType}
          options={[
            { value: "all", label: "All" },
            { value: "prompt", label: "Prompts" },
            { value: "template", label: "Templates" },
            { value: "preset", label: "Presets" },
          ]}
        />
        <Menu
          label="New"
          trigger={(p) => (
            <Button {...p} variant="secondary">
              <Icon of={Plus} class="size-4" />
              New
            </Button>
          )}
          items={[
            {
              label: "Prompt",
              onSelect: () => openEditor({ entry: blank("prompt"), isNew: true }),
            },
            {
              label: "Template",
              onSelect: () => openEditor({ entry: blank("template"), isNew: true }),
            },
            {
              label: "Preset",
              onSelect: () => openEditor({ entry: blank("preset"), isNew: true }),
            },
          ]}
        />
      </Toolbar>
      <Pending directories={["library"]} />
      <Show when={type() !== "prompt" && type() !== "preset" && proposals.data?.length}>
        <Heading>Waiting for You</Heading>
        <Rows>
          <For each={proposals.data}>
            {(p) => (
              <RecordRow
                thumb={dataOf(p.entry).cover}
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
      {list("prompt", "Prompts", prompts.data)}
      {list("template", "Templates", templates.data)}
      {list("preset", "Presets", presets.data)}
      <Show when={!prompts.data?.length && !templates.data?.length && !presets.data?.length}>
        <p class="py-12 text-center text-sm text-muted">Nothing matches “{q()}”.</p>
      </Show>
    </>
  );
}

/** Guides: how to prompt each model family, and which models use each. */
export function Guides() {
  const [q, setQ] = createSignal("");
  const guides = useLibraryItems(() => "guide", q);
  const models = useModels();
  const menu = useRecordMenu();
  return (
    <>
      <Toolbar q={q()} onQ={setQ} noun="guides">
        <Button
          variant="secondary"
          onClick={() => openEditor({ entry: blank("guide"), isNew: true })}
        >
          <Icon of={Plus} class="size-4" />
          New
        </Button>
      </Toolbar>
      <Rows>
        <For
          each={guides.data}
          fallback={<p class="py-8 text-center text-sm text-muted">No guides match.</p>}
        >
          {(g) => {
            const used = () => dataOf(g).models ?? [];
            return (
              <RecordRow
                name={g.name}
                meta={g.description}
                onOpen={() => openEditor({ entry: g })}
                menu={menu(g)}
                trailing={
                  <span
                    class="shrink-0 text-xs text-muted"
                    title={
                      used()
                        .map((id) => modelName(models.data, id))
                        .join(", ") || "No models"
                    }
                  >
                    Used by {used().length}
                  </span>
                }
              />
            );
          }}
        </For>
      </Rows>
    </>
  );
}
