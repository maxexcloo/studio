// Uploading references, which the composer, Chat and characters all take.
import { useMutation } from "@tanstack/solid-query";
import { createSignal } from "solid-js";

import { api } from "../../api/client";
import { sendUpload } from "./uploads";

const [uploads, setUploads] = createSignal(0);
/** Whether a reference upload is still going, from the composer or the picker. */
export const uploading = () => uploads() > 0;
const referenceUpload = "POST /api/reference-assets/upload";
/**
 * Uploads references, answering for each file: what it became, or why it was refused. Activity
 * shows the upload's progress and any failure.
 */
export const useUploadReferences = () =>
  useMutation(() => ({
    meta: { inlineError: true },
    mutationFn: async (files: File[]) => {
      const form = new FormData();
      files.forEach((f) => form.append("file", f));
      setUploads((n) => n + 1);
      try {
        return (
          (await sendUpload(
            referenceUpload,
            api.url(referenceUpload),
            form,
            files.length === 1 ? files[0]!.name : `${files.length} Files`,
          )) ?? []
        );
      } finally {
        setUploads((n) => n - 1);
      }
    },
  }));
