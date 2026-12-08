// Actions on a picture or video from another site (Civitai, Reddit), each importing it to Uploads
// first, once: Animate ▾, Recreate with its site's prompt or Recreate with AI, and Reference in
// Composer.
import { useMutation } from "@tanstack/react-query";
import { api } from "studio-web";
import type { StoreMedia } from "studio-web/types";

import type { Action } from "../../ui/actions";
import { icons } from "../../ui/icons";
import { draftFor } from "../generation/composer/draft";
import { useStageDraft } from "../generation/openComposer";
import { type Recipe, useRecreate } from "../generation/useRecreate";
import { useWriteRecreation } from "../generation/writeRecreation";
import { useAnimateEach } from "./animateMenu";
import { itemAction } from "./itemActions";

export function useImportedActions({
  kind,
  media,
  recipe,
}: {
  kind: "image" | "video";
  /** The item in Uploads, imported on first use. */
  media: () => Promise<StoreMedia>;
  /** The prompt its site gives, which Recreate loads into the composer. */
  recipe?: Recipe | null;
}) {
  const stage = useStageDraft();
  const ai = useWriteRecreation(stage);
  const { recreate, confirm } = useRecreate();
  const animating = useMutation({ mutationFn: (work: () => Promise<unknown>) => work() });
  const reference = useMutation({
    mutationFn: async () => {
      const item = await media();
      return api.request("POST /api/reference-assets/from-gallery", { body: { mediaId: item.id } });
    },
    onSuccess: (asset) => {
      const draft = draftFor("image");
      stage({ ...draft, references: [...draft.references, { id: asset.id, role: "reference" }] });
    },
  });
  const animate = useAnimateEach(
    async () => [(await media()).id],
    (work) => animating.mutate(work),
    animating.isPending,
    kind === "image",
  );
  const actions: Action[] = [
    ...(animate ? [animate] : []),
    recipe
      ? itemAction("recreate", { emphasis: "filled", onClick: () => recreate(kind, recipe) })
      : {
          id: "recreate-ai",
          label: "Recreate with AI",
          icon: icons.assistant,
          emphasis: "filled",
          disabled: kind !== "image" || !ai.profile,
          loading: ai.write.isPending,
          onClick: () =>
            ai.write.mutate({
              image: false,
              media: async () => (await media()).id,
              model: ai.profile!.id,
            }),
        },
    {
      id: "use-reference",
      label: "Reference in Composer",
      icon: icons.reference,
      disabled: kind !== "image",
      loading: reference.isPending,
      onClick: () => reference.mutate(),
    },
  ];
  return {
    actions,
    /** Work that holds the viewer on this item until it finishes. */
    busy: animating.isPending || ai.write.isPending || reference.isPending,
    dialogs: confirm,
  };
}
