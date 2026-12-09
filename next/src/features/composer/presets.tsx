import { Bookmark, Ellipsis } from "lucide";
import { createSignal, For, Show } from "solid-js";
import { toast } from "solid-sonner";
import type { JSONValue, LibraryEntry } from "studio-web/types";

import { useDeleteItem, useLibraryItems, useSaveItem } from "../../queries/library";
import { Button } from "../../ui/button";
import { Chips } from "../../ui/chips";
import { Confirm } from "../../ui/confirm";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { SwitchRow } from "../../ui/switch";
import { TextField } from "../../ui/text-field";
import { Chip, Choice } from "./chip";
import { composer, draft, switchKind, updateDraft, type Draft, type Kind } from "./draft";

const PARTS = ["Prompt", "Model", "Size", "Count", "Settings", "LoRAs", "References"] as const;
type Part = (typeof PARTS)[number];
type Data = {
  output: Kind;
  parts: string[];
  prompt?: string;
  model?: string;
  aspectRatio?: string;
  size?: string;
  count?: number;
  seconds?: number;
  steps?: number;
  guidance?: number;
  sampler?: string;
  loras?: { name: string; strength: number }[];
  references?: number[];
};

/** "Everything", "All but References", or the parts it keeps. */
export function partsSummary(parts: string[]) {
  const missing = PARTS.filter((p) => !parts.includes(p.toLowerCase()));
  if (!missing.length) return "Everything";
  if (missing.length <= 2) return `All but ${missing.join(" & ")}`;
  return PARTS.filter((p) => parts.includes(p.toLowerCase())).join(", ");
}

function capture(d: Draft, parts: Part[]): Data {
  const has = (p: Part) => parts.includes(p);
  return {
    output: composer.kind,
    parts: parts.map((p) => p.toLowerCase()),
    ...(has("Prompt") && { prompt: d.prompt }),
    ...(has("Model") && { model: d.model }),
    ...(has("Size") && { aspectRatio: d.aspect, size: d.size }),
    ...(has("Count") && { count: d.count, seconds: d.seconds }),
    ...(has("Settings") && { steps: d.steps, guidance: d.guidance, sampler: d.sampler }),
    ...(has("LoRAs") && { loras: d.loras.map((l) => ({ name: l.name, strength: l.strength })) }),
    ...(has("References") && { references: d.references }),
  };
}

function apply(data: Data) {
  if (data.output !== composer.kind) switchKind(data.output);
  const p = new Set(data.parts);
  updateDraft({
    ...(p.has("prompt") && { prompt: data.prompt ?? "" }),
    ...(p.has("model") && data.model && { model: data.model }),
    ...((p.has("size") || p.has("aspect")) && {
      aspect: data.aspectRatio ?? draft().aspect,
      size: data.size ?? "",
    }),
    ...((p.has("count") || p.has("length")) && {
      count: data.count ?? draft().count,
      seconds: data.seconds ?? 0,
    }),
    ...(p.has("settings") && { steps: data.steps, guidance: data.guidance, sampler: data.sampler }),
    ...(p.has("loras") && { loras: (data.loras ?? []).map((l) => ({ ...l, enabled: true })) }),
    ...(p.has("references") && { references: data.references ?? [] }),
  });
}

/** Unsaved work a preset would overwrite. */
const overwrites = (data: Data) =>
  (data.parts.includes("prompt") && !!draft().prompt.trim()) ||
  (data.parts.includes("loras") && !!draft().loras.length) ||
  (data.parts.includes("references") && !!draft().references.length);

/** Presets: load, save chosen parts, update, rename and delete with Undo; plus Draft Then Upscale. */
export function PresetsChip() {
  const presets = useLibraryItems(() => "presets");
  const save = useSaveItem(),
    remove = useDeleteItem();
  const [pending, setPending] = createSignal<LibraryEntry | null>(null);
  const [saving, setSaving] = createSignal(false);
  const [name, setName] = createSignal("");
  const [parts, setParts] = createSignal<string[]>(PARTS.filter((p) => p !== "References"));
  const [renaming, setRenaming] = createSignal<string | null>(null);
  const data = (e: LibraryEntry) => e.data as unknown as Data;
  const load = (e: LibraryEntry, close: () => void) => {
    if (overwrites(data(e))) setPending(e);
    else apply(data(e));
    close();
  };
  const store = (e: Pick<LibraryEntry, "id" | "name"> & { data: Data }) =>
    save.mutate({
      kind: "presets",
      id: e.id,
      name: e.name,
      description: partsSummary(e.data.parts),
      data: e.data as unknown as JSONValue,
      version: 1,
      uncensored: false,
    });
  const create = () => {
    const n = name().trim();
    store({
      id: n.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
      name: n,
      data: capture(draft(), parts() as Part[]),
    });
    setSaving(false);
    setName("");
  };
  const del = (e: LibraryEntry) => {
    remove.mutate(e);
    toast(`Deleted ${e.name}`, { action: { label: "Undo", onClick: () => save.mutate(e) } });
  };

  return (
    <>
      <Chip label="Presets" icon={<Icon of={Bookmark} />} class="w-80">
        {(close) => (
          <div class="space-y-2">
            <For
              each={(presets.data ?? []).filter((e) => data(e).output === composer.kind)}
              fallback={
                <p class="py-2 text-sm text-muted">
                  No presets for {composer.kind === "video" ? "videos" : "images"} yet.
                </p>
              }
            >
              {(e) => (
                <div class="flex items-center gap-1">
                  <Show
                    when={renaming() === e.id}
                    fallback={
                      <div class="min-w-0 flex-1">
                        <Choice onClick={() => load(e, close)}>
                          <span class="block">{e.name}</span>
                          <span class="block truncate text-xs text-muted">{e.description}</span>
                        </Choice>
                      </div>
                    }
                  >
                    <form
                      class="flex flex-1 items-end gap-2"
                      onSubmit={(ev) => {
                        ev.preventDefault();
                        store({ id: e.id, name: name().trim() || e.name, data: data(e) });
                        setRenaming(null);
                      }}
                    >
                      <TextField
                        label="Name"
                        hideLabel
                        value={name()}
                        onChange={setName}
                        class="text-base md:text-sm"
                      />
                      <Button type="submit" size="sm">
                        Rename
                      </Button>
                    </form>
                  </Show>
                  <Menu
                    label={`${e.name} Actions`}
                    trigger={(p) => (
                      <button
                        {...p}
                        type="button"
                        aria-label={`${e.name} Actions`}
                        class="button button--ghost button--sm button--icon-only"
                      >
                        <Icon of={Ellipsis} class="size-4" />
                      </button>
                    )}
                    items={[
                      {
                        label: "Update from Composer",
                        onSelect: () =>
                          store({
                            id: e.id,
                            name: e.name,
                            data: capture(
                              draft(),
                              PARTS.filter((p) => data(e).parts.includes(p.toLowerCase())),
                            ),
                          }),
                      },
                      {
                        label: "Rename",
                        onSelect: () => {
                          setName(e.name);
                          setRenaming(e.id);
                        },
                      },
                      { label: "Delete", danger: true, divider: true, onSelect: () => del(e) },
                    ]}
                  />
                </div>
              )}
            </For>
            <Show
              when={saving()}
              fallback={
                <Button variant="secondary" class="w-full" onClick={() => setSaving(true)}>
                  Save as Preset
                </Button>
              }
            >
              <form
                class="space-y-2 rounded-md bg-default/60 p-3"
                onSubmit={(ev) => {
                  ev.preventDefault();
                  if (name().trim()) create();
                }}
              >
                <TextField
                  label="Preset Name"
                  value={name()}
                  onChange={setName}
                  placeholder="Moody Portraits"
                  class="text-base md:text-sm"
                />
                <Chips label="Keeps" value={parts()} onChange={setParts} options={[...PARTS]} />
                <p class="text-xs text-muted">
                  {partsSummary(parts().map((p) => p.toLowerCase()))}
                </p>
                <div class="flex justify-end gap-2">
                  <Button variant="tertiary" onClick={() => setSaving(false)}>
                    Cancel
                  </Button>
                  <Button type="submit" disabled={!name().trim()}>
                    Save
                  </Button>
                </div>
              </form>
            </Show>
            <Show when={composer.kind === "image"}>
              <SwitchRow
                label="Draft Then Upscale"
                hint="Fast drafts; starred ones upscale 2×."
                checked={draft().upscale}
                onChange={(upscale) => updateDraft({ upscale })}
              />
            </Show>
          </div>
        )}
      </Chip>
      <Confirm
        open={!!pending()}
        onOpenChange={(o) => !o && setPending(null)}
        title={`Load ${pending()?.name ?? "Preset"}`}
        action="Replace"
        onConfirm={() => apply(data(pending()!))}
      >
        <p>It replaces the prompt, LoRAs or references you have now.</p>
      </Confirm>
    </>
  );
}
