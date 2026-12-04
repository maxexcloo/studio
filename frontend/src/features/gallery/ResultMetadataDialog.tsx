import { Alert, Button, FocusTrap, Stack, TextInput } from "@mantine/core";
import { type InfiniteData, useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

import type { MediaItem } from "../../../../shared/media";
import { resultMetadataLimits } from "../../../../shared/result-metadata";
import { api } from "../../api";
import { DialogFooter } from "../../ui/ConfirmDialog";
import { PhoneModal } from "../../ui/PhoneModal";
import { closeWhenTop } from "../../ui/popupClicks";
import { TextBox } from "../../ui/TextBox";
import { usePhone } from "../../ui/usePhone";
import { resultSuggestionsKey } from "../taste/suggestions";
import { mediaTitle } from "./mediaLabels";
import { type GalleryResultsPage, galleryItemQuery, galleryKey, viewerItemQuery } from "./queries";

export function ResultMetadataDialog({
  item,
  close,
  zIndex,
}: {
  item: MediaItem;
  close: () => void;
  zIndex?: number;
}) {
  const id = useId();
  const phone = usePhone();
  const client = useQueryClient();
  const [title, setTitle] = useState(item.resultMetadata?.title ?? "");
  const [notes, setNotes] = useState(item.resultMetadata?.notes ?? "");
  const edited =
    title.trim() !== (item.resultMetadata?.title ?? "") ||
    notes.trim() !== (item.resultMetadata?.notes ?? "");
  const save = useMutation({
    meta: { inlineError: true },
    mutationFn: () =>
      api<{ item: MediaItem }>(`/api/gallery/items/${encodeURIComponent(item.id)}/metadata`, {
        method: "PATCH",
        body: JSON.stringify({ title, notes }),
      }),
    onSuccess: async (saved) => {
      const result = saved.item;
      const details = galleryItemQuery(result.id).queryKey;
      await client.cancelQueries({ queryKey: details, exact: true });
      client.setQueryData(details, saved);
      if (result.number)
        client.setQueryData(viewerItemQuery(String(result.number)).queryKey, saved);
      // The name updates throughout the loaded viewer and its neighbours while listings refresh.
      client.setQueriesData<InfiniteData<GalleryResultsPage>>({ queryKey: galleryKey }, (data) =>
        data?.pages?.some((page) => page.items.some((listed) => listed.id === result.id))
          ? {
              ...data,
              pages: data.pages.map((page) => ({
                ...page,
                items: page.items.map((listed) =>
                  listed.id === result.id
                    ? { ...listed, resultMetadata: result.resultMetadata }
                    : listed,
                ),
              })),
            }
          : data,
      );
      void client.invalidateQueries({ queryKey: galleryKey });
      void client.invalidateQueries({ queryKey: resultSuggestionsKey(result.id) });
      close();
    },
  });
  return (
    <PhoneModal
      id={id}
      opened
      title="Edit Title & Notes"
      onClose={closeWhenTop(id, () => {
        if (!save.isPending) close();
      })}
      closeButtonProps={{ "aria-label": "Close", disabled: save.isPending }}
      zIndex={zIndex}
    >
      {phone && <FocusTrap.InitialFocus />}
      <Stack
        component="form"
        onSubmit={(event) => {
          event.preventDefault();
          if (edited && !save.isPending) save.mutate();
        }}
      >
        <TextInput
          label="Title"
          placeholder={mediaTitle({ ...item, resultMetadata: undefined })}
          value={title}
          maxLength={resultMetadataLimits.title}
          disabled={save.isPending}
          onChange={(event) => setTitle(event.currentTarget.value)}
        />
        <TextBox
          label="Notes"
          value={notes}
          minRows={4}
          maxLength={resultMetadataLimits.notes}
          disabled={save.isPending}
          onChange={setNotes}
        />
        {save.error && (
          <Alert role="alert" color="red">
            {save.error.message}
          </Alert>
        )}
        <DialogFooter onCancel={close} pending={save.isPending}>
          <Button type="submit" disabled={!edited || save.isPending}>
            Save
          </Button>
        </DialogFooter>
      </Stack>
    </PhoneModal>
  );
}
