import { CheckSquare, Plus } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";

import type { JSONValue, LibraryEntry } from "../../api/types.gen";
import { count } from "../../lib/format";
import { useDeleteItem, useLibraryItems, useProposals } from "../../queries/library";
import { modelName, useModels } from "../../queries/models";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import { Confirm } from "../../ui/confirm";
import { Empty } from "../../ui/empty";
import { Group, RecordRow } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { Segmented } from "../../ui/segmented";
import { SECTIONS } from "../composer/phrases";
import { blank, openEditor } from "./editor";
import { useRecordMenu } from "./menu";
import { dataOf, Toolbar, useCanEdit } from "./parts";

type Type = "presets" | "phrases" | "packs";
const TYPES: { value: Type; label: string; one: string; empty?: string; data?: JSONValue }[] = [
  {
    value: "presets",
    label: "Presets",
    one: "Preset",
    empty: "No presets yet. Save one from the composer's Presets.",
  },
  {
    value: "phrases",
    label: "Phrases",
    one: "Phrase",
    data: { section: "subject", phrase: "" },
  },
  { value: "packs", label: "Packs", one: "Pack", data: { phrases: {} } },
];
const PARTS: Record<string, string> = {
  loras: "LoRAs",
  negative: "Negative",
  prompt: "Prompt",
  references: "References",
  settings: "Model & Settings",
  size: "Size",
};
/** What a preset holds: "Everything", "All but References" or the parts it keeps. */
const holds = (parts?: string[]) => {
  if (!parts) return "Everything";
  const left = Object.keys(PARTS).filter((p) => !parts.includes(p));
  return left.length < parts.length
    ? `All but ${left.map((p) => PARTS[p]).join(" · ")}`
    : parts.map((p) => PARTS[p] ?? p).join(" · ");
};
/** Prompts: composer presets, and the Build chip's phrases and packs. */
export function Prompts() {
  const [q, setQ] = createSignal("");
  const [type, setType] = createSignal<Type>("presets");
  const items = useLibraryItems(type);
  const proposals = useProposals();
  const models = useModels();
  const menu = useRecordMenu();
  const canEdit = useCanEdit();
  const remove = useDeleteItem();
  const [picking, setPicking] = createSignal(false);
  const [picked, setPicked] = createSignal<LibraryEntry[]>([]);
  const [deleting, setDeleting] = createSignal(false);
  const has = (e: LibraryEntry) => picked().some((p) => p.id === e.id);
  const pick = (e: LibraryEntry) =>
    setPicked((l) => (has(e) ? l.filter((p) => p.id !== e.id) : [...l, e]));
  const stopPicking = () => {
    setPicking(false);
    setPicked([]);
  };
  const about = () => TYPES.find((t) => t.value === type())!;
  const match = (e: LibraryEntry) =>
    `${e.name} ${e.id} ${e.description} ${dataOf(e).phrase ?? ""}`
      .toLowerCase()
      .includes(q().trim().toLowerCase());
  const rows = createMemo(() => items.data ?? []);
  const shown = () =>
    rows()
      .filter(match)
      .sort((a, b) => a.name.localeCompare(b.name));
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
        : [{ title: count(shown().length, about().one), rows: shown() }]
    ).filter((g) => g.rows.length);
  };
  const drafts = () =>
    (proposals.data ?? []).filter((p) => p.status === "pending" && p.entry.kind === type());
  const meta = (e: LibraryEntry) => {
    const d = dataOf(e);
    if (e.kind === "phrases") return d.phrase;
    if (e.kind === "packs") return SECTIONS.flatMap((s) => d.phrases?.[s.id] ?? []).join(", ");
    return [
      d.kind === "video" ? "Video" : "Image",
      d.model && modelName(models.data, d.model),
      holds(d.parts),
    ]
      .filter(Boolean)
      .join(" · ");
  };
  return (
    <>
      <Toolbar
        q={q()}
        onQ={setQ}
        noun={about().label}
        action={
          <Show when={canEdit(type()) && about().data}>
            {(data) => (
              <Button
                variant="secondary"
                onClick={() =>
                  openEditor({ entry: { ...blank(type()), data: data() }, isNew: true })
                }
              >
                <Icon of={Plus} />
                New {about().one}
              </Button>
            )}
          </Show>
        }
      >
        <Segmented
          label="Type"
          value={type()}
          onChange={(t) => {
            stopPicking();
            setType(t);
          }}
          options={TYPES}
        />
        <Show when={type() === "presets" && rows().length}>
          <Button
            variant={picking() ? "secondary" : "ghost"}
            label={picking() ? "Done Selecting" : "Select Presets"}
            onClick={() => (picking() ? stopPicking() : setPicking(true))}
          >
            <Icon of={CheckSquare} />
          </Button>
        </Show>
      </Toolbar>
      <Show when={drafts().length}>
        <Group title="Waiting for You">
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
        </Group>
      </Show>
      <For
        each={groups()}
        fallback={
          <Empty>
            {q().trim()
              ? `No ${about().label.toLowerCase()} match.`
              : (about().empty ?? `No ${about().label.toLowerCase()} yet.`)}
          </Empty>
        }
      >
        {(g) => (
          <>
            <Group
              action={
                <Show when={picking()}>
                  <Button
                    size="sm"
                    variant="danger"
                    disabled={!picked().length}
                    onClick={() => setDeleting(true)}
                  >
                    Delete {picked().length || ""}
                  </Button>
                </Show>
              }
              title={g.title}
            >
              <For each={g.rows}>
                {(e) => (
                  <RecordRow
                    name={e.name}
                    flags={[e.uncensored && "Uncensored"]}
                    cover={dataOf(e).cover}
                    meta={meta(e)}
                    onOpen={() => (picking() ? pick(e) : openEditor({ entry: e }))}
                    trailing={
                      picking() ? (
                        <Checkbox
                          label={`Select ${e.name}`}
                          hideLabel
                          checked={has(e)}
                          onChange={() => pick(e)}
                        />
                      ) : undefined
                    }
                    menu={menu(e)}
                  />
                )}
              </For>
            </Group>
          </>
        )}
      </For>
      <Confirm
        open={deleting()}
        onOpenChange={setDeleting}
        title="Delete Presets"
        action="Delete"
        danger
        onConfirm={() => {
          // Each failure is reported on its own; the presets it kept stay selected.
          const chosen = picked();
          void Promise.allSettled(chosen.map((e) => remove.mutate(e))).then((done) => {
            const kept = chosen.filter((_, i) => done[i]!.status === "rejected");
            if (kept.length) setPicked(kept);
            else stopPicking();
          });
        }}
      >
        <p>{count(picked().length, "preset")} will be deleted.</p>
      </Confirm>
    </>
  );
}
