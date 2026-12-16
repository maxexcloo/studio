import { CheckSquare, Trash2 } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";

import type { LibraryEntry } from "../../api/types.gen";
import { count } from "../../lib/format";
import { useDeleteItem, useLibraryItems } from "../../queries/library";
import { modelName, useModels } from "../../queries/models";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import { Confirm } from "../../ui/confirm";
import { Empty } from "../../ui/empty";
import { Group, RecordRow } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { SelectionBar } from "../../ui/selection-bar";
import { dataOf as presetData, partsOf, partsSummary } from "../composer/preset-data";
import { openEditor } from "./editor";
import { useImportRecord, useRecordMenu } from "./menu";
import { dataOf, ImportExport, Toolbar } from "./parts";

/** Prompts: composer presets. */
export function Prompts() {
  const [q, setQ] = createSignal("");
  const items = useLibraryItems(() => "presets");
  const models = useModels();
  const menu = useRecordMenu();
  const importRecord = useImportRecord("presets");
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
  const match = (e: LibraryEntry) =>
    `${e.name} ${e.id} ${e.description}`.toLowerCase().includes(q().trim().toLowerCase());
  const rows = createMemo(() => items.data ?? []);
  const shown = () =>
    rows()
      .filter(match)
      .sort((a, b) => a.name.localeCompare(b.name));
  const meta = (e: LibraryEntry) => {
    const d = dataOf(e);
    return [
      d.kind === "video" ? "Video" : "Image",
      d.model && modelName(models.data, d.model),
      partsSummary(partsOf(presetData(e))),
    ]
      .filter(Boolean)
      .join(" · ");
  };
  return (
    <>
      <Toolbar q={q()} onQ={setQ} noun="Presets">
        <Show when={rows().length}>
          <Button
            variant={picking() ? "secondary" : "ghost"}
            label={picking() ? "Done Selecting" : "Select Presets"}
            onClick={() => (picking() ? stopPicking() : setPicking(true))}
          >
            <Icon of={CheckSquare} />
          </Button>
        </Show>
        <ImportExport items={importRecord()} />
      </Toolbar>
      <Show
        when={shown().length}
        fallback={
          <Empty>
            {q().trim()
              ? "No presets match."
              : "No presets yet. Save one from the composer's Presets."}
          </Empty>
        }
      >
        <Group title={count(shown().length, "Preset")}>
          <For each={shown()}>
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
      </Show>
      <Show when={picking()}>
        <SelectionBar
          count={picked().length}
          onExit={stopPicking}
          select={[
            { label: "All", onSelect: () => setPicked(shown()) },
            { label: "None", onSelect: () => setPicked([]) },
          ]}
        >
          <Show when={picked().length}>
            <Button
              variant="ghost"
              size="sm"
              class="shrink-0 text-danger"
              onClick={() => setDeleting(true)}
            >
              <Icon of={Trash2} />
              Delete
            </Button>
          </Show>
        </SelectionBar>
      </Show>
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
