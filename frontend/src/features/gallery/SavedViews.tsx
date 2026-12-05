import { Button, Modal, Stack, TextInput } from "@mantine/core";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { api, queries } from "studio-web";
import type { StoreGalleryFilterInput, StoreView } from "studio-web/types";

import { ConfirmDialog, DialogFooter } from "../../ui/ConfirmDialog";
import { closeWhenTop } from "../../ui/popupClicks";
import { type GalleryChoice, choiceOf, filtered, sortLabels, storedFilter } from "./galleryState";

const stored = (view: StoreView) => (view.filters ?? {}) as StoreGalleryFilterInput;
const same = (a: StoreGalleryFilterInput, b: StoreGalleryFilterInput) =>
  JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

/**
 * The gallery's saved views, which follow the account: the view menu's choices with their counts,
 * the one showing now, and Save, Update, Rename and Delete with their dialogs. A view keeps its
 * output, so each gallery lists its own.
 */
export function useSavedViews(choice: GalleryChoice, chipLabels: string[]) {
  const all = useQuery(queries.views()).data ?? [];
  const views = all.filter((view) => (stored(view).kind ?? choice.kind) === choice.kind);
  const shown = storedFilter(choice);
  const current = views.find((view) => same(stored(view), shown));
  // The view last opened, which Update overwrites once the gallery has moved away from it.
  const [openedId, setOpenedId] = useState<string>();
  const opened = views.find((view) => view.id === openedId);
  const [naming, setNaming] = useState<"rename" | "save" | null>(null);
  const [deleting, setDeleting] = useState(false);
  const save = useMutation({
    meta: { inlineError: true },
    mutationFn: ({
      filters,
      id,
      name,
    }: {
      filters: StoreGalleryFilterInput;
      id?: string;
      name: string;
    }) =>
      id
        ? api.request("PUT /api/gallery/views/{view}", {
            body: { filters, name },
            params: { view: id },
          })
        : api.request("POST /api/gallery/views", { body: { filters, name } }),
  });
  const remove = useMutation({
    mutationFn: (id: string) =>
      api.request("DELETE /api/gallery/views/{view}", { params: { view: id } }),
  });
  const narrowed =
    Boolean(choice.query) || choice.uploads || filtered(choice.filters) || choice.sort !== "newest";
  // "Kromafine · Liked · Past Week": the search, then what the toolbar shows as on.
  const suggested = [
    choice.query,
    choice.uploads && "Uploads",
    ...chipLabels,
    choice.sort !== "newest" && sortLabels[choice.sort],
  ]
    .filter(Boolean)
    .join(" · ");
  return {
    current: current?.id,
    choices: views.map((view) => ({
      value: `saved:${view.id}` as const,
      label: view.name,
      count: view.count,
    })),
    /** The saved view a menu value names, as gallery choices, remembering it for Update. */
    open: (value: string) => {
      const view = views.find((each) => `saved:${each.id}` === value);
      setOpenedId(view?.id);
      return view && choiceOf(stored(view));
    },
    actions: current
      ? [
          { label: "Rename View…", onClick: () => setNaming("rename") },
          { label: "Delete View", onClick: () => setDeleting(true) },
        ]
      : [
          ...(opened
            ? [
                {
                  label: `Update ${opened.name}`,
                  disabled: !narrowed || save.isPending,
                  onClick: () => save.mutate({ filters: shown, id: opened.id, name: opened.name }),
                },
              ]
            : []),
          { label: "Save View…", disabled: !narrowed, onClick: () => setNaming("save") },
        ],
    dialogs: (
      <>
        <NameDialog
          key={naming || ""}
          opened={naming !== null}
          title={naming === "rename" ? "Rename View" : "Save View"}
          initial={naming === "rename" ? current?.name || "" : suggested}
          pending={save.isPending}
          error={save.error?.message}
          taken={(name) =>
            views.some(
              (view) =>
                view.id !== (naming === "rename" ? current?.id : "") &&
                view.name.toLocaleLowerCase() === name.toLocaleLowerCase(),
            )
          }
          onSave={(name) =>
            save.mutate(
              naming === "rename" && current
                ? { filters: stored(current), id: current.id, name }
                : { filters: shown, name },
              {
                onSuccess: (view) => {
                  setNaming(null);
                  setOpenedId(view.id);
                },
              },
            )
          }
          onClose={() => {
            setNaming(null);
            save.reset();
          }}
        />
        <ConfirmDialog
          opened={deleting}
          title="Delete View"
          action="Delete"
          pending={remove.isPending}
          onConfirm={() =>
            current && remove.mutate(current.id, { onSuccess: () => setDeleting(false) })
          }
          onClose={() => setDeleting(false)}
        >
          {`Delete ${current?.name}? The items it shows stay in the gallery.`}
        </ConfirmDialog>
      </>
    ),
  };
}

function NameDialog({
  opened,
  title,
  initial,
  pending,
  error,
  taken,
  onSave,
  onClose,
}: {
  opened: boolean;
  title: string;
  initial: string;
  pending: boolean;
  error?: string;
  taken: (name: string) => boolean;
  onSave: (name: string) => void;
  onClose: () => void;
}) {
  const id = useId();
  const [name, setName] = useState(initial);
  const trimmed = name.trim();
  const duplicate = Boolean(trimmed) && taken(trimmed);
  const submit = () => {
    if (trimmed && !duplicate && !pending) onSave(trimmed);
  };
  return (
    <Modal id={id} opened={opened} onClose={closeWhenTop(id, onClose)} title={title}>
      <Stack gap="md">
        <TextInput
          aria-label="Name"
          data-autofocus
          maxLength={80}
          value={name}
          error={(duplicate && "A view has this name") || error}
          onChange={(event) => setName(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) submit();
          }}
        />
        <DialogFooter onCancel={onClose} pending={pending}>
          <Button disabled={!trimmed || duplicate || pending} onClick={submit}>
            Save
          </Button>
        </DialogFooter>
      </Stack>
    </Modal>
  );
}
