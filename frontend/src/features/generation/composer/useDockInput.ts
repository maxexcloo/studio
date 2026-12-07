import { type ClipboardEvent, type DragEvent, useEffect, useEffectEvent, useState } from "react";

import { useComposerProfile } from "./profile";
import { galleryReferenceType, useReferenceInput } from "./referenceInput";

/**
 * Pictures reach the dock by paste, by dropping files or a gallery tile, which it marks while
 * they are over it (`dragging`), or as an image shared to the installed app.
 */
export function useDockInput(shared: string, onShared: () => void) {
  const input = useReferenceInput();
  const { isPending } = useComposerProfile();
  const [dragging, setDragging] = useState(false);
  const [shareError, setShareError] = useState("");
  const [attempt, setAttempt] = useState(0);
  // The shared picture stays in the route until it reaches the draft.
  const place = useEffectEvent((id: number) => {
    if (input.place(id)) onShared();
    else setShareError("Choose a model with a free image reference slot, then retry.");
  });
  useEffect(() => {
    setShareError("");
    if (shared && !isPending) place(Number(shared));
  }, [shared, attempt, isPending]);
  const accepts = (event: DragEvent<HTMLElement>) =>
    event.dataTransfer.types.includes(galleryReferenceType) ||
    event.dataTransfer.types.includes("Files");
  return {
    dragging,
    retryShare: () => setAttempt((n) => n + 1),
    shareError: shared ? shareError : "",
    handlers: {
      onPaste(event: ClipboardEvent<HTMLElement>) {
        const files = [...event.clipboardData.files].filter((file) =>
          file.type.startsWith("image/"),
        );
        if (event.defaultPrevented || !files.length) return;
        event.preventDefault();
        input.uploadFiles(files);
      },
      onDragOver(event: DragEvent<HTMLElement>) {
        if (event.defaultPrevented || !accepts(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        setDragging(true);
      },
      onDragLeave(event: DragEvent<HTMLElement>) {
        if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false);
      },
      onDrop(event: DragEvent<HTMLElement>) {
        if (event.defaultPrevented) return;
        setDragging(false);
        if (event.dataTransfer.files.length) {
          event.preventDefault();
          input.uploadFiles([...event.dataTransfer.files]);
          return;
        }
        const data = event.dataTransfer.getData(galleryReferenceType);
        if (!data) return;
        event.preventDefault();
        input.addGalleryItem(data);
      },
    },
  };
}
