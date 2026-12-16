import { Bookmark, Ellipsis } from "lucide";
import { createSignal, For, Show } from "solid-js";

import type { LibraryEntry } from "../../api/types.gen";
import { undoable } from "../../lib/undo";
import { useDeleteItem, useLibraryItems, useSaveItem } from "../../queries/library";
import { Button } from "../../ui/button";
import { Chips } from "../../ui/chips";
import { Confirm } from "../../ui/confirm";
import { Empty } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { DialogFooter } from "../../ui/modal";
import { SwitchRow } from "../../ui/switch";
import { TextField } from "../../ui/text-field";
import { Chip, Choice } from "./chip";
import { composer, draft, updateDraft } from "./draft";
import {
  apply,
  asJson,
  capture,
  dataOf,
  overwrites,
  PARTS,
  partsOf,
  partsSummary,
  type Data,
  type Part,
} from "./preset-data";
import { useCurrent } from "./submit";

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
  const { current } = useCurrent();
  const caps = () => current()?.caps ?? { kind: composer.kind };
  const data = dataOf;
  const load = (e: LibraryEntry, close: () => void) => {
    if (overwrites(data(e))) setPending(e);
    else apply(data(e));
    close();
  };
  const store = (
    e: Pick<LibraryEntry, "id" | "name"> & { data: Data; version?: number },
    onSuccess?: () => void,
  ) =>
    save
      .mutate({
        kind: "presets",
        id: e.id,
        name: e.name,
        description: partsSummary(partsOf(e.data)),
        data: asJson(e.data),
        version: e.version ?? 0,
        uncensored: false,
      })
      // A refusal shows as the save's error; the form waits for a success to close.
      .then(onSuccess, () => {});
  // A new preset never takes an existing one's ID, so a name like another's saves beside it; the
  // form closes once it's saved, and stays with its text if Studio refuses it.
  const create = () => {
    const n = name().trim(),
      base = n.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "preset",
      taken = new Set((presets.data ?? []).map((e) => e.id));
    let id = base;
    for (let i = 2; taken.has(id); i++) id = `${base}-${i}`;
    store({ id, name: n, data: capture(draft(), parts() as Part[], caps()) }, () => {
      setSaving(false);
      setName("");
    });
  };
  const del = (e: LibraryEntry) => {
    remove.mutate(e);
    undoable(`Deleted ${e.name}`, () => save.mutate({ ...e, version: 0 }));
  };

  return (
    <>
      <Chip
        label="Presets"
        icon={<Icon of={Bookmark} />}
        footer={() =>
          !saving() && (
            <Button variant="secondary" class="mr-auto" onClick={() => setSaving(true)}>
              Save as Preset
            </Button>
          )
        }
      >
        {(close) => (
          <div class="space-y-2">
            <For each={presets.data ?? []} fallback={<Empty compact>No presets yet.</Empty>}>
              {(e) => (
                <div class="flex items-center gap-1">
                  <Show
                    when={renaming() === e.id}
                    fallback={
                      <div class="min-w-0 flex-1">
                        <Choice onClick={() => load(e, close)}>
                          <span class="block">
                            {e.name}
                            <Show when={data(e).kind !== composer.kind}>
                              <span class="text-xs text-muted">
                                {" "}
                                · {data(e).kind === "video" ? "Video" : "Image"}
                              </span>
                            </Show>
                          </span>
                          <span class="block truncate text-xs text-muted">{e.description}</span>
                        </Choice>
                      </div>
                    }
                  >
                    <form
                      class="flex flex-1 items-end gap-2"
                      onSubmit={(ev) => {
                        ev.preventDefault();
                        store({
                          id: e.id,
                          name: name().trim() || e.name,
                          data: data(e),
                          version: e.version,
                        });
                        setRenaming(null);
                      }}
                    >
                      <TextField
                        label="Name"
                        hideLabel
                        value={name()}
                        onChange={setName}
                        class="text-sm pointer-coarse:text-base"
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
                        <Icon of={Ellipsis} />
                      </button>
                    )}
                    items={[
                      {
                        label: "Rename",
                        onSelect: () => {
                          setName(e.name);
                          setRenaming(e.id);
                        },
                      },
                      {
                        label: "Update from Composer",
                        onSelect: () =>
                          store({
                            id: e.id,
                            name: e.name,
                            data: capture(draft(), partsOf(data(e)), caps()),
                            version: e.version,
                          }),
                      },
                      { label: "Delete", danger: true, divider: true, onSelect: () => del(e) },
                    ]}
                  />
                </div>
              )}
            </For>
            <Show when={saving()}>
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
                  class="text-sm pointer-coarse:text-base"
                />
                <Chips label="Keeps" value={parts()} onChange={setParts} options={[...PARTS]} />
                <p class="text-xs text-muted">{partsSummary(parts())}</p>
                <DialogFooter>
                  <Button variant="tertiary" onClick={() => setSaving(false)}>
                    Cancel
                  </Button>
                  <Button type="submit" disabled={!name().trim()}>
                    Save
                  </Button>
                </DialogFooter>
              </form>
            </Show>
            <Show when={composer.kind === "image"}>
              <SwitchRow
                label="Draft Then Upscale"
                hint="Fast drafts; liked ones upscale 2×."
                checked={draft().upscale}
                onChange={(upscale) => updateDraft({ upscale })}
              />
            </Show>
          </div>
        )}
      </Chip>
      <LoadConfirm preset={pending()} onClose={() => setPending(null)} />
    </>
  );
}

/** Asks before a preset replaces the prompt, LoRAs or references the composer holds. */
export function LoadConfirm(props: {
  preset: LibraryEntry | null;
  onClose: () => void;
  onLoaded?: () => void;
}) {
  return (
    <Confirm
      open={!!props.preset}
      onOpenChange={(o) => !o && props.onClose()}
      title={`Load ${props.preset?.name ?? "Preset"}`}
      action="Replace"
      onConfirm={() => {
        apply(dataOf(props.preset!));
        props.onLoaded?.();
      }}
    >
      <p>It replaces the prompt, LoRAs or references you have now.</p>
    </Confirm>
  );
}
