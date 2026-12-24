import { createMemo, Show } from "solid-js";

import type { JSONValue, LibraryEntry } from "../../api/types.gen";
import { count } from "../../lib/format";
import { collate } from "../../lib/sort";
import { useCivitaiInstall } from "../../queries/civitai";
import { useDeleteItem, useFillLora, useSaveItem } from "../../queries/library";
import { useFamilyName, useModels } from "../../queries/models";
import { Button } from "../../ui/button";
import { confirmAction } from "../../ui/dialogs";
import { Menu } from "../../ui/menu";
import { useInstalls } from "../civitai/civitai-actions";
import { dataOf } from "./parts";
import { MarkReviewed } from "./review";
import { BulkButton } from "./selection";

/** What a LoRA selection can do at once: Update, Fill In Details, Mark Reviewed, Uncensored, Family and Delete. */
export function LoraBulk(props: { loras: LibraryEntry[]; onDone: () => void }) {
  const save = useSaveItem();
  const remove = useDeleteItem();
  const install = useCivitaiInstall();
  const installs = useInstalls();
  const models = useModels();
  const familyName = useFamilyName();
  const fill = useFillLora();
  const outdated = () => props.loras.filter((l) => l.outdated && l.latest);
  const installed = () => props.loras.filter((l) => l.installed);
  const uncensored = () => props.loras.every((l) => l.uncensored);
  // Studio's families, as its models name them, and any a LoRA already has.
  const families = createMemo(() =>
    [
      ...new Set([
        ...(models.data ?? []).map((m) => m.family),
        ...props.loras.map((l) => dataOf(l).family),
      ]),
    ]
      .filter((f): f is string => !!f)
      .map((value) => ({ value, label: familyName(value) }))
      .sort((a, b) => collate(a.label, b.label)),
  );
  const each = (change: (l: LibraryEntry) => Partial<LibraryEntry>) => {
    for (const l of props.loras) void save.mutate({ ...l, ...change(l) }).catch(() => {});
  };
  const family = (family: string | undefined) =>
    each((l) => ({ data: { ...(l.data as object), family } as JSONValue }));
  return (
    <>
      <Show when={installs() && outdated().length}>
        <BulkButton
          onClick={() => {
            for (const l of outdated())
              void install.mutate({ id: l.latest!.versionId, replaces: l.id }).catch(() => {});
            props.onDone();
          }}
        >
          Update
        </BulkButton>
      </Show>
      <Show when={installs() && installed().length}>
        <BulkButton
          onClick={() => {
            // Only empty fields fill, so each is saved as filled.
            for (const l of installed())
              void fill
                .mutate(l.id)
                .then((f) => {
                  if (f.found?.length || f.suggested?.length) void save.mutate(f.entry);
                })
                .catch(() => {});
            props.onDone();
          }}
        >
          Fill In Details
        </BulkButton>
      </Show>
      <MarkReviewed records={props.loras} onDone={props.onDone} />
      <BulkButton
        pressed={uncensored()}
        onClick={() => {
          const on = !uncensored();
          each(() => ({ uncensored: on }));
        }}
      >
        Uncensored
      </BulkButton>
      <Menu
        label="Family"
        placement="top-start"
        items={() => [
          ...families().map((f) => ({
            label: f.label,
            checked: props.loras.every((l) => dataOf(l).family === f.value),
            onSelect: () => family(f.value),
          })),
          { label: "No Family", divider: true, onSelect: () => family(undefined) },
        ]}
        trigger={(p) => (
          <Button {...p} variant="ghost" size="sm" class="shrink-0">
            Family
          </Button>
        )}
      />
      <BulkButton
        danger
        onClick={() =>
          confirmAction({
            title: "Delete LoRAs",
            action: "Delete",
            danger: true,
            body:
              props.loras.length === 1
                ? `${props.loras[0]!.name} is deleted from the Library and its file is removed from disk.`
                : `${count(props.loras.length, "LoRA")} are deleted from the Library and their files removed from disk.`,
            run: () => {
              for (const l of props.loras) void remove.mutate(l).catch(() => {});
              props.onDone();
            },
          })
        }
      >
        Delete
      </BulkButton>
    </>
  );
}
