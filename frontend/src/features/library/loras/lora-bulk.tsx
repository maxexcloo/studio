import { createMemo, Show } from "solid-js";

import type { JSONValue, LibraryEntry } from "../../../api/types.gen";
import { dataOf } from "../../../app/library/library-data";
import { collate } from "../../../lib/lists/sort";
import { count } from "../../../lib/values/format";
import { closeThen } from "../../../queries/client/client";
import { useDistinctFamilyName, useModels } from "../../../queries/models/models";
import { Button } from "../../../ui/buttons/button";
import { confirmAction } from "../../../ui/dialogs/dialogs";
import { Menu } from "../../../ui/menus/menu";
import { useInstalls } from "../../civitai/civitai-actions";
import { useCivitaiInstall } from "../../civitai/queries";
import { MarkReviewed } from "../list/review";
import { BulkButton } from "../list/selection";
import { NO_FAMILY } from "../list/type-groups";
import { useDeleteItem, useSaveItem } from "../record/queries";
import { fillDetails } from "./fill-details";

/** What a LoRA selection can do at once, A–Z, then Delete. */
export function LoraBulk(props: { loras: LibraryEntry[]; onDone: () => void }) {
  const save = useSaveItem();
  const remove = useDeleteItem();
  const install = useCivitaiInstall();
  const installs = useInstalls();
  const models = useModels();
  const familyName = useDistinctFamilyName();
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
      <Menu
        label="Family"
        placement="top-start"
        items={() => [
          ...families().map((f) => ({
            label: f.label,
            checked: props.loras.every((l) => dataOf(l).family === f.value),
            onSelect: () => family(f.value),
          })),
          { label: NO_FAMILY, divider: true, onSelect: () => family(undefined) },
        ]}
        trigger={(p) => (
          <Button {...p} variant="ghost" size="sm" class="shrink-0">
            Family
          </Button>
        )}
      />
      <Show when={installs() && installed().length}>
        <BulkButton
          onClick={() => {
            void fillDetails(installed());
            props.onDone();
          }}
        >
          Fill Details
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
      <Show when={installs() && outdated().length}>
        <BulkButton
          onClick={() => {
            const loras = outdated();
            closeThen(props.onDone, () => {
              for (const l of loras)
                void install.mutate({ id: l.latest!.versionId, replaces: l.id }).catch(() => {});
            });
          }}
        >
          Update
        </BulkButton>
      </Show>
      <BulkButton
        danger
        onClick={() => {
          const { loras } = props;
          confirmAction({
            title: "Delete LoRAs",
            action: "Delete",
            danger: true,
            body:
              loras.length === 1
                ? `${loras[0]!.name} is deleted from the Library and its file is removed from disk.`
                : `${count(loras.length, "LoRA")} are deleted from the Library and their files removed from disk.`,
            run: () =>
              closeThen(props.onDone, () => {
                for (const l of loras) void remove.mutate(l).catch(() => {});
              }),
          });
        }}
      >
        Delete
      </BulkButton>
    </>
  );
}
